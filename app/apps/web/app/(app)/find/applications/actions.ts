"use server";
import { trackLater } from "@/lib/analytics/server";
import { revalidatePath } from "next/cache";
import { currentUser, supabaseServer } from "@/lib/supabase/server";
import { supabaseAdmin } from "@/lib/supabase/admin";
import { orPreview } from "@/lib/preview/server";
import { attemptToken, complianceNotice, runActionForUser, profileText } from "@/lib/ai/server";
import { PRODUCT_NAME } from "@/lib/product";
import { APPLIED_DATE_REQUIRED_MESSAGE, APPLIED_DATE_UNSENT_MESSAGE, AI_PROHIBITED_MESSAGE, FOLLOW_UP_REASONS, RESEARCH_QUESTIONS, aiDraftingProhibited, appliedDateEditable, authorship, authorshipNote, DRAFT_LIMIT_MESSAGE, PARKABLE_STATUSES, REOPEN_LIMIT_MESSAGE, canMove, feedbackRequestDraft, followUpDraft, isParked, isRealIsoDate, outcomePatch, readinessPassed, reopenTarget, researchComplete, sentDateProblem, type Outcome, type PipelineStatus, type Readiness } from "@/lib/pipeline/rules";
import { fieldsForEvent, normalizePackFields, prefill, type PitchFields } from "@/lib/pipeline/formMapper";
import { LIMITS, LIMIT_LABELS, STORAGE_LIMIT_MESSAGE, checkLength } from "@/lib/pipeline/limits";
import { renderDossier, type Answers } from "@/lib/find/interview";
import type { ActionResult } from "@/app/(app)/find/idea-lab/actions";

// Application Pipeline actions (6.3). The product never submits anything and never contacts an organizer:
// there is no network call to any organizer domain anywhere in this file.

async function me() {
  const user = await currentUser();
  if (!user) throw new Error("NOT_AUTHENTICATED");
  return { user, sb: await supabaseServer() };
}
function bump(id?: string) { revalidatePath("/find/applications"); if (id) revalidatePath(`/find/applications/${id}`); revalidatePath("/today"); revalidatePath("/journey"); }

async function loadApp(sb: Awaited<ReturnType<typeof supabaseServer>>, userId: string, id: string) {
  const { data } = await sb.from("applications").select("*, events:tracked_catalogue_events(*)").eq("id", id).eq("user_id", userId).maybeSingle();
  return data as any | null;
}

const CONFLICT_MSG = "Another tab just updated this application. Please try saving again.";

async function resolveEventAiPolicy(app: any): Promise<string> {
  if (app?.events?.ai_policy != null) return String(app.events.ai_policy);
  if (!app?.event_id) return "unknown";
  // tracked_catalogue_events masks ai_policy for expired-trial members; read only the policy after RLS ownership check.
  const { data } = await (await orPreview(supabaseAdmin)).from("events").select("ai_policy").eq("id", app.event_id).eq("curator_verified", true).maybeSingle();
  return data?.ai_policy ? String(data.ai_policy) : "unknown";
}

// Research notes are saved one field at a time: the screen sends only the note that was just edited. Each key sent
// here replaces the stored value, so a caller that sent every note it holds would put back old text for notes
// another tab has changed since (Codex audit, finding 23). The merge is made on the row as it is now, and written
// only if the row has not changed in between.
const RESEARCH_KEYS = new Set<string>(RESEARCH_QUESTIONS.map((q) => q.key));
export async function saveResearch(appId: string, changed: Record<string, string>): Promise<ActionResult<{ complete: boolean }>> {
  const { user, sb } = await me();
  const patch = Object.fromEntries(Object.entries(changed ?? {}).filter(([k]) => RESEARCH_KEYS.has(k)).map(([k, v]) => [k, String(v ?? "")]));
  if (Object.keys(patch).length === 0) return { ok: false, code: "INVALID", message: "That research note is not here." };
  // A2-M9: text over the limit is refused with a message, never cut.
  for (const v of Object.values(patch)) { const c = checkLength(v, LIMITS.research, LIMIT_LABELS.research); if (!c.ok) return c; }
  for (let attempt = 0; attempt < 3; attempt++) {
    const { data: current } = await sb.from("applications").select("research_answers, updated_at").eq("id", appId).eq("user_id", user.id).maybeSingle();
    if (!current) return { ok: false, code: "NOT_FOUND", message: "That application is not here." };
    const merged = { ...((current.research_answers as Record<string, string> | null) ?? {}), ...patch };
    const { data: updated, error } = await sb.from("applications").update({ research_answers: merged }).eq("id", appId).eq("user_id", user.id).eq("updated_at", current.updated_at).select("id").maybeSingle();
    if (error) return { ok: false, code: "SAVE_FAILED", message: "Could not save your research notes." };
    if (updated) {
      bump(appId);
      return { ok: true, data: { complete: researchComplete(merged) } };
    }
  }
  return { ok: false, code: "CONFLICT", message: CONFLICT_MSG };
}

// Answers are written only through save_application_answers (migration 33, ASTRA-6). It locks the application and
// merges each field into the row as it is at that moment, so two tabs saving different fields both keep their work,
// and it moves the status itself: nothing here writes a status or a whole answers object taken from an earlier read.
type AnswerSource = "user" | "llm" | "ai_assisted";
// "auto": the database works the source out from the AI original it holds at the moment of the save (migration 34).
interface AnswerEntry { key: string; text: string; source: AnswerSource | "auto"; ai_original?: string; expected?: string }
interface SavedAnswers { answers: Record<string, string>; answer_sources: Record<string, string>; ai_originals: Record<string, string>; status: PipelineStatus; changed: number }

async function saveAnswers(sb: Awaited<ReturnType<typeof supabaseServer>>, appId: string, entries: AnswerEntry[], onlyEmpty = false): Promise<{ ok: true; saved: SavedAnswers } | { ok: false; code: string; message: string }> {
  const { data, error } = await sb.rpc("save_application_answers", { p_application: appId, p_entries: entries, p_only_empty: onlyEmpty });
  if (error) {
    const m = error.message ?? "";
    if (/ANSWER_CONFLICT/.test(m)) return { ok: false, code: "ANSWER_CONFLICT", message: "This answer changed in another tab. Reload to see the latest." };
    if (/AI_PROHIBITED_BY_ORGANIZER/.test(m)) return { ok: false, code: "AI_PROHIBITED_BY_ORGANIZER", message: AI_PROHIBITED_MESSAGE };
    if (/APPLICATION_NOT_FOUND/.test(m)) return { ok: false, code: "NOT_FOUND", message: "That application is not here." };
    // P2-M1: the first answer in a sixth application is refused. Say where Park is; the screen keeps the typed text.
    if (/DRAFT_LIMIT/.test(m)) return { ok: false, code: "DRAFT_LIMIT_REACHED", message: DRAFT_LIMIT_MESSAGE };
    if (/MEMBER_ROW_LIMIT/.test(m)) return { ok: false, code: "MEMBER_ROW_LIMIT", message: STORAGE_LIMIT_MESSAGE };
    return { ok: false, code: "SAVE_FAILED", message: "Could not save." };
  }
  const row = (data ?? {}) as Partial<SavedAnswers>;
  return { ok: true, saved: { answers: row.answers ?? {}, answer_sources: row.answer_sources ?? {}, ai_originals: row.ai_originals ?? {}, status: row.status as PipelineStatus, changed: Number(row.changed ?? 0) } };
}

// Pre-fill the organizer's fields from the live Pitch Pack (F1.3.2). Only fills fields that are still empty.
// Each answer keeps the authorship of the pack field it came from (ASTRA-18), and where the organizer prohibits AI
// drafting only the pack fields the member wrote themselves are copied (ASTRA-17).
export async function prefillFromPack(appId: string): Promise<ActionResult<{ filled: number }>> {
  const { user, sb } = await me();
  const app = await loadApp(sb, user.id, appId);
  if (!app) return { ok: false, code: "NOT_FOUND", message: "That application is not here." };
  const [{ data: pack }, aiPolicy] = await Promise.all([
    sb.from("pitch_packs").select("fields, ai_fields, field_sources").eq("talk_id", app.talk_id).order("version", { ascending: false }).limit(1).maybeSingle(),
    resolveEventAiPolicy(app),
  ]);
  if (!pack) return { ok: false, code: "NO_PACK", message: "Build your Pitch Pack first (about 8 minutes)." };
  const fields = fieldsForEvent(app.events?.form_fields);
  const pre = prefill(fields, normalizePackFields(pack.fields as PitchFields), (pack.field_sources ?? {}) as Record<string, string>, normalizePackFields(pack.ai_fields as PitchFields));
  const prohibited = aiDraftingProhibited({ ai_policy: aiPolicy });
  const entries: AnswerEntry[] = [];
  for (const f of fields) {
    const text = pre.answers[f.key], source = pre.sources[f.key];
    if (!text || source === "empty" || (prohibited && source !== "user")) continue;
    // The member's own words carry no AI original; an empty one also clears an original left by an earlier AI draft.
    entries.push({ key: f.key, text, source, ai_original: source === "user" ? "" : pre.originals[f.key] ?? text });
  }
  if (!entries.length) {
    if (prohibited) return { ok: false, code: "AI_PROHIBITED_BY_ORGANIZER", message: "This organizer asks applicants to write every answer themselves, and no part of your Pitch Pack that you wrote yourself fits these fields. Write the answers here." };
    return { ok: true, data: { filled: 0 } };
  }
  const r = await saveAnswers(sb, appId, entries, true);
  if (!r.ok) return r;
  bump(appId);
  return { ok: true, data: { filled: r.saved.changed } };
}

// The member edits an answer: their words. `expected` is the answer their screen last knew the server to hold; when
// the stored answer is something else, another tab changed it and nothing is saved. Whether the text counts as the
// member's or as an edited AI draft is decided by the database inside the same save (source "auto"), from the AI
// original it holds at that moment. It is one call: there is no second write to correct the source, which could
// replace an answer another tab saved in between (Codex audit, finding 24).
export async function saveAnswer(appId: string, key: string, text: string, expected?: string): Promise<ActionResult<{ yourWords: number }>> {
  const { sb } = await me();
  if (typeof key !== "string" || !key.trim() || key.length > 200) return { ok: false, code: "INVALID", message: "That field is not here." };
  const value = String(text ?? "");
  const long = checkLength(value, LIMITS.answer, LIMIT_LABELS.answer);
  if (!long.ok) return long;
  const r = await saveAnswers(sb, appId, [{ key, text: value, source: "auto", ...(typeof expected === "string" ? { expected } : {}) }]);
  if (!r.ok) return r;
  bump(appId);
  return { ok: true, data: { yourWords: authorship(r.saved.answers, r.saved.answer_sources, r.saved.ai_originals).your_words_pct } };
}

// "Use this" on a Readiness Review flag: the suggested wording is written by the model, so putting it into an answer
// is AI drafting, not a typed edit (Codex audit, finding 26). It is refused where the organizer prohibits AI drafting,
// here on the server as well as on the screen, and the answer is recorded as AI-assisted with the inserted wording
// kept as AI text, so the authorship note never counts it as the member's own words.
// `text` is the whole answer with the fix already in place; `expected` guards it like any other save.
export async function applyReadinessFix(appId: string, key: string, text: string, fix: string, expected?: string): Promise<ActionResult<{ yourWords: number }>> {
  const { user, sb } = await me();
  if (typeof key !== "string" || !key.trim() || key.length > 200) return { ok: false, code: "INVALID", message: "That field is not here." };
  const app = await loadApp(sb, user.id, appId);
  if (!app) return { ok: false, code: "NOT_FOUND", message: "That application is not here." };
  const aiPolicy = await resolveEventAiPolicy(app);
  if (aiDraftingProhibited({ ai_policy: aiPolicy })) return { ok: false, code: "AI_PROHIBITED_BY_ORGANIZER", message: AI_PROHIBITED_MESSAGE };
  const value = String(text ?? "");
  const long = checkLength(value, LIMITS.answer, LIMIT_LABELS.answer);
  if (!long.ok) return long;
  const inserted = String(fix ?? "").trim();
  if (!inserted || !value.includes(inserted)) return { ok: false, code: "INVALID", message: "That suggestion is not in the answer." };
  // The AI text of this field is what was there as an AI draft, plus the wording inserted now.
  const before = String((app.ai_originals as Record<string, string> | null)?.[key] ?? "").trim();
  const aiOriginal = before && !before.includes(inserted) ? `${before}\n${inserted}` : before || inserted;
  const r = await saveAnswers(sb, appId, [{ key, text: value, source: "ai_assisted", ai_original: aiOriginal, ...(typeof expected === "string" ? { expected } : {}) }]);
  if (!r.ok) return r;
  bump(appId);
  return { ok: true, data: { yourWords: authorship(r.saved.answers, r.saved.answer_sources, r.saved.ai_originals).your_words_pct } };
}

// F1.3.3 per-event personalization: gates (research complete, organizer AI policy, allowance) are applied in
// runAiAction from database facts. The result is a diff the member accepts field by field.
// The attempt is the state of the place the result goes (ASTRA-11): the personalization the application points at
// now, and the pack it is made from. If the result is generated but cannot be saved, a retry sees the same state,
// gets the saved result back and is not charged again. Once it is attached, the next click is a new personalization.
export async function personalize(appId: string): Promise<ActionResult<{ variantId: string; fields: { key: string; text: string }[]; what_changed: string[]; cautions: string[]; notice: string | null }>> {
  const { user, sb } = await me();
  const app = await loadApp(sb, user.id, appId);
  if (!app) return { ok: false, code: "NOT_FOUND", message: "That application is not here." };
  if (aiDraftingProhibited(app.events)) return { ok: false, code: "AI_PROHIBITED_BY_ORGANIZER", message: AI_PROHIBITED_MESSAGE };
  const [{ data: pack }, { data: profile }] = await Promise.all([
    sb.from("pitch_packs").select("id, fields").eq("talk_id", app.talk_id).order("version", { ascending: false }).limit(1).maybeSingle(),
    sb.from("profiles").select("display_name, expertise_line, city, region, country_code, hometown, alma_mater, places_lived").eq("user_id", user.id).maybeSingle(),
  ]);
  if (!pack) return { ok: false, code: "NO_PACK", message: "Build your Pitch Pack first." };
  const ev = app.events ?? {};
  const fields = fieldsForEvent(ev.form_fields);
  const eventJson = JSON.stringify({ name: ev.name, city: ev.city, region: ev.region, country: ev.country_code, theme: ev.theme, theme_history: ev.theme_history, talk_length_target: ev.talk_length_target, local_connection_required: ev.local_connection_required, criteria_in_their_words: ev.criteria_snippet, event_date: ev.event_date });
  const profileLines = [profileText(profile), profile?.hometown ? `Hometown: ${profile.hometown}` : "", profile?.alma_mater ? `Alma mater: ${profile.alma_mater}` : "", profile?.places_lived?.length ? `Places lived: ${profile.places_lived.join(", ")}` : ""].filter(Boolean).join("\n");
  const r = await runActionForUser<{ fields: { key: string; text: string }[]; what_changed: string[]; cautions: string[]; theme_phrases_used: string[] }>("personalization", {
    talkId: app.talk_id, applicationId: appId, attempt: attemptToken([app.pitch_variant_id, pack.id]), idempotencyKey: `personalization:${appId}`,
    vars: { pitch_pack: JSON.stringify(normalizePackFields(pack.fields as PitchFields)), event_json: eventJson, form_fields: JSON.stringify(fields.map((f) => ({ key: f.key, label: f.label, limit: f.limit, limit_type: f.limit_type }))), profile: profileLines },
  });
  if (!r.ok) return r;
  const o = r.result.output;
  const { data: v, error } = await sb.from("pitch_variants").insert({ user_id: user.id, pitch_pack_id: pack.id, event_id: app.event_id, fields: Object.fromEntries(o.fields.map((f) => [f.key, f.text])), what_changed: o.what_changed, cautions: o.cautions, theme_phrases_used: o.theme_phrases_used }).select("id").single();
  if (error || !v) return { ok: false, code: "SAVE_FAILED", message: "Personalized but not saved. Try again; you were charged once." };
  const { data: applied, error: applyError } = await sb.from("applications").update({ pitch_variant_id: v.id }).eq("id", appId).eq("user_id", user.id).select("id").maybeSingle();
  if (applyError || !applied) return { ok: false, code: "SAVE_FAILED", message: "Personalized, but the application could not be updated. Try again; you were charged once." };
  bump(appId);
  return { ok: true, data: { variantId: v.id, fields: o.fields, what_changed: o.what_changed, cautions: o.cautions, notice: complianceNotice(r.result) } };
}

// Accept one personalized field: it replaces the answer as an AI draft (source llm, original updated). Refused where
// the organizer prohibits AI drafting, here and again in the database. `expected` is the answer the member's screen
// last knew the server to hold, as for a typed edit: a stale tab cannot replace an answer saved since (finding 10).
// It is always sent to the database, so a call that comes without one only replaces an answer that is still empty.
export async function acceptVariantField(appId: string, key: string, text: string, expected?: string): Promise<ActionResult> {
  const { user, sb } = await me();
  const app = await loadApp(sb, user.id, appId);
  if (!app) return { ok: false, code: "NOT_FOUND", message: "That application is not here." };
  const aiPolicy = await resolveEventAiPolicy(app);
  if (aiDraftingProhibited({ ai_policy: aiPolicy })) return { ok: false, code: "AI_PROHIBITED_BY_ORGANIZER", message: AI_PROHIBITED_MESSAGE };
  const value = String(text ?? "");
  const long = checkLength(value, LIMITS.answer, LIMIT_LABELS.answer);
  if (!long.ok) return long;
  const r = await saveAnswers(sb, appId, [{ key, text: value, source: "llm", ai_original: value, expected: typeof expected === "string" ? expected : "" }]);
  if (!r.ok) return r;
  bump(appId);
  return { ok: true };
}

const DISMISSED_KEY = "__dismissed";

// "Keep mine" on one personalized suggestion: remember the dismissal on the saved personalization, so the
// suggestion stays hidden on the next visit instead of coming back until the application is sent.
// The key is added by dismiss_variant_field (migration 34) in one statement on the row as it is at that moment.
// Nothing is read first and written back, so two tabs dismissing different suggestions both keep their choice,
// whatever the size of the personalization (Codex audit, finding 25).
export async function dismissVariantField(appId: string, key: string): Promise<ActionResult> {
  const { user, sb } = await me();
  if (typeof key !== "string" || !key.trim() || key.length > 80 || key === DISMISSED_KEY) return { ok: false, code: "INVALID", message: "That suggestion is not here." };
  const app = await loadApp(sb, user.id, appId);
  if (!app) return { ok: false, code: "NOT_FOUND", message: "That application is not here." };
  if (!app.pitch_variant_id) return { ok: true };
  const { error } = await sb.rpc("dismiss_variant_field", { p_variant: app.pitch_variant_id, p_key: key });
  if (error) return { ok: false, code: "SAVE_FAILED", message: "Could not save that choice." };
  bump(appId);
  return { ok: true };
}

// F1.3.4 Readiness Review (Haiku scores; rewrites are offered, never applied silently).
export async function checkReadiness(appId: string): Promise<ActionResult<Readiness & { passed: boolean; reason: string }>> {
  const { user, sb } = await me();
  // Read before the event itself, so a change between the two reads makes the save refuse the result.
  const { data: context, error: contextError } = await (await orPreview(supabaseAdmin)).rpc("application_readiness_context", { p_application: appId, p_user: user.id });
  if (contextError) return { ok: false, code: "CHECK_FAILED", message: "Could not read this event's requirements. Try again." };
  const app = await loadApp(sb, user.id, appId);
  if (!app) return { ok: false, code: "NOT_FOUND", message: "That application is not here." };
  const [{ data: profile }, { data: dossier }] = await Promise.all([
    sb.from("profiles").select("display_name, expertise_line, city, country_code").eq("user_id", user.id).maybeSingle(),
    sb.from("idea_dossiers").select("answers, pasted_material").eq("talk_id", app.talk_id).order("updated_at", { ascending: false }).limit(1).maybeSingle(),
  ]);
  const ev = app.events ?? {};
  const fields = fieldsForEvent(ev.form_fields);
  const answers = app.answers ?? {};
  const r = await runActionForUser<Readiness>("readiness_review", {
    talkId: app.talk_id, applicationId: appId, idempotencyKey: `readiness:${appId}`,
    vars: { event_name: ev.name ?? app.event_name_manual ?? "the event", event_theme: ev.theme ?? "not announced", form_fields: fields.map((f) => `${f.key} (${f.label}${f.limit ? `, ${f.limit} ${f.limit_type}` : ""})`).join("; "),
      talk_length: ev.talk_length_target ?? "not stated", local_required: ev.local_connection_required == null ? "unknown" : String(ev.local_connection_required),
      answers_json: JSON.stringify(answers), profile: profileText(profile), dossier: dossier ? renderDossier((dossier.answers as Answers) ?? {}, dossier.pasted_material).slice(0, 6000) : "none" },
  });
  if (!r.ok) return r;
  const out = r.result.output;
  const verdict = readinessPassed(out);
  const { data: saved, error } = await (await orPreview(supabaseAdmin)).rpc("save_application_readiness", {
    p_application: appId, p_user: user.id, p_answers: answers, p_context: context, p_readiness: out, p_passed: verdict.ok, p_checked_at: new Date().toISOString(),
  });
  if (error) return { ok: false, code: "SAVE_FAILED", message: "Readiness was checked but could not be saved." };
  if (!saved) return { ok: false, code: "ANSWERS_CHANGED", message: "Your draft or the event's requirements changed during the check. Run Readiness Review again." };
  bump(appId);
  return { ok: true, data: { ...out, passed: verdict.ok, reason: verdict.reason } };
}

const MOVED_ELSEWHERE = "This application was moved in another tab. Reload to see where it is now.";

export async function moveStatus(appId: string, to: PipelineStatus, extra?: { appliedAt?: string; confirmed?: boolean }): Promise<ActionResult<{ confirm?: string }>> {
  const { user, sb } = await me();
  const app = await loadApp(sb, user.id, appId);
  if (!app) return { ok: false, code: "NOT_FOUND", message: "That application is not here." };
  const { count, error: countError } = await sb.from("applications").select("id", { count: "exact", head: true }).eq("user_id", user.id).in("status", ["drafting", "ready"]).neq("id", appId);
  if (countError) return { ok: false, code: "CHECK_FAILED", message: "Could not check your active draft limit." };
  const verdict = canMove(app.status, to, { activeDrafts: count ?? 0, readinessPassed: !!app.readiness_passed, isThisActive: ["drafting", "ready"].includes(app.status), parked: isParked(app) });
  if (!verdict.ok) return { ok: false, code: "MOVE_REFUSED", message: verdict.reason ?? "That move is not allowed." };
  if (verdict.confirm && !extra?.confirmed) return { ok: true, data: { confirm: verdict.confirm } };
  // Both paths move the application only from the status this decision was made on (ASTRA-6): a tab that is behind
  // gets a conflict instead of undoing a move made elsewhere.
  const { data: moved, error } = to === "applied"
    ? await sb.rpc("mark_application_applied", { p_application: appId, p_expected_status: app.status, p_applied_at: extra?.appliedAt ?? null })
    : await sb.from("applications").update({ status: to }).eq("id", appId).eq("user_id", user.id).eq("status", app.status).select("id").maybeSingle();
  if ((!error && !moved) || (error && /APPLICATION_NOT_FOUND_OR_MOVED/.test(error.message))) return { ok: false, code: "MOVE_CONFLICT", message: MOVED_ELSEWHERE };
  if (error || !moved) return { ok: false, code: "MOVE_FAILED", message: error && /DRAFT_LIMIT/.test(error.message) ? DRAFT_LIMIT_MESSAGE : error && /NOT_READY/.test(error.message) ? "Ready needs a passed Readiness Review." : "Could not move it." };
  if (to === "ready") trackLater("application_ready", user.id);
  if (to === "applied") trackLater("application_sent", user.id, { counts_toward_100: !!moved.counts_toward_100 });
  bump(appId);
  return { ok: true, data: {} };
}


export async function updateDates(appId: string, patch: { appliedAt?: string | null; followUpAt?: string | null; decisionDate?: string | null; noEnquiries?: boolean; eventDate?: string | null; notes?: string }, timezoneOffset?: number): Promise<ActionResult> {
  const { user, sb } = await me();
  const row: Record<string, unknown> = {};
  if (patch.appliedAt !== undefined) {
    // A2-M14, A2-M15: only a sent application has a sent date, and a sent one cannot lose it.
    const { data: cur, error: curError } = await sb.from("applications").select("status, applied_at, send_logged_at, parked_at").eq("id", appId).eq("user_id", user.id).maybeSingle();
    if (curError) return { ok: false, code: "SAVE_FAILED", message: "Could not save." };
    if (!cur) return { ok: false, code: "NOT_FOUND", message: "That application is not here." };
    if (!appliedDateEditable(cur)) return { ok: false, code: "APPLIED_DATE_UNSENT", message: APPLIED_DATE_UNSENT_MESSAGE };
    if (!patch.appliedAt) return { ok: false, code: "APPLIED_DATE_REQUIRED", message: APPLIED_DATE_REQUIRED_MESSAGE };
    const offset = typeof timezoneOffset === "number" && Number.isFinite(timezoneOffset) ? timezoneOffset : 0;
    const problem = sentDateProblem(patch.appliedAt, new Date(Date.now() - offset * 60_000).toISOString().slice(0, 10));
    if (problem) return { ok: false, code: "INVALID", message: problem };
    row.applied_at = patch.appliedAt;
  }
  if (patch.followUpAt !== undefined) row.follow_up_at = patch.followUpAt || null;
  if (patch.decisionDate !== undefined) row.decision_date = patch.decisionDate || null;
  if (patch.noEnquiries !== undefined) row.no_enquiries = patch.noEnquiries;
  // P2-M3: while the application is accepted the database carries this date to the talk, so it must be a real day.
  if (patch.eventDate !== undefined) { if (patch.eventDate && !isRealIsoDate(patch.eventDate)) return { ok: false, code: "INVALID", message: "That is not a real date. Pick the day from the calendar." }; row.event_date = patch.eventDate || null; }
  if (patch.notes !== undefined) { const long = checkLength(patch.notes, LIMITS.notes, LIMIT_LABELS.notes); if (!long.ok) return long; row.notes = patch.notes; }
  const { data, error } = await sb.from("applications").update(row).eq("id", appId).eq("user_id", user.id).select("id").maybeSingle();
  if (error) {
    const m = error.message ?? "";
    if (/APPLIED_DATE_UNSENT/.test(m)) return { ok: false, code: "APPLIED_DATE_UNSENT", message: APPLIED_DATE_UNSENT_MESSAGE };
    if (/APPLIED_DATE_REQUIRED/.test(m)) return { ok: false, code: "APPLIED_DATE_REQUIRED", message: APPLIED_DATE_REQUIRED_MESSAGE };
    return { ok: false, code: "SAVE_FAILED", message: "Could not save." };
  }
  if (!data) return { ok: false, code: "NOT_FOUND", message: "That application is not here." };
  bump(appId);
  return { ok: true };
}

// F1.3.7: the draft is a template (a status enquiry, never a second pitch); the database decides if it is allowed.
export async function draftFollowUp(appId: string): Promise<ActionResult<{ subject: string; body: string }>> {
  const { user, sb } = await me();
  const [{ data: allowed }, app, { data: profile }] = await Promise.all([sb.rpc("follow_up_allowed", { p_app: appId }), loadApp(sb, user.id, appId), sb.from("profiles").select("display_name").eq("user_id", user.id).maybeSingle()]);
  if (!app) return { ok: false, code: "NOT_FOUND", message: "That application is not here." };
  if (allowed !== "OK") return { ok: false, code: String(allowed), message: ({ ...FOLLOW_UP_REASONS, ORGANIZER_SAYS_NO: "This organizer asked applicants not to enquire.", TOO_EARLY: "Give them two weeks." } as Record<string, string>)[String(allowed)] ?? "Not now." };
  const draft = followUpDraft({ memberName: profile?.display_name ?? user.email ?? "", eventName: app.events?.name ?? app.event_name_manual ?? "the event", appliedAt: app.applied_at, oneSentence: (app.answers as Record<string, string>)?.one_sentence ?? null });
  const { data: saved, error } = await sb.from("applications").update({ follow_up_draft: `${draft.subject}\n\n${draft.body}` }).eq("id", appId).eq("user_id", user.id).select("id").maybeSingle();
  if (error || !saved) return { ok: false, code: "SAVE_FAILED", message: "Could not save the follow-up draft." };
  return { ok: true, data: draft };
}

export async function markFollowUpSent(appId: string): Promise<ActionResult> {
  const { user, sb } = await me();
  const { data: allowed, error: gateError } = await sb.rpc("follow_up_allowed", { p_app: appId });
  if (gateError) return { ok: false, code: "CHECK_FAILED", message: "Could not check whether a follow-up is allowed." };
  if (allowed !== "OK") return { ok: false, code: String(allowed), message: (FOLLOW_UP_REASONS as Record<string, string>)[String(allowed)] ?? "A follow-up is not allowed for this application right now." };
  const { data: app, error: readError } = await sb.from("applications").select("status").eq("id", appId).eq("user_id", user.id).maybeSingle();
  if (readError) return { ok: false, code: "CHECK_FAILED", message: "Could not check whether a follow-up is allowed." };
  if (!app) return { ok: false, code: "NOT_FOUND", message: "That application is not here." };
  // Written only from the status that was just checked, so an outcome logged in another tab is not turned back into Applied.
  const { data, error } = await sb.from("applications").update({ follow_up_sent_at: new Date().toISOString(), status: "applied" }).eq("id", appId).eq("user_id", user.id).eq("status", app.status).in("status", ["applied", "follow_up_due"]).select("id").maybeSingle();
  if (error) return { ok: false, code: "SAVE_FAILED", message: "Could not record it." };
  if (!data) return { ok: false, code: "MOVE_CONFLICT", message: MOVED_ELSEWHERE };
  bump(appId);
  return { ok: true };
}

// F1.3.9 outcome logging. Acceptance captures the event date; a decline offers the feedback request draft.
// P2-L5: also completes an outcome whose status was set from the board (same status, details missing) and corrects
// an outcome already logged. Every write is made only from the status this decision was read on.
export async function logOutcome(appId: string, outcome: Outcome, date: string, reason: string, eventDate?: string | null, reapply?: boolean, timezoneOffset?: number): Promise<ActionResult<{ feedbackDraft?: { subject: string; body: string } }>> {
  const { user, sb } = await me();
  const app = await loadApp(sb, user.id, appId);
  if (!app) return { ok: false, code: "NOT_FOUND", message: "That application is not here." };
  if (!["accepted", "declined", "withdrawn"].includes(outcome)) return { ok: false, code: "INVALID", message: "Choose accepted, declined or withdrawn." };
  if (isParked(app)) return { ok: false, code: "OUTCOME_REFUSED", message: "This application was parked and never sent. Reopen it if you want to work on it." };
  // Changing one outcome to another, or filling in the details of the same one, is not a new move.
  const hasOutcome = ["accepted", "declined", "withdrawn"].includes(app.status);
  if (!hasOutcome) {
    const transition = canMove(app.status, outcome, { activeDrafts: 0, readinessPassed: !!app.readiness_passed, isThisActive: false });
    if (!transition.ok) return { ok: false, code: "OUTCOME_REFUSED", message: transition.reason ?? "Log an outcome after the application is sent." };
  }
  if (date && !isRealIsoDate(date)) return { ok: false, code: "INVALID", message: "That outcome date is not a real date." };
  if (eventDate && !isRealIsoDate(eventDate)) return { ok: false, code: "INVALID", message: "That event date is not a real date." };
  const offset = typeof timezoneOffset === "number" && Number.isFinite(timezoneOffset) ? timezoneOffset : 0;
  const localToday = new Date(Date.now() - offset * 60_000).toISOString().slice(0, 10);
  const long = checkLength((reason ?? "").trim(), LIMITS.outcomeReason, LIMIT_LABELS.outcomeReason);
  if (!long.ok) return long;
  const patch = outcomePatch(app, { outcome, date: date || localToday, reason: reason ?? "", eventDate, reapply });
  const { data, error } = await sb.from("applications").update(patch).eq("id", appId).eq("user_id", user.id).eq("status", app.status).select("id").maybeSingle();
  if (error) return { ok: false, code: "SAVE_FAILED", message: "Could not log the outcome." };
  if (!data) return { ok: false, code: "MOVE_CONFLICT", message: MOVED_ELSEWHERE };
  trackLater("outcome_logged", user.id, { outcome });
  bump(appId);
  // A2-L6: also when the board set "declined" first and these are the details that had not been recorded yet.
  if (outcome === "declined" && (app.status !== "declined" || !app.outcome_at) && !app.feedback_requested_at) {
    const { data: profile } = await sb.from("profiles").select("display_name").eq("user_id", user.id).maybeSingle();
    return { ok: true, data: { feedbackDraft: feedbackRequestDraft({ memberName: profile?.display_name ?? "", eventName: app.events?.name ?? app.event_name_manual ?? "the event" }) } };
  }
  return { ok: true, data: {} };
}

export async function markFeedbackRequested(appId: string): Promise<ActionResult> {
  const { user, sb } = await me();
  const { data, error } = await sb.from("applications").update({ feedback_requested_at: new Date().toISOString() }).eq("id", appId).eq("user_id", user.id).select("id").maybeSingle();
  if (error || !data) return { ok: false, code: "SAVE_FAILED", message: "Could not record that feedback was requested." };
  return { ok: true };
}

export async function authorshipNoteFor(appId: string): Promise<ActionResult<{ note: string }>> {
  const { user, sb } = await me();
  const app = await loadApp(sb, user.id, appId);
  if (!app) return { ok: false, code: "NOT_FOUND", message: "That application is not here." };
  // Worked out from the answers as they are now (ASTRA-18); the stored copy is no longer written or read.
  const a = authorship(app.answers ?? {}, app.answer_sources ?? {}, app.ai_originals ?? {});
  return { ok: true, data: { note: authorshipNote(a, PRODUCT_NAME) } };
}

// P2-M1: "Park this application". Only an unsent one can be parked, and only from the status the screen showed.
export async function archiveApplication(appId: string): Promise<ActionResult> {
  const { user, sb } = await me();
  const app = await loadApp(sb, user.id, appId);
  if (!app) return { ok: false, code: "NOT_FOUND", message: "That application is not here." };
  if (!PARKABLE_STATUSES.includes(app.status)) return { ok: false, code: "MOVE_CONFLICT", message: "That application could not be parked. It may already be sent, parked or moved in another tab." };
  const { data, error } = await sb.from("applications").update({ status: "withdrawn", outcome: null }).eq("id", appId).eq("user_id", user.id).eq("status", app.status).select("id").maybeSingle();
  if (error) return { ok: false, code: "SAVE_FAILED", message: "Could not park it." };
  if (!data) return { ok: false, code: "MOVE_CONFLICT", message: MOVED_ELSEWHERE };
  bump(appId);
  return { ok: true };
}

// P2-M1: "Reopen" for an application that was parked and never sent. It returns to Drafting when it holds answers,
// otherwise Planned. The old outcome is cleared, and the database drops the old Readiness pass (a member
// cannot write that column), so nothing shows as passed without a new check. The database refuses a sixth draft (DRAFT_LIMIT_REACHED).
export async function reopenApplication(appId: string): Promise<ActionResult<{ status: PipelineStatus }>> {
  const { user, sb } = await me();
  const app = await loadApp(sb, user.id, appId);
  if (!app) return { ok: false, code: "NOT_FOUND", message: "That application is not here." };
  if (!isParked(app)) return { ok: false, code: "REOPEN_REFUSED", message: app.status === "withdrawn" ? "This application was sent before it was withdrawn, so it cannot be reopened." : "This application is not parked." };
  const to = reopenTarget(app.answers);
  const { data, error } = await sb.from("applications").update({ status: to, outcome: null, outcome_at: null, outcome_reason: null }).eq("id", appId).eq("user_id", user.id).eq("status", "withdrawn").not("parked_at", "is", null).is("send_logged_at", null).select("id").maybeSingle();
  if (error) return { ok: false, code: /DRAFT_LIMIT/.test(error.message ?? "") ? "DRAFT_LIMIT_REACHED" : "SAVE_FAILED", message: /DRAFT_LIMIT/.test(error.message ?? "") ? REOPEN_LIMIT_MESSAGE : "Could not reopen it." };
  if (!data) return { ok: false, code: "MOVE_CONFLICT", message: MOVED_ELSEWHERE };
  bump(appId);
  return { ok: true, data: { status: to } };
}
