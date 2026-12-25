"use server";
import { revalidatePath } from "next/cache";
import { assertCurator } from "@/lib/roles";
import { supabaseAdmin } from "@/lib/supabase/admin";
import { supabaseServer } from "@/lib/supabase/server";
import { parseCsv } from "@/lib/catalogue/csv";
import { runImport, decideDiff, rejectedFiles, type Reconciliation } from "@/lib/catalogue/import";
import { syncSource } from "@/lib/catalogue/sync";
import { loadServiceAccount, sheetIdFrom } from "@/lib/catalogue/sheets";
import { runActionForUser } from "@/lib/ai/server";
import { tagFailureText } from "@/lib/catalogue/tagMessages";
import type { ActionResult } from "@/app/(app)/find/idea-lab/actions";
import { activePreviewRole, orPreview } from "@/lib/preview/server";

// Curator Console actions (S8.3). Every action checks the role; the database checks it again.

export async function saveSheetSource(input: { sheetUrlOrId: string; eventsTab: string; organizersTab: string; callsTab: string; label: string }): Promise<ActionResult<{ id: string; serviceAccountEmail: string | null }>> {
  const { userId } = await assertCurator();
  const sheetId = sheetIdFrom(input.sheetUrlOrId);
  if (!sheetId || sheetId.length < 10) return { ok: false, code: "INVALID", message: "Paste the Google Sheet link or its id." };
  // A no-login preview (lib/preview) never sees the real service-account address.
  const sa = (await activePreviewRole()) ? null : loadServiceAccount();
  const db = await orPreview(supabaseAdmin);
  const { data: existing } = await db.from("import_sources").select("id").eq("kind", "google_sheet").limit(1).maybeSingle();
  const row = { kind: "google_sheet", label: input.label.trim() || "Owner sheet", google_sheet_id: sheetId, events_tab: input.eventsTab.trim() || "events", organizers_tab: input.organizersTab.trim() || "organizers", calls_tab: input.callsTab.trim() || "application_calls", service_account_email: sa?.client_email ?? null, enabled: true, created_by: userId };
  const q = existing ? db.from("import_sources").update(row).eq("id", existing.id).select("id").single() : db.from("import_sources").insert(row).select("id").single();
  const { data, error } = await q;
  if (error || !data) return { ok: false, code: "SAVE_FAILED", message: "Could not save the source." };
  revalidatePath("/curate");
  return { ok: true, data: { id: data.id, serviceAccountEmail: sa?.client_email ?? null } };
}

export async function syncNow(sourceId: string): Promise<ActionResult<{ runId: string; summary: Record<string, number>; pending: number; reconciliation: Reconciliation }>> {
  const { userId } = await assertCurator();
  // A no-login preview (lib/preview) never reads the owner's sheet.
  if (await activePreviewRole()) return { ok: false, code: "PREVIEW_READ_ONLY", message: "This is a preview with sample data. Nothing is synced here." };
  const r = await syncSource(await orPreview(supabaseAdmin), sourceId, userId);
  revalidatePath("/curate");
  if (!r.ok) return { ok: false, code: "SYNC_FAILED", message: r.message };
  // A2-M31: the rows were imported, but the closing work did not finish. Say so instead of reporting success.
  if (r.result.incomplete.length) return { ok: false, code: "SYNC_PARTIAL", message: `The sheet was imported, but the run is only partly finished: ${r.result.incomplete.join("; ")}. Press Sync now again.` };
  return { ok: true, data: { runId: r.result.runId, summary: r.result.summary as unknown as Record<string, number>, pending: r.result.pending, reconciliation: r.result.reconciliation } };
}

// CSV fallback: up to three files from one crawler run folder.
export async function uploadCsv(form: FormData): Promise<ActionResult<{ runId: string; summary: Record<string, number>; pending: number; problems: number; reconciliation: Reconciliation }>> {
  const { userId } = await assertCurator();
  const read = async (name: string) => { const f = form.get(name); return f instanceof File && f.size > 0 ? parseCsv(await f.text()) : null; };
  const [events, organizers, calls] = await Promise.all([read("events"), read("organizers"), read("calls")]);
  if (!events && !organizers && !calls) return { ok: false, code: "NO_FILES", message: "Choose at least one of events.csv, organizers.csv or application_calls.csv." };
  const label = String(form.get("label") ?? "").trim() || `upload ${new Date().toISOString().slice(0, 10)}`;
  // A wrong header row rejects the upload before anything is written, so no empty import run is recorded
  // and the last real run stays the latest one.
  const rejected = rejectedFiles({ events, organizers, calls });
  if (rejected.length) return { ok: false, code: "MISSING_COLUMNS", message: `${rejected.join("; ")}. Fix the header row and upload again. Nothing was imported, and no import run was recorded.` };
  let result: Awaited<ReturnType<typeof runImport>>;
  try {
    result = await runImport(await orPreview(supabaseAdmin), { events, organizers, calls }, { kind: "csv_upload", sourceId: null, label, actorId: userId });
  } catch (e) {
    revalidatePath("/curate");
    return { ok: false, code: "IMPORT_FAILED", message: `The import stopped part-way. ${e instanceof Error ? e.message : "Try again."} Check Import runs before uploading again.` };
  }
  revalidatePath("/curate");
  if (result.incomplete.length) return { ok: false, code: "IMPORT_PARTIAL", message: `The files were imported, but the run is only partly finished: ${result.incomplete.join("; ")}. Check Import runs before uploading again.` };
  return { ok: true, data: { runId: result.runId, summary: result.summary as unknown as Record<string, number>, pending: result.pending, problems: result.problems.length, reconciliation: result.reconciliation } };
}

export async function decide(diffId: number, accept: boolean): Promise<ActionResult> {
  const { userId } = await assertCurator();
  const r = await decideDiff(await orPreview(supabaseAdmin), diffId, accept, userId);
  revalidatePath("/curate");
  return r.ok ? { ok: true } : { ok: false, code: "DECIDED", message: r.message ?? "Already decided." };
}

export async function acceptHighConfidence(runId: string): Promise<ActionResult<{ accepted: number }>> {
  const { userId } = await assertCurator();
  const db = await orPreview(supabaseAdmin);
  const { data } = await db.from("import_diffs").select("id").eq("run_id", runId).eq("status", "pending").gte("confidence", 0.8).not("field", "in", '("call_status","deadline")');
  let n = 0;
  for (const d of data ?? []) { const r = await decideDiff(db, d.id, true, userId); if (r.ok) n++; }
  revalidatePath("/curate");
  return { ok: true, data: { accepted: n } };
}

// A2-M26: a deadline left empty means "leave it alone". Removing one is a separate, explicit instruction.
// Plain words for the two merge refusals (A2-M26). Not exported: this file exports server actions only.
function mergeMessage(raw: string | undefined): string | null {
  if (/EVENT_ALREADY_MERGED/.test(raw ?? "")) return "One of these events was already merged into another event. Nothing was changed. Refresh the list.";
  if (/EVENT_MERGED/.test(raw ?? "")) return "This event was merged into another event, so it can no longer be verified. Open the event it was merged into. Nothing was changed.";
  return null;
}

export async function verifyEvent(eventId: string, status: string | null, deadline: string | null, note: string, clearDeadline = false): Promise<ActionResult> {
  await assertCurator();
  if (clearDeadline && deadline) return { ok: false, code: "INVALID", message: "Choose a new deadline or remove it, not both." };
  const sb = await supabaseServer();
  const { error } = await sb.rpc("verify_event", { p_event: eventId, p_status: status || null, p_deadline: clearDeadline ? null : deadline || null, p_note: note || null, p_clear_deadline: clearDeadline === true });
  if (error) return { ok: false, code: /EVENT_MERGED/.test(error.message ?? "") ? "EVENT_MERGED" : "VERIFY_FAILED", message: mergeMessage(error.message) ?? error.message };
  revalidatePath("/curate");
  return { ok: true };
}

export async function mergeEvents(keepId: string, dupId: string): Promise<ActionResult> {
  await assertCurator();
  const sb = await supabaseServer();
  const { error } = await sb.rpc("merge_events", { p_keep: keepId, p_dup: dupId });
  if (error) return { ok: false, code: /EVENT_ALREADY_MERGED/.test(error.message ?? "") ? "EVENT_ALREADY_MERGED" : "MERGE_FAILED", message: mergeMessage(error.message) ?? error.message };
  revalidatePath("/curate");
  return { ok: true };
}

// A decision counts only when the database made the change (ASTRA-45). An error, or a row that was not there or was
// already decided, is reported, and the item stays on the curator's list to try again.
// "Keep both" settles one pair in the duplicates list: the flagged event and the event it resembles. The decision is
// stored for that pair, and the review flag on each of the two events is cleared only when no other pair of that
// event is still waiting (keep_both_events, migration 34). Clearing the flag outright also took every other pair of
// those events off the list, including ones no curator had looked at (Codex audit, finding 22).
export async function keepBoth(eventId: string, pairedEventId?: string): Promise<ActionResult> {
  const { userId } = await assertCurator();
  const db = await orPreview(supabaseAdmin);
  const conflict: ActionResult = { ok: false, code: "CONFLICT", message: "Already decided or not found. The list has been refreshed." };
  if (typeof eventId !== "string" || !eventId || typeof pairedEventId !== "string" || !pairedEventId || eventId === pairedEventId) { revalidatePath("/curate"); return conflict; }
  const { data, error } = await db.rpc("keep_both_events", { p_event: eventId, p_other: pairedEventId, p_actor: userId });
  if (error) return { ok: false, code: "SAVE_FAILED", message: "Could not save the decision. Try again." };
  revalidatePath("/curate");
  if (data !== true) return conflict;
  return { ok: true };
}

export async function resolveReport(reportId: string, action: "resolved" | "dismissed"): Promise<ActionResult> {
  const { userId } = await assertCurator();
  if (action !== "resolved" && action !== "dismissed") return { ok: false, code: "INVALID", message: "Choose resolve or dismiss." };
  const db = await orPreview(supabaseAdmin);
  const { data, error } = await db.from("event_reports").update({ status: action, resolved_by: userId, resolved_at: new Date().toISOString() }).eq("id", reportId).eq("status", "open").select("id").maybeSingle();
  if (error) return { ok: false, code: "SAVE_FAILED", message: "Could not save the decision. Try again." };
  if (!data) { revalidatePath("/curate"); return { ok: false, code: "CONFLICT", message: "Already decided or not found. The list has been refreshed." }; }
  revalidatePath("/curate");
  return { ok: true };
}

export async function requestRemoval(organizerId: string, requested: boolean): Promise<ActionResult> {
  await assertCurator();
  const db = await orPreview(supabaseAdmin);
  const { data, error } = await db.rpc("set_organizer_removal", { p_organizer: organizerId, p_requested: requested });
  if (error || !data) return { ok: false, code: "SAVE_FAILED", message: "Could not update the removal request." };
  revalidatePath("/curate");
  return { ok: true };
}

// Controlled vocabulary for theme tags (13.14). Curators can extend it in AI settings later.
const TAXONOMY = ["health", "medicine", "mental health", "education", "science", "technology", "ai", "climate", "environment", "business", "leadership", "work", "creativity", "arts", "design", "community", "identity", "justice", "equity", "family", "ageing", "youth", "money", "cities", "food", "sport", "language", "history", "philosophy", "faith", "resilience", "disability", "migration", "democracy", "media"];

// Theme tagging (13.14): Haiku suggests tags for events without tags; a curator accepts the suggestions.
export async function suggestTags(limit = 20): Promise<ActionResult<{ tagged: number; tried: number; failed: number }>> {
  await assertCurator();
  const db = await orPreview(supabaseAdmin);
  if (!Number.isInteger(limit) || limit <= 0) return { ok: true, data: { tagged: 0, tried: 0, failed: 0 } };
  const { data: events, error } = await db.from("events").select("id, name, theme, theme_history, event_topics()")
    .eq("expired", false).not("theme", "is", null).is("event_topics", null).is("tag_no_match_input", null).order("id").limit(limit);
  if (error) return { ok: false, code: "LOAD_FAILED", message: "Could not read the events to tag. Try again." };
  const todo = events ?? [];
  let n = 0;
  let failed = 0;
  for (const e of todo) {
    const themeText = [e.theme, ...((e.theme_history as { theme?: string }[] | null) ?? []).map((t) => t.theme)].filter(Boolean).join("; ");
    const r = await runActionForUser<{ tags: string[] }>("event_tagging", { idempotencyKey: `event-tagging:${e.id}:${themeText || e.name}`, vars: { taxonomy: TAXONOMY.join(", "), theme_text: themeText || e.name, past_titles: "none provided" } });
    if (!r.ok) { failed++; continue; }
    // "A controlled vocabulary" is kept here, not left to the model: anything outside the list is dropped.
    const allowed = Array.from(new Set((r.result.output.tags ?? []).map((t) => String(t).trim().toLowerCase()).filter((t) => TAXONOMY.includes(t))));
    const rows = allowed.slice(0, 8).map((t) => ({ event_id: e.id, tag: t, suggested_by: "haiku", accepted: false }));
    if (!rows.length) {
      const { data: saved, error } = await db.rpc("record_event_tag_no_match", {
        p_event: e.id, p_theme: e.theme, p_history: e.theme_history,
      });
      if (error || !saved) failed++;
      continue;
    }
    const { error } = await db.from("event_topics").upsert(rows, { onConflict: "event_id,tag", ignoreDuplicates: true });
    if (error) failed++; else n++;
  }
  // A run where nothing could be suggested is a failure, not "tags for 0 events".
  if (todo.length > 0 && n === 0 && failed > 0) return { ok: false, code: "AI_FAILED", message: tagFailureText(failed) };
  revalidatePath("/curate");
  return { ok: true, data: { tagged: n, tried: todo.length, failed } };
}

export async function acceptTags(eventId: string, tags: string[]): Promise<ActionResult> {
  await assertCurator();
  const db = await orPreview(supabaseAdmin);
  const { error: acceptError } = await db.from("event_topics").update({ accepted: true }).eq("event_id", eventId).in("tag", tags);
  if (acceptError) return { ok: false, code: "SAVE_FAILED", message: "Could not save the tags. Try again." };
  const { error: clearError } = await db.from("event_topics").delete().eq("event_id", eventId).eq("accepted", false);
  if (clearError) return { ok: false, code: "SAVE_FAILED", message: "The tags were accepted, but the ones you left out could not be cleared. Try again." };
  revalidatePath("/curate");
  return { ok: true };
}
