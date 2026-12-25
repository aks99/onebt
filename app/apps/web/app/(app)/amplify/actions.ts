"use server";
import { revalidatePath } from "next/cache";
import { currentUser, supabaseServer } from "@/lib/supabase/server";
import { attemptToken, complianceNotice, generationId, runActionForUser, profileText } from "@/lib/ai/server";
import { STANDARD_PLAN, complianceFlags, datePlan, hasKitCopy, insertLink, isOfficialUrl, nextMondayOrTuesday, normalizeOfficialUrl, normalizeWhen, officialVideoUrl, planDateEdits, type ComplianceFlag, type CopyKit, type PlanItem, type PublicationState, type UploadPack } from "@/lib/amplify/rules";
import { parseDateRange } from "@/lib/amplify/dateRange";
import type { ScriptDoc } from "@/lib/write/rules";
import type { ActionResult } from "@/app/(app)/find/idea-lab/actions";

// AMPLIFY actions (Section 9.2, F4.1 to F4.4, F4.11). Compliance is checked on every text before it is saved;
// blocking flags refuse the save. The official link is the only media reference; the app never touches video.

async function me() {
  const user = await currentUser();
  if (!user) throw new Error("NOT_AUTHENTICATED");
  return { user, sb: await supabaseServer() };
}
function bump() { for (const p of ["/amplify/launch", "/today", "/journey"]) revalidatePath(p); }
const codeOf = (msg: string) => msg.split(":")[0].trim();

// The retry identity of a generation (ASTRA-11, contract A1) is what it would replace: the block as it is stored now.
// If the copy is generated but cannot be saved, the stored block is unchanged, so a retry gets the saved result back
// and is not charged again. Once it is saved the block has changed, so the next click is a new generation.
// `refused` is the one case the stored block cannot show: a result the TEDx rules check below turned down. The
// action returns that result's id and the screen sends it back with the next click, so "try again" really is a new
// attempt and not the same refused text. The browser never makes an id up.
const TRY_AGAIN = { ok: false as const, code: "TRY_AGAIN", message: "We could not check your saved launch copy. Nothing was sent or charged. Try again." };
const refusedId = (refused?: string) => (typeof refused === "string" && refused ? refused.slice(0, 64) : null);
function refusal(result: Parameters<typeof generationId>[0], flag: ComplianceFlag | undefined, refused: string | undefined, fallback: string) {
  return { ok: false as const, code: "COMPLIANCE", message: flag ? `${flag.rule}: ${flag.fix}` : fallback, detail: { refused: generationId(result, refusedId(refused)) } };
}

// Shared context for the four prompts: the locked idea, a short summary of the locked script, the profile, the event.
async function context(userId: string, talkId: string) {
  const sb = await supabaseServer();
  const [{ data: talk }, { data: idea }, { data: profile }, { data: script }] = await Promise.all([
    sb.from("talks").select("id, event_id, event_name_manual, event_date, publication, published_url, events:tracked_catalogue_events(name)").eq("id", talkId).eq("user_id", userId).maybeSingle(),
    sb.from("ideas").select("title_working, throughline, belief_challenged, antagonist, evidence_notes, audience_action, why_this_speaker").eq("talk_id", talkId).eq("status", "locked").maybeSingle(),
    sb.from("profiles").select("display_name, expertise_line, city, country_code, segment").eq("user_id", userId).maybeSingle(),
    sb.from("scripts").select("locked_version_id").eq("talk_id", talkId).limit(1).maybeSingle(),
  ]);
  let summary = "no locked script";
  if (script?.locked_version_id) {
    const { data: v } = await sb.from("script_versions").select("doc").eq("id", script.locked_version_id).maybeSingle();
    const doc = v?.doc as ScriptDoc | undefined;
    if (doc) summary = doc.sections.map((s) => `${s.title}: ${s.text.split(/(?<=[.!?])\s+/).slice(0, 2).join(" ")}`).join("\n").slice(0, 2500);
  }
  const eventName = ((talk as any)?.events?.name as string | undefined) ?? (talk as any)?.event_name_manual ?? "the TEDx event";
  const year = talk?.event_date ? new Date(talk.event_date).getUTCFullYear() : new Date().getUTCFullYear();
  return { ideaJson: idea ? JSON.stringify(idea) : "none", profile: profileText(profile), displayName: profile?.display_name ?? "", eventName, year, url: officialVideoUrl(talk), summary };
}

// F4.1 Publication tracker
// The publication is saved first. Dating the plan and putting the link into the copy follow, and each is checked: if
// one fails the member is told and saves again (ASTRA-34). Saving again is safe: the plan is dated only while it is
// still relative, and the copy kit remembers which link it carries, so nothing is dated or linked twice. A kit saved
// before it remembered its link is given the link being replaced by set_publication itself, in the same transaction
// as the new link (migration 34), so a second save after a failed copy update still takes the old link out.
// Dating sends only each item's new day (save_launch_plan_dates): a tick or a wording edit saved in another tab
// while this runs is not overwritten.
export async function setPublication(talkId: string, input: { state: PublicationState; url?: string | null; organizerTimeline?: string | null; windowStart?: string | null; windowEnd?: string | null; eventName?: string | null }): Promise<ActionResult<{ published: boolean }>> {
  const { user, sb } = await me();
  const url = input.url?.trim() ? normalizeOfficialUrl(input.url) : null;
  if (input.state === "published" && !isOfficialUrl(url)) return { ok: false, code: "OFFICIAL_LINK_REQUIRED", message: "Paste the official YouTube or TED link. The launch plan is dated from it." };
  // The link the talk carried until now: a kit saved before the kit remembered its link is corrected from this.
  const { data: before } = input.state === "published" ? await sb.from("talks").select("published_url").eq("id", talkId).eq("user_id", user.id).maybeSingle() : { data: null };
  const { error } = await sb.rpc("set_publication", { p_talk: talkId, p_state: input.state, p_url: url, p_organizer_timeline: input.organizerTimeline?.trim() || null, p_window_start: input.windowStart || null, p_window_end: input.windowEnd || null, p_event_name: input.eventName?.trim() || null });
  if (error) { const code = codeOf(error.message); return { ok: false, code, message: code === "OFFICIAL_LINK_REQUIRED" ? "Paste the official YouTube or TED link." : code === "BAD_WINDOW" ? "The window ends before it starts." : "Could not save." }; }
  // When the link arrives, every copy block gets it and the plan is dated from the next Monday or Tuesday.
  let partial = false;
  if (input.state === "published" && url) {
    const { data: lp, error: readError } = await sb.from("launch_plans").select("plan, copy_kit").eq("talk_id", talkId).eq("user_id", user.id).maybeSingle();
    if (readError) partial = true;
    const plan = ((lp?.plan as PlanItem[] | null) ?? []);
    const dates = planDateEdits(plan, nextMondayOrTuesday(new Date()));
    if (dates.length) {
      const { error: planError } = await sb.rpc("save_launch_plan_dates", { p_talk: talkId, p_dates: dates });
      if (planError) partial = true;
    }
    const kit = (lp?.copy_kit as CopyKit | null) ?? {};
    if (hasKitCopy(kit) || kit.bio_updates) {
      const { error: kitError } = await sb.rpc("save_launch_text", { p_talk: talkId, p_kind: "copy_kit", p_value: insertLink(kit, url, (before?.published_url as string | null | undefined) ?? null) });
      if (kitError) partial = true;
    }
  }
  bump();
  if (partial) return { ok: false, code: "PARTIAL_SAVE", message: "Publication saved, but the launch plan or the launch copy was not updated. Save publication again." };
  return { ok: true, data: { published: input.state === "published" } };
}

// F4.2 Upload asset pack (5 credits, Sonnet, linted)
export async function generateUploadPack(talkId: string, refused?: string): Promise<ActionResult<UploadPack & { notice?: string | null }>> {
  const { user, sb } = await me();
  const c = await context(user.id, talkId);
  if (c.ideaJson === "none") return { ok: false, code: "IDEA_NOT_LOCKED", message: "Lock your idea first; the pack is written from it." };
  const { data: lp, error: readError } = await sb.from("launch_plans").select("upload_pack").eq("talk_id", talkId).eq("user_id", user.id).maybeSingle();
  if (readError) return TRY_AGAIN;
  const r = await runActionForUser<UploadPack>("upload_pack", { talkId, attempt: attemptToken(["upload_pack", lp?.upload_pack ?? null, refusedId(refused)]), idempotencyKey: `upload-pack:${talkId}`, vars: { event_name: c.eventName, idea_json: c.ideaJson, summary: c.summary, profile: c.profile } });
  if (!r.ok) return r;
  const generatedText = [...(r.result.output.titles ?? []), r.result.output.description ?? "", r.result.output.bio ?? ""].join("\n");
  const generatedFlags = complianceFlags(generatedText).filter((f) => f.blocking);
  if (generatedFlags.length) return refusal(r.result, generatedFlags[0], refused, "The generated copy did not pass the compliance review. Try again.");
  const { error } = await sb.rpc("save_launch_text", { p_talk: talkId, p_kind: "upload_pack", p_value: r.result.output });
  if (error) return { ok: false, code: codeOf(error.message), message: "The pack was generated but could not be saved. Try again; you were charged once." };
  bump();
  return { ok: true, data: { ...r.result.output, notice: complianceNotice(r.result) } };
}
export async function saveUploadPack(talkId: string, pack: UploadPack): Promise<ActionResult> {
  const { sb } = await me();
  const flags = complianceFlags([...(pack.titles ?? []), pack.description ?? "", pack.bio ?? ""].join("\n")).filter((f) => f.blocking);
  if (flags.length) return { ok: false, code: "COMPLIANCE", message: `${flags[0].rule}: "${flags[0].quote}". ${flags[0].fix}` };
  const { error } = await sb.rpc("save_launch_text", { p_talk: talkId, p_kind: "upload_pack", p_value: pack });
  if (error) return { ok: false, code: codeOf(error.message), message: "Could not save." };
  bump();
  return { ok: true };
}

// F4.3 Launch plan: the standard plan costs nothing; the personalized one is 5 credits.
export async function useStandardPlan(talkId: string): Promise<ActionResult<PlanItem[]>> {
  const { user, sb } = await me();
  const { data: talk } = await sb.from("talks").select("publication, published_at").eq("id", talkId).eq("user_id", user.id).maybeSingle();
  const items = talk?.publication === "published" ? datePlan(STANDARD_PLAN, nextMondayOrTuesday(new Date())) : STANDARD_PLAN.map((i) => ({ ...i }));
  const { error } = await sb.rpc("save_launch_plan", { p_talk: talkId, p_items: items.map((i) => ({ ...i, done: false })) });
  if (error) return { ok: false, code: codeOf(error.message), message: "Could not save the plan." };
  bump();
  return { ok: true, data: items };
}
export async function generatePlan(talkId: string): Promise<ActionResult<PlanItem[]>> {
  const { user, sb } = await me();
  const c = await context(user.id, talkId);
  const { data: lp, error: readError } = await sb.from("launch_plans").select("expected_upload_window, plan").eq("talk_id", talkId).maybeSingle();
  if (readError) return TRY_AGAIN;
  // The last day of the window as the member entered it (the stored range excludes its end; see dateRange.ts).
  const window = parseDateRange(lp?.expected_upload_window as string | null);
  const expected = c.url ? nextMondayOrTuesday(new Date()) : window?.end ?? window?.start ?? "unknown";
  const r = await runActionForUser<{ items: PlanItem[] }>("launch_plan", { talkId, attempt: attemptToken(["launch_plan", lp?.plan ?? null]), idempotencyKey: `launch-plan:${talkId}`, vars: { expected_date: expected, idea_json: c.ideaJson, profile: c.profile } });
  if (!r.ok) return r;
  let items: PlanItem[] = (r.result.output.items ?? []).map((i) => ({ ...i, when: normalizeWhen(i.when), done: false }));
  if (c.url) items = datePlan(items, nextMondayOrTuesday(new Date()));
  const { error } = await sb.rpc("save_launch_plan", { p_talk: talkId, p_items: items });
  if (error) return { ok: false, code: codeOf(error.message), message: "Could not save the plan." };
  bump();
  return { ok: true, data: items };
}
// The wording and the ticks of the checklist are saved separately, each by item id (ASTRA-35). Saving the wording
// sends only {id, text}: it cannot carry a stale "done" back, so it can never untick what was just ticked.
export async function savePlanText(talkId: string, edits: { id: string; text: string }[]): Promise<ActionResult<{ saved: number }>> {
  const { sb } = await me();
  const clean = (Array.isArray(edits) ? edits : []).filter((e) => e && typeof e.id === "string" && e.id && typeof e.text === "string").map((e) => ({ id: e.id, text: e.text.slice(0, 500) }));
  if (!clean.length) return { ok: true, data: { saved: 0 } };
  const { data, error } = await sb.rpc("save_launch_plan_text", { p_talk: talkId, p_edits: clean });
  if (error) return { ok: false, code: codeOf(error.message), message: "Could not save the plan." };
  // None of the edited items is in the stored plan any more: it was replaced (another tab, or a new plan).
  if (Number(data ?? 0) === 0) return { ok: false, code: "PLAN_CHANGED", message: "The plan changed since you opened it. Reload the page, then edit the wording again." };
  bump();
  return { ok: true, data: { saved: Number(data) } };
}
export async function setItemDoneById(talkId: string, itemId: string, done: boolean): Promise<ActionResult<{ done: number }>> {
  const { sb } = await me();
  if (typeof itemId !== "string" || !itemId) return { ok: false, code: "PLAN_CHANGED", message: "Reload the page, then mark this item." };
  const { data, error } = await sb.rpc("set_launch_item_done_by_id", { p_talk: talkId, p_item: itemId, p_done: !!done });
  if (error) { const code = codeOf(error.message); return { ok: false, code, message: code === "NOT_FOUND" ? "That item is no longer in the plan. Reload the page." : "Could not update the item." }; }
  bump();
  return { ok: true, data: { done: Number(data ?? 0) } };
}
export async function datePlanFromLaunch(talkId: string, launchIso: string): Promise<ActionResult> {
  const { sb } = await me();
  const { data: lp } = await sb.from("launch_plans").select("plan").eq("talk_id", talkId).maybeSingle();
  const plan = (lp?.plan as PlanItem[] | null) ?? [];
  if (!plan.length) return { ok: false, code: "NO_PLAN", message: "Make a plan first." };
  if (!/^\d{4}-\d{2}-\d{2}$/.test(launchIso)) return { ok: false, code: "BAD_DATE", message: "Pick a launch date." };
  // Only the days are sent, by item id (Codex audit, finding 17). The plan itself is not written back, so a tick or
  // a wording edit saved in another tab since the read above stays as it is.
  const dates = planDateEdits(plan, launchIso);
  if (dates.length) {
    const { data, error } = await sb.rpc("save_launch_plan_dates", { p_talk: talkId, p_dates: dates });
    if (error) return { ok: false, code: codeOf(error.message), message: "Could not date the plan." };
    // None of the items is in the stored plan with the day this tab saw: it was dated or replaced elsewhere.
    if (Number(data ?? 0) === 0) return { ok: false, code: "PLAN_CHANGED", message: "The plan changed since you opened it. Reload the page, then date it again." };
  }
  bump();
  return { ok: true };
}

// F4.4 Launch copy kit (15 credits, Sonnet, linted)
export async function generateCopyKit(talkId: string, refused?: string): Promise<ActionResult<CopyKit & { notice?: string | null }>> {
  const { user, sb } = await me();
  const c = await context(user.id, talkId);
  if (c.ideaJson === "none") return { ok: false, code: "IDEA_NOT_LOCKED", message: "Lock your idea first; the kit is written from it." };
  const { data: lp, error: readError } = await sb.from("launch_plans").select("copy_kit").eq("talk_id", talkId).eq("user_id", user.id).maybeSingle();
  if (readError) return TRY_AGAIN;
  const prev = (lp?.copy_kit as CopyKit | null) ?? {};
  // The bio updater's lines live in the same stored object but are not part of what this generation replaces.
  const { bio_updates: keptBio, ...replaced } = prev;
  const r = await runActionForUser<CopyKit>("launch_copy", { talkId, attempt: attemptToken(["copy_kit", replaced, refusedId(refused)]), idempotencyKey: `launch-copy:${talkId}`, vars: { event_name: c.eventName, idea_json: c.ideaJson, summary: c.summary, youtube_url: c.url ?? "[link]", profile: c.profile } });
  if (!r.ok) return r;
  const generatedFlags = complianceFlags(Object.values(r.result.output).flatMap((v) => Array.isArray(v) ? v : typeof v === "string" ? [v] : []).join("\n"), { requirePhrase: true }).filter((f) => f.blocking);
  if (generatedFlags.length) return refusal(r.result, generatedFlags[0], refused, "The generated copy did not pass the compliance review. Try generating it again.");
  let kit: CopyKit = { ...r.result.output, bio_updates: keptBio };
  if (c.url) kit = insertLink(kit, c.url);
  const { error } = await sb.rpc("save_launch_text", { p_talk: talkId, p_kind: "copy_kit", p_value: kit });
  if (error) return { ok: false, code: codeOf(error.message), message: "The copy was generated but could not be saved. Try again; you were charged once." };
  bump();
  return { ok: true, data: { ...kit, notice: complianceNotice(r.result) } };
}
export async function saveCopyKit(talkId: string, kit: CopyKit): Promise<ActionResult> {
  const { sb } = await me();
  const all = Object.values(kit).flatMap((v) => (Array.isArray(v) ? v : typeof v === "string" ? [v] : v && typeof v === "object" ? Object.values(v) : [])).join("\n");
  const flags = complianceFlags(all).filter((f) => f.blocking);
  if (flags.length) return { ok: false, code: "COMPLIANCE", message: `${flags[0].rule}: "${flags[0].quote}". ${flags[0].fix}` };
  const { error } = await sb.rpc("save_launch_text", { p_talk: talkId, p_kind: "copy_kit", p_value: kit });
  if (error) return { ok: false, code: codeOf(error.message), message: "Could not save." };
  bump();
  return { ok: true };
}

// F4.11 Bio and profile updater (3 credits; the free plan has one use through its allowance)
export async function updateBio(talkId: string, current: { linkedin_about: string; website_bio: string; signature_line: string }, refused?: string): Promise<ActionResult<{ linkedin_about: string; website_bio: string; signature_line: string; notice?: string | null }>> {
  const { user, sb } = await me();
  const c = await context(user.id, talkId);
  const texts = Object.fromEntries(Object.entries(current).map(([k, v]) => [k, String(v ?? "").slice(0, 3000)]));
  const { data: lp, error: readError } = await sb.from("launch_plans").select("copy_kit").eq("talk_id", talkId).eq("user_id", user.id).maybeSingle();
  if (readError) return TRY_AGAIN;
  const kit = ((lp?.copy_kit as CopyKit | null) ?? {});
  const r = await runActionForUser<{ linkedin_about: string; website_bio: string; signature_line: string }>("bio_updater", { talkId, attempt: attemptToken(["bio_updates", kit.bio_updates ?? null, refusedId(refused)]), idempotencyKey: `bio-updater:${talkId}`, vars: { event_name: c.eventName, year: String(c.year), current_texts: JSON.stringify(texts), idea_json: c.ideaJson, profile: c.profile } });
  if (!r.ok) return r;
  const generatedFlags = complianceFlags(Object.values(r.result.output).join("\n")).filter((f) => f.blocking);
  if (generatedFlags.length) return refusal(r.result, generatedFlags[0], refused, "The generated copy did not pass the compliance review. Try again.");
  // Only the bio lines are written, onto the kit as it is stored now.
  const { data: now, error: nowError } = await sb.from("launch_plans").select("copy_kit").eq("talk_id", talkId).eq("user_id", user.id).maybeSingle();
  const { error } = nowError ? { error: nowError } : await sb.rpc("save_launch_text", { p_talk: talkId, p_kind: "copy_kit", p_value: { ...((now?.copy_kit as CopyKit | null) ?? {}), bio_updates: r.result.output } });
  if (error) return { ok: false, code: codeOf(error.message ?? ""), message: "The copy was generated but could not be saved. Try again; you were charged once." };
  bump();
  return { ok: true, data: { ...r.result.output, notice: complianceNotice(r.result) } };
}
