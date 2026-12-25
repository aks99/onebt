import { cache } from "react";
import { supabaseServer } from "@/lib/supabase/server";
import { loadJourneyState, type Talk } from "@/lib/talks";
import { toWorkspaceView } from "./progress";
import type { DimensionKey, SentenceKey, StepKey, StoryType, WorkspaceFacts, WorkspaceView } from "./types";
import { STEPS } from "./steps";

type Sb = Awaited<ReturnType<typeof supabaseServer>>;

// One read of the journey per request. The layout and the page hold different `talk` objects, so the cache is keyed on
// the values the read uses (strings compare by value), not on the object. Outside a render React's cache does not
// memoize, which is right for a server action: it asks again.
const memo = cache((userId: string, talkKey: string) => loadJourneyState(userId, JSON.parse(talkKey) as Talk));
export function journeyStateFor(userId: string, talk: Talk) {
  const { id, path, stage, slot_minutes, event_date, publication } = talk;
  return memo(userId, JSON.stringify({ id, user_id: userId, path, stage, slot_minutes, event_date, publication }));
}

const STORY_TYPES: readonly StoryType[] = ["origin", "turning_point", "proof", "failure_lesson", "audience_win", "contrarian", "vision"];
const SENTENCE_KEYS: readonly SentenceKey[] = ["promise", "divergent", "party", "thesis", "hook", "bio"];
const DIMENSIONS: readonly string[] = ["idea_originality", "hook_clarity", "story_strength", "bio_authority", "video_presence", "target_fit", "pitch_sharpness", "stage_readiness"];
const STEP_KEYS = new Set<string>(STEPS.map((s) => s.key));
const isObj = (v: unknown): v is Record<string, unknown> => typeof v === "object" && v !== null && !Array.isArray(v);
const count = (v: unknown) => (typeof v === "number" && Number.isFinite(v) && v >= 0 ? Math.floor(v) : null);

// The database's snake_case answer to WorkspaceFacts. Anything that is not the shape the function promises gives null:
// a progress number built from a half-understood answer is worse than none.
export function parseFacts(raw: unknown): WorkspaceFacts | null {
  if (!isObj(raw)) return null;
  const { sentences, core_story_types, avatar, pitch_pack, scorecards, latest_scorecard, visibility_score, plan, whats_new_open, skipped } = raw;
  const scorecardCount = count(scorecards), open = count(whats_new_open);
  if (!isObj(sentences) || !Array.isArray(core_story_types) || !Array.isArray(skipped) || typeof avatar !== "boolean" || typeof pitch_pack !== "boolean" || scorecardCount === null || open === null) return null;
  if (visibility_score !== null && visibility_score !== undefined && (typeof visibility_score !== "number" || !Number.isFinite(visibility_score))) return null;

  let latest: WorkspaceFacts["latestScorecard"] = null;
  if (isObj(latest_scorecard)) {
    const { id, overall, lowest, created_at } = latest_scorecard;
    if (typeof id !== "string" || typeof overall !== "number" || typeof lowest !== "string" || !DIMENSIONS.includes(lowest) || typeof created_at !== "string") return null;
    latest = { id, overall, lowest: lowest as DimensionKey, createdAt: created_at };
  } else if (latest_scorecard !== null && latest_scorecard !== undefined) return null;

  let planFacts: WorkspaceFacts["plan"] = null;
  if (isObj(plan)) {
    const done = count(plan.done), total = count(plan.total);
    if (typeof plan.id !== "string" || done === null || total === null || (plan.status !== "active" && plan.status !== "archived")) return null;
    planFacts = { id: plan.id, done, total, status: plan.status };
  } else if (plan !== null && plan !== undefined) return null;

  const sentenceFacts: WorkspaceFacts["sentences"] = {};
  for (const k of SENTENCE_KEYS) if (sentences[k] === true) sentenceFacts[k] = true;
  return {
    sentences: sentenceFacts,
    coreStoryTypes: [...new Set(core_story_types.filter((t): t is StoryType => STORY_TYPES.includes(t as StoryType)))],
    avatar, pitchPack: pitch_pack, scorecards: scorecardCount, latestScorecard: latest,
    visibilityScore: typeof visibility_score === "number" ? visibility_score : null,
    plan: planFacts, whatsNewOpen: open,
    skipped: [...new Set(skipped.filter((k): k is StepKey => typeof k === "string" && STEP_KEYS.has(k)))],
  };
}

export async function loadFacts(sb: Sb, talkId: string): Promise<WorkspaceFacts | null> {
  try {
    const { data, error } = await sb.rpc("workspace_facts", { p_talk: talkId });
    return error ? null : parseFacts(data);
  } catch { return null; }
}

// Null when the facts are unreadable or the journey read had an error: the shell then shows today's layout and the rail
// never carries a number built from a failed read.
export async function loadWorkspaceView(userId: string, talk: Talk, flags: string[], firstName: string | null, memberAccess: boolean): Promise<WorkspaceView | null> {
  const sb = await supabaseServer();
  const [facts, state] = await Promise.all([loadFacts(sb, talk.id), journeyStateFor(userId, talk).catch(() => null)]);
  if (!facts || !state || state.hadError) return null;
  return toWorkspaceView({ talkId: talk.id, input: state.input, facts, flags, firstName, memberAccess });
}
