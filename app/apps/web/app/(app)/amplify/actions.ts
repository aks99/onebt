"use server";
import { revalidatePath } from "next/cache";
import { currentUser, supabaseServer } from "@/lib/supabase/server";
import { positioningBlock, withPositioning } from "@/lib/workspace/positioningBlock";
import { attemptToken, complianceNotice, generationId, runActionForUser, profileText } from "@/lib/ai/server";
import { STANDARD_PLAN, complianceFlags, datePlan, hasKitCopy, insertLink, isOfficialUrl, nextMondayOrTuesday, normalizeOfficialUrl, normalizeWhen, officialVideoUrl, packBlock, packBlockMessage, planDateEdits, type ComplianceFlag, type CopyKit, type PlanItem, type PublicationState, type UploadPack } from "@/lib/amplify/rules";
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
// A save that found no talk or plan to change says so, instead of a bare "Could not save".
const failText = (code: string, fallback: string) => (code === "NOT_FOUND" ? "That talk or plan could not be found, so nothing was saved. Reload the page and try again." : fallback);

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

// A39 A2-M19, A2-M20: the copy blocks are written by the database onto the kit as it is stored at that moment (part
// 'copy' keeps the stored bio lines). The official link is read again here every time, put into the copy, and sent
// along. If the link changed while the copy was worked on, the database writes nothing and answers 'link_changed':
// the link is read again and the copy is prepared again, at most three times.
const LINK_CONFLICT = { ok: false as const, code: "CONFLICT", message: "The official link changed while we were saving. Nothing was overwritten. Reload the page, check the link, then save again." };
async function saveKitCopy(sb: Awaited<ReturnType<typeof supabaseServer>>, userId: string, talkId: string, kit: CopyKit): Promise<{ ok: true } | { ok: false; code: string; message: string }> {
  for (let attempt = 0; attempt < 3; attempt++) {
    const [{ data: talk, error: talkError }, { data: lp, error: lpError }] = await Promise.all([
      sb.from("talks").select("publication, published_url").eq("id", talkId).eq("user_id", userId).maybeSingle(),
      sb.from("launch_plans").select("copy_kit").eq("talk_id", talkId).eq("user_id", userId).maybeSingle(),
    ]);
    if (talkError || lpError) return { ok: false, code: "TRY_AGAIN", message: "We could not check your saved launch copy. Nothing was saved. Try again." };
    const link = officialVideoUrl(talk);
    const stored = ((lp?.copy_kit as CopyKit | null) ?? {}).applied_url ?? null;
    // Only when the copy was made with another link. Copy that already carries this one is saved as the member left it,
    // also when they took the link out of a block on purpose.
    const value = link && kit.applied_url !== link ? insertLink(kit, link, stored) : kit;
    const { data, error } = await sb.rpc("save_launch_kit", { p_talk: talkId, p_part: "copy", p_value: value, p_link: link, p_seen: null });
    if (error) return { ok: false, code: codeOf(error.message), message: failText(codeOf(error.message), "Could not save.") };
    if (data !== "link_changed") return { ok: true };
  }
  return LINK_CONFLICT;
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
  if (error) { const code = codeOf(error.message); return { ok: false, code, message: code === "OFFICIAL_LINK_REQUIRED" ? "Paste the official YouTube or TED link." : code === "BAD_WINDOW" ? "The window ends before it starts." : failText(code, "Could not save.") }; }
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
    // The kit is written whole, but only if it is still the one that was read ('changed': read it again, at most three times).
    let kitSaved = false;
    let seen = (lp?.copy_kit as CopyKit | null) ?? {};
    for (let attempt = 0; attempt < 3 && !readError; attempt++) {
      if (!hasKitCopy(seen) && !seen.bio_updates) { kitSaved = true; break; }
      const { data: result, error: kitError } = await sb.rpc("save_launch_kit", { p_talk: talkId, p_part: "kit", p_value: insertLink(seen, url, (before?.published_url as string | null | undefined) ?? null), p_link: url, p_seen: seen });
      if (kitError || result === "link_changed") break;
      if (result === "saved") { kitSaved = true; break; }
      const { data: again, error: againError } = await sb.from("launch_plans").select("copy_kit").eq("talk_id", talkId).eq("user_id", user.id).maybeSingle();
      if (againError) break;
      seen = (again?.copy_kit as CopyKit | null) ?? {};
    }
    if (!kitSaved && !readError) partial = true;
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
  const generatedBlock = packBlock(r.result.output);
  if (generatedBlock) return refusal(r.result, { ...generatedBlock.flag, fix: generatedBlock.tag ? `${generatedBlock.flag.fix} It is in the tag "${generatedBlock.tag}".` : generatedBlock.flag.fix }, refused, "The generated copy did not pass the compliance review. Try again.");
  const { error } = await sb.rpc("save_launch_text", { p_talk: talkId, p_kind: "upload_pack", p_value: r.result.output });
  if (error) return { ok: false, code: codeOf(error.message), message: "The pack was generated but could not be saved. Try again; you were charged once." };
  bump();
  return { ok: true, data: { ...r.result.output, notice: complianceNotice(r.result) } };
}
export async function saveUploadPack(talkId: string, pack: UploadPack): Promise<ActionResult> {
  const { sb } = await me();
  const block = packBlock(pack);
  if (block) return { ok: false, code: "COMPLIANCE", message: packBlockMessage(block) };
  const { error } = await sb.rpc("save_launch_text", { p_talk: talkId, p_kind: "upload_pack", p_value: pack });
  if (error) return { ok: false, code: codeOf(error.message), message: failText(codeOf(error.message), "Could not save.") };
  bump();
  return { ok: true };
}

// F4.3 Launch plan: the standard plan costs nothing; the personalized one is 5 credits.
export async function useStandardPlan(talkId: string): Promise<ActionResult<PlanItem[]>> {
  const { user, sb } = await me();
  const { data: talk } = await sb.from("talks").select("publication, published_at").eq("id", talkId).eq("user_id", user.id).maybeSingle();
  const items = talk?.publication === "published" ? datePlan(STANDARD_PLAN, nextMondayOrTuesday(new Date())) : STANDARD_PLAN.map((i) => ({ ...i }));
  const { error } = await sb.rpc("save_launch_plan", { p_talk: talkId, p_items: items.map((i) => ({ ...i, done: false })) });
  if (error) return { ok: false, code: codeOf(error.message), message: failText(codeOf(error.message), "Could not save the plan.") };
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
  if (error) return { ok: false, code: codeOf(error.message), message: failText(codeOf(error.message), "Could not save the plan.") };
  bump();
  return { ok: true, data: items };
}
// The wording and the ticks of the checklist are saved separately, each by item id (ASTRA-35). Saving the wording
// sends only {id, text}: it cannot carry a stale "done" back, so it can never untick what was just ticked.
export async function savePlanText(talkId: string, edits: { id: string; text: string }[]): Promise<ActionResult<{ saved: number }>> {
  const { sb } = await me();
  const clean = (Array.isArray(edits) ? edits : []).filter((e) => e && typeof e.id === "string" && e.id && typeof e.text === "string").map((e) => ({ id: e.id, text: e.text }));
  if (!clean.length) return { ok: true, data: { saved: 0 } };
  // Refused, not cut short: a save that quietly dropped the end of a sentence would say "saved" for text that is gone.
  if (clean.some((e) => e.text.length > 500)) return { ok: false, code: "TOO_LONG", message: "A plan item can be up to 500 characters. Shorten the wording that is too long, then save again." };
  const { data, error } = await sb.rpc("save_launch_plan_text", { p_talk: talkId, p_edits: clean });
  if (error) return { ok: false, code: codeOf(error.message), message: failText(codeOf(error.message), "Could not save the plan.") };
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
  const { data: lp, error: readError } = await sb.from("launch_plans").select("plan").eq("talk_id", talkId).maybeSingle();
  if (readError) return TRY_AGAIN;
  const plan = (lp?.plan as PlanItem[] | null) ?? [];
  if (!plan.length) return { ok: false, code: "NO_PLAN", message: "Make a plan first." };
  if (!/^\d{4}-\d{2}-\d{2}$/.test(launchIso)) return { ok: false, code: "BAD_DATE", message: "Pick a launch date." };
  // Only the days are sent, by item id (Codex audit, finding 17). The plan itself is not written back, so a tick or
  // a wording edit saved in another tab since the read above stays as it is.
  const dates = planDateEdits(plan, launchIso);
  if (dates.length) {
    const { data, error } = await sb.rpc("save_launch_plan_dates", { p_talk: talkId, p_dates: dates });
    if (error) return { ok: false, code: codeOf(error.message), message: failText(codeOf(error.message), "Could not date the plan.") };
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
  const { bio_updates: _keptBio, ...replaced } = prev;
  const r = await runActionForUser<CopyKit>("launch_copy", { talkId, attempt: attemptToken(["copy_kit", replaced, refusedId(refused)]), idempotencyKey: `launch-copy:${talkId}`, vars: { event_name: c.eventName, idea_json: c.ideaJson, summary: c.summary, youtube_url: c.url ?? "[link]", profile: c.profile } });
  if (!r.ok) return r;
  const generatedFlags = complianceFlags(Object.values(r.result.output).flatMap((v) => Array.isArray(v) ? v : typeof v === "string" ? [v] : []).join("\n"), { requirePhrase: true }).filter((f) => f.blocking);
  if (generatedFlags.length) return refusal(r.result, generatedFlags[0], refused, "The generated copy did not pass the compliance review. Try generating it again.");
  // Saved as the copy part only: the bio lines stored at this moment stay, and the link is read again when it is saved.
  const { bio_updates: _generatedBio, ...kit } = r.result.output;
  const saved = await saveKitCopy(sb, user.id, talkId, c.url ? insertLink(kit, c.url) : kit);
  if (!saved.ok) return { ok: false, code: saved.code, message: saved.code === "CONFLICT" || saved.code === "TRY_AGAIN" ? `${saved.message} You were charged once.` : "The copy was generated but could not be saved. Try again; you were charged once." };
  bump();
  return { ok: true, data: { ...kit, notice: complianceNotice(r.result) } };
}
export async function saveCopyKit(talkId: string, kit: CopyKit): Promise<ActionResult> {
  const { user, sb } = await me();
  const all = Object.values(kit).flatMap((v) => (Array.isArray(v) ? v : typeof v === "string" ? [v] : v && typeof v === "object" ? Object.values(v) : [])).join("\n");
  const flags = complianceFlags(all).filter((f) => f.blocking);
  if (flags.length) return { ok: false, code: "COMPLIANCE", message: `${flags[0].rule}: "${flags[0].quote}". ${flags[0].fix}` };
  const saved = await saveKitCopy(sb, user.id, talkId, kit);
  if (!saved.ok) return saved;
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
  const positioning = await positioningBlock(sb, talkId);
  const r = await runActionForUser<{ linkedin_about: string; website_bio: string; signature_line: string }>("bio_updater", { talkId, attempt: attemptToken(["bio_updates", kit.bio_updates ?? null, refusedId(refused)]), idempotencyKey: `bio-updater:${talkId}`, vars: withPositioning("bio_updater", { event_name: c.eventName, year: String(c.year), current_texts: JSON.stringify(texts), idea_json: c.ideaJson, profile: c.profile }, positioning) });
  if (!r.ok) return r;
  const generatedFlags = complianceFlags(Object.values(r.result.output).join("\n")).filter((f) => f.blocking);
  if (generatedFlags.length) return refusal(r.result, generatedFlags[0], refused, "The generated copy did not pass the compliance review. Try again.");
  // Only the bio lines are written, by the database, onto the kit as it is stored at that moment.
  const lines = { linkedin_about: r.result.output.linkedin_about, website_bio: r.result.output.website_bio, signature_line: r.result.output.signature_line };
  const { error } = await sb.rpc("save_launch_kit", { p_talk: talkId, p_part: "bio", p_value: lines, p_link: null, p_seen: null });
  if (error) return { ok: false, code: codeOf(error.message ?? ""), message: "The copy was generated but could not be saved. Try again; you were charged once." };
  bump();
  return { ok: true, data: { ...r.result.output, notice: complianceNotice(r.result) } };
}
