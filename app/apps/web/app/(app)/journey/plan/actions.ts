"use server";
import { revalidatePath } from "next/cache";
import type { ActionResult } from "@/app/(app)/find/idea-lab/actions";
import { attemptToken, complianceNotice } from "@/lib/ai/server";
import { supabaseServer } from "@/lib/supabase/server";
import { GENERIC_ERROR } from "@/lib/ui/copy";
import { memberForAction, type WorkspaceSb } from "@/lib/workspace/access";
import { recordFieldVersion } from "@/lib/workspace/fields";
import { runMemberGeneration } from "@/lib/workspace/generate";
import { applyTick, countDone, countTotal, isPitchItem, mergeTailored, parseTicks, parseWeeks, pickAnchor } from "@/lib/workspace/plan";
import { buildWeeks } from "@/lib/workspace/planTemplates";
import { DIMENSION_LABELS, dimensionRules } from "@/lib/workspace/scorecard";
import { loadRuleEvidence } from "@/lib/workspace/scorecardEvidence";
import { DIMENSIONS, type DimensionKey, type FieldSource, type PlanWeek, type RuleEvidence, type ScorecardRow } from "@/lib/workspace/types";

// The 30-day plan and the pitch check. Every argument comes from the browser, so each is checked before use. Ticks are
// optimistic writes matched on updated_at, so two tabs or two quick presses never undo each other.

const fail = (code: string, message: string): { ok: false; code: string; message: string } => ({ ok: false, code, message });
const BAD_INPUT = fail("BAD_INPUT", "That did not look right. Reload the page and try again.");
const TRY_AGAIN = fail("TRY_AGAIN", GENERIC_ERROR);
const isId = (v: unknown): v is string => typeof v === "string" && v.length > 0 && v.length <= 64;
const WHERE_MAX = 2000;
const TRIES = 3;
const SOURCES: readonly string[] = ["system", "member", "polish"];

function refresh() { for (const p of ["/journey/plan", "/today", "/journey"]) revalidatePath(p); }

interface PlanRowFull { id: string; talk_id: string; user_id: string; status: "active" | "archived"; weeks: unknown; where_start: string; anchor_dimension: string; tailored: boolean; updated_at: string }
const PLAN_COLUMNS = "id, talk_id, user_id, status, weeks, where_start, anchor_dimension, tailored, updated_at";

async function readPlan(sb: WorkspaceSb, planId: string): Promise<{ row: PlanRowFull } | { error: ReturnType<typeof fail> }> {
  const { data, error } = await sb.from("stage_plans").select(PLAN_COLUMNS).eq("id", planId).maybeSingle();
  if (error) return { error: TRY_AGAIN };
  if (!data) return { error: fail("NOT_FOUND", "That plan is not here.") };
  return { row: data as unknown as PlanRowFull };
}

/** For an action that takes a plan id: the row is read with the member's own client, then the talk it belongs to is checked. */
async function openPlan(planId: unknown) {
  if (!isId(planId)) return { error: BAD_INPUT };
  const sb = await supabaseServer();
  const first = await readPlan(sb, planId);
  if ("error" in first) return first;
  const me = await memberForAction(first.row.talk_id);
  if (!me.ok) return { error: me };
  if (first.row.user_id !== me.userId) return { error: fail("NOT_FOUND", "That plan is not here.") };
  return { row: first.row, me, planId };
}

const SCORECARD_COLUMNS = "id, method, overall, lowest_dimension, dimensions, top_fixes, created_at";
/** The newest scorecard. A failed read is told apart from "none yet". */
async function readScorecard(sb: WorkspaceSb, talkId: string): Promise<{ ok: true; row: ScorecardRow | null } | { ok: false }> {
  const { data, error } = await sb.from("readiness_scorecards").select(SCORECARD_COLUMNS).eq("talk_id", talkId).order("created_at", { ascending: false }).limit(1).maybeSingle();
  return error ? { ok: false } : { ok: true, row: (data as unknown as ScorecardRow | null) ?? null };
}

// ---------------------------------------------------------------- start

export async function startPlan(talkId: string, anchor?: DimensionKey): Promise<ActionResult<{ planId: string }>> {
  try {
    if (anchor !== undefined && anchor !== null && (typeof anchor !== "string" || !(DIMENSIONS as readonly string[]).includes(anchor))) return BAD_INPUT;
    const me = await memberForAction(talkId);
    if (!me.ok) return me;
    const { sb, userId, talk } = me;

    const card = await readScorecard(sb, talk.id);
    if (!card.ok) return fail("TRY_AGAIN", "Your scorecard could not be read just now. Nothing was changed. Try again.");
    let rules: ReturnType<typeof dimensionRules> | null = null;
    if (!card.row) {
      const evidence = await loadRuleEvidence(sb, userId, talk).catch(() => null);
      rules = evidence ? dimensionRules(evidence) : null;
      if (!rules) return fail("TRY_AGAIN", "What you have filled in could not be read just now. Nothing was changed. Try again.");
    }
    const pick = pickAnchor({ scorecard: card.row, rules, chosen: anchor ?? undefined });
    const weeks = buildWeeks(pick.anchor, pick.second);

    const { data: active, error: readError } = await sb.from("stage_plans").select("id").eq("talk_id", talk.id).eq("status", "active");
    if (readError) return fail("TRY_AGAIN", "Your plan could not be read just now. Nothing was changed. Try again.");
    const oldIds = ((active as { id: string }[] | null) ?? []).map((r) => r.id);
    if (oldIds.length) {
      const { data: archived, error } = await sb.from("stage_plans").update({ status: "archived" }).eq("talk_id", talk.id).eq("status", "active").select("id");
      if (error || !Array.isArray(archived)) return fail("TRY_AGAIN", "Your plan could not be changed just now. Nothing was changed. Try again.");
    }
    const { data: made, error: insertError } = await sb.from("stage_plans").insert({
      talk_id: talk.id, user_id: userId, status: "active", anchor_dimension: pick.anchor, anchor_source: pick.source,
      scorecard_id: card.row?.id ?? null, weeks, actions_total: countTotal(weeks), actions_done: 0, tailored: false, where_start: "",
    }).select("id");
    const id = (made as { id: string }[] | null)?.[0]?.id;
    if (insertError || !id) {
      // Put the old plan back, so a failure never leaves the member with no plan.
      let restored = oldIds.length === 0;
      if (oldIds.length) {
        const { data: back, error } = await sb.from("stage_plans").update({ status: "active" }).in("id", oldIds).eq("status", "archived").select("id");
        restored = !error && Array.isArray(back) && back.length > 0;
      }
      refresh();
      if (/ROW_LIMIT_REACHED/.test(insertError?.message ?? "")) return fail("ROW_LIMIT_REACHED", "This talk already has as many plans as it can hold. Your current plan is still open and nothing was changed.");
      return fail("TRY_AGAIN", restored ? "The new plan could not be saved. Your current plan is still open and nothing was changed. Try again." : "The new plan could not be saved, and another plan may have been started at the same moment. Reload the page to see it.");
    }
    refresh();
    return { ok: true, data: { planId: id } };
  } catch { return TRY_AGAIN; }
}

// ---------------------------------------------------------------- tick

export async function toggleAction(planId: string, actionId: string, done: boolean): Promise<ActionResult<{ done: number; total: number; weeks: PlanWeek[] }>> {
  try {
    if (!isId(planId) || !isId(actionId) || typeof done !== "boolean") return BAD_INPUT;
    const opened = await openPlan(planId);
    if ("error" in opened) return opened.error;
    const { me } = opened;
    let row = opened.row;
    for (let attempt = 0; attempt < TRIES; attempt++) {
      if (attempt > 0) {
        const again = await readPlan(me.sb, planId);
        if ("error" in again) return again.error;
        row = again.row;
      }
      if (row.status !== "active") return fail("PLAN_ARCHIVED", "That plan was replaced by a newer one, so it was not changed.");
      const weeks = parseWeeks(row.weeks);
      const t = applyTick(weeks, actionId, done, new Date().toISOString());
      if (!t.found) return fail("NOT_FOUND", "That action is not in this plan.");
      if (!t.changed) return { ok: true, data: { done: countDone(weeks), total: countTotal(weeks), weeks } };   // already that way
      const { data, error } = await me.sb.from("stage_plans").update({ weeks: t.weeks, actions_done: countDone(t.weeks) })
        .eq("id", planId).eq("status", "active").eq("updated_at", row.updated_at).select("id");
      if (error) return fail("TRY_AGAIN", "That tick was not saved. Try again.");
      if (Array.isArray(data) && data.length > 0) { refresh(); return { ok: true, data: { done: countDone(t.weeks), total: countTotal(t.weeks), weeks: t.weeks } }; }
      // Nothing matched: the row changed under us (another tick). Read it again and apply this one on top.
    }
    return fail("TRY_AGAIN", "That tick was not saved because the plan kept changing. Try again.");
  } catch { return TRY_AGAIN; }
}

// ---------------------------------------------------------------- where I start

export async function saveWhereStart(planId: string, text: string, source?: FieldSource): Promise<ActionResult> {
  try {
    if (!isId(planId) || typeof text !== "string") return BAD_INPUT;
    if (source !== undefined && source !== null && !SOURCES.includes(source)) return BAD_INPUT;
    if (text.length > WHERE_MAX) return fail("TEXT_TOO_LONG", `This box holds ${WHERE_MAX} characters at most. Yours is ${text.length}. Shorten it and save again. Nothing was cut.`);
    const opened = await openPlan(planId);
    if ("error" in opened) return opened.error;
    const { me, row } = opened;
    if (row.status !== "active") return fail("PLAN_ARCHIVED", "That plan was replaced by a newer one, so it was not changed.");
    const { data, error } = await me.sb.from("stage_plans").update({ where_start: text }).eq("id", planId).eq("status", "active").select("id");
    if (error || !Array.isArray(data) || data.length === 0) return fail("TRY_AGAIN", "That was not saved. Your text is still on the page. Try again.");
    await recordFieldVersion(me.sb, { userId: me.userId, talkId: row.talk_id, fieldKey: "plan.where_start", value: text, source: source ?? "member" });
    refresh();
    return { ok: true };
  } catch { return TRY_AGAIN; }
}

// ---------------------------------------------------------------- tailor

const clip = (v: unknown, n: number) => (typeof v === "string" ? v.slice(0, n) : "");
const INPUT_BUDGET = 18000;   // under the action's maxInputChars (20000), which counts every variable

function evidenceFacts(e: RuleEvidence, idea: Record<string, unknown> | null, withStories: boolean) {
  return {
    idea_locked: e.ideaLocked, idea_sentence: clip(e.ideaSentence, 300), belief_challenged: clip(e.beliefChallenged, 300), why_you: clip(e.whyYou, 400),
    locked_idea: idea ? { title: clip(idea.title_working, 120), throughline: clip(idea.throughline, 300), belief_challenged: clip(idea.belief_challenged, 300), why_this_speaker: clip(idea.why_this_speaker, 400) } : null,
    party_version_saved: e.partySaved, promise_complete: e.promiseComplete, bio: clip(e.bio, 500), prior_stages: e.priorStages,
    pitch_video_link: e.pitchVideoLink, shots_ticked: e.shotsTicked, self_review_answers: e.selfReviewAnswers,
    tracked_events: e.trackedEvents, avatar_saved: e.avatarSaved, pitch_pack: e.pitchPack, pitch_pack_stale: e.pitchPackStale, idea_statement_words: e.ideaStatementWords,
    brief_ready: e.briefReady, accepted: e.accepted, script_locked: e.scriptLocked, beats_mastered: e.beatsMastered, beats_total: e.beatsTotal,
    core_stories: withStories ? (Array.isArray(e.coreStories) ? e.coreStories.slice(0, 7) : []).map((s) => ({ type: s.type, title: clip(s.title, 80), takeaway: clip(s.takeaway, 200) })) : [],
  };
}

export async function tailorPlan(planId: string): Promise<ActionResult<{ weeks: PlanWeek[]; whereStart: string; notice: string | null }>> {
  try {
    const opened = await openPlan(planId);
    if ("error" in opened) return opened.error;
    const { me, row } = opened;
    if (row.status !== "active") return fail("PLAN_ARCHIVED", "That plan was replaced by a newer one, so it was not changed.");
    const talk = me.talk;

    const card = await readScorecard(me.sb, talk.id);
    if (!card.ok) return fail("TRY_AGAIN", "Your scorecard could not be read just now. Nothing was sent or charged. Try again.");
    const evidence = await loadRuleEvidence(me.sb, me.userId, talk).catch(() => null);
    if (!evidence) return fail("TRY_AGAIN", "What you have filled in could not be read just now. Nothing was sent or charged. Try again.");
    const { data: idea, error: ideaError } = await me.sb.from("ideas").select("title_working, throughline, belief_challenged, why_this_speaker").eq("talk_id", talk.id).eq("user_id", me.userId).eq("status", "locked").maybeSingle();
    if (ideaError) return fail("TRY_AGAIN", "Your idea could not be read just now. Nothing was sent or charged. Try again.");

    const weeks = parseWeeks(row.weeks);
    const template_json = JSON.stringify(weeks.map((w) => ({ week: w.week, focus: w.focus, actions: w.actions.map((a) => ({ id: a.id, text: a.text })) })));
    const scorecard_json = card.row
      ? JSON.stringify((Array.isArray(card.row.dimensions) ? card.row.dimensions : []).slice(0, 8).map((d) => ({ dimension: DIMENSION_LABELS[d.key] ?? clip(d.key, 40), reason: clip(d.reason, 300), fix: clip(d.fix, 300) })))
      : "none yet";
    let evidence_json = JSON.stringify(evidenceFacts(evidence, idea as Record<string, unknown> | null, true));
    if (template_json.length + scorecard_json.length + evidence_json.length > INPUT_BUDGET) evidence_json = JSON.stringify(evidenceFacts(evidence, idea as Record<string, unknown> | null, false));
    if (template_json.length + scorecard_json.length + evidence_json.length > INPUT_BUDGET) return fail("TOO_LONG", "There is too much in your workspace to tailor in one go. Nothing was sent or charged.");

    const anchor = (DIMENSIONS as readonly string[]).includes(row.anchor_dimension) ? DIMENSION_LABELS[row.anchor_dimension as DimensionKey] : "";
    const r = await runMemberGeneration<{ where_start?: unknown; weeks?: unknown }>("stage_plan", {
      talkId: talk.id,
      attempt: attemptToken([planId, attemptToken(weeks.map((w) => w.actions.map((a) => a.text)))]),
      vars: { anchor_label: anchor, template_json, scorecard_json, evidence_json },
    });
    if (!r.ok) return { ok: false, code: r.code, message: r.message, detail: r.detail };
    const output = r.result.output;
    const notice = complianceNotice(r.result);

    // Ticks made while this ran must survive: merge into the newest row, matching updated_at.
    let current = row;
    const saveFail = fail("TRY_AGAIN", "The tailored plan could not be saved, and your plan was not changed. Try again. You will not be charged again for the same request.");
    for (let attempt = 0; attempt < TRIES + 1; attempt++) {
      if (attempt > 0) {
        const again = await readPlan(me.sb, planId);
        if ("error" in again) return saveFail;
        current = again.row;
      }
      if (current.status !== "active") return fail("PLAN_ARCHIVED", "You started a new plan while this ran, so the old one was not changed.");
      const merged = mergeTailored(parseWeeks(current.weeks), output);
      const proposed = typeof output?.where_start === "string" ? output.where_start.trim() : "";
      // Only an empty box takes our system's words: what the member wrote is never replaced.
      const fillWhere = !current.where_start.trim() && proposed.length > 0 && proposed.length <= WHERE_MAX;
      const patch: Record<string, unknown> = { weeks: merged, tailored: true };
      if (fillWhere) patch.where_start = proposed;
      const { data, error } = await me.sb.from("stage_plans").update(patch).eq("id", planId).eq("status", "active").eq("updated_at", current.updated_at).select("id");
      if (error) return saveFail;
      if (Array.isArray(data) && data.length > 0) {
        if (fillWhere) await recordFieldVersion(me.sb, { userId: me.userId, talkId: talk.id, fieldKey: "plan.where_start", value: proposed, source: "system" });
        refresh();
        return { ok: true, data: { weeks: merged, whereStart: fillWhere ? proposed : current.where_start, notice } };
      }
    }
    return saveFail;
  } catch { return TRY_AGAIN; }
}

// ---------------------------------------------------------------- Before your next pitch

const isDuplicate = (e: { code?: string; message?: string } | null) => !!e && (e.code === "23505" || /duplicate key|unique/i.test(e.message ?? ""));
type CheckRow = { ticks: unknown; runs: number; updated_at: string };

async function readCheck(sb: WorkspaceSb, talkId: string): Promise<{ row: CheckRow | null } | { error: ReturnType<typeof fail> }> {
  const { data, error } = await sb.from("workspace_checklists").select("ticks, runs, updated_at").eq("talk_id", talkId).eq("key", "before_pitch").maybeSingle();
  return error ? { error: TRY_AGAIN } : { row: (data as unknown as CheckRow | null) ?? null };
}
const NOT_SAVED = fail("TRY_AGAIN", "That was not saved. Try again.");

export async function savePitchCheck(talkId: string, itemId: string, done: boolean): Promise<ActionResult<{ ticks: Record<string, boolean>; runs: number }>> {
  try {
    if (!isId(talkId) || !isPitchItem(itemId) || typeof done !== "boolean") return BAD_INPUT;
    const me = await memberForAction(talkId);
    if (!me.ok) return me;
    for (let attempt = 0; attempt < TRIES + 1; attempt++) {
      const read = await readCheck(me.sb, me.talk.id);
      if ("error" in read) return read.error;
      const ticks = parseTicks(read.row?.ticks);
      if (!!ticks[itemId] === done && read.row) return { ok: true, data: { ticks, runs: read.row.runs } };
      if (done) ticks[itemId] = true; else delete ticks[itemId];
      if (!read.row) {
        const { data, error } = await me.sb.from("workspace_checklists").insert({ talk_id: me.talk.id, user_id: me.userId, key: "before_pitch", ticks, runs: 0 }).select("talk_id");
        if (isDuplicate(error)) continue;   // another tab created it first: read it and add this tick
        if (error || !Array.isArray(data) || data.length === 0) return NOT_SAVED;
        refresh();
        return { ok: true, data: { ticks, runs: 0 } };
      }
      const { data, error } = await me.sb.from("workspace_checklists").update({ ticks }).eq("talk_id", me.talk.id).eq("key", "before_pitch").eq("updated_at", read.row.updated_at).select("talk_id");
      if (error) return NOT_SAVED;
      if (Array.isArray(data) && data.length > 0) { refresh(); return { ok: true, data: { ticks, runs: read.row.runs } }; }
    }
    return fail("TRY_AGAIN", "That tick was not saved because the list kept changing. Try again.");
  } catch { return TRY_AGAIN; }
}

export async function resetPitchCheck(talkId: string): Promise<ActionResult<{ ticks: Record<string, boolean>; runs: number }>> {
  try {
    if (!isId(talkId)) return BAD_INPUT;
    const me = await memberForAction(talkId);
    if (!me.ok) return me;
    const now = new Date().toISOString();
    for (let attempt = 0; attempt < TRIES + 1; attempt++) {
      const read = await readCheck(me.sb, me.talk.id);
      if ("error" in read) return read.error;
      if (!read.row) {
        const { data, error } = await me.sb.from("workspace_checklists").insert({ talk_id: me.talk.id, user_id: me.userId, key: "before_pitch", ticks: {}, runs: 1, last_reset_at: now }).select("talk_id");
        if (isDuplicate(error)) continue;
        if (error || !Array.isArray(data) || data.length === 0) return NOT_SAVED;
        refresh();
        return { ok: true, data: { ticks: {}, runs: 1 } };
      }
      const runs = (Number.isInteger(read.row.runs) ? read.row.runs : 0) + 1;
      const { data, error } = await me.sb.from("workspace_checklists").update({ ticks: {}, runs, last_reset_at: now }).eq("talk_id", me.talk.id).eq("key", "before_pitch").eq("updated_at", read.row.updated_at).select("talk_id");
      if (error) return NOT_SAVED;
      if (Array.isArray(data) && data.length > 0) { refresh(); return { ok: true, data: { ticks: {}, runs } }; }
    }
    return fail("TRY_AGAIN", "The list kept changing, so it was not cleared. Try again.");
  } catch { return TRY_AGAIN; }
}
