import { wordCount } from "./sentences";
import { DIMENSIONS, DIMENSION_TIE_ORDER } from "./types";
import type { DimensionCheck, DimensionKey, DimensionResult, DimensionRuleResult, DimensionRules, RuleEvidence, StoryType } from "./types";

// The Readiness Scorecard rules and the merge (plan 5.4). Pure and safe in the browser: the screen and the server read
// the same table, so the link a member follows never depends on what a model said.

export const DIMENSION_LABELS: Record<DimensionKey, string> = {
  idea_originality: "Idea originality", hook_clarity: "Hook clarity", story_strength: "Story strength", bio_authority: "Bio authority",
  video_presence: "Video presence", target_fit: "Target list fit", pitch_sharpness: "Pitch sharpness", stage_readiness: "Stage readiness",
};

const STORY_TYPES: readonly StoryType[] = ["origin", "turning_point", "proof", "failure_lesson", "audience_win", "contrarian", "vision"];
export const SHOTS_NEEDED = 6;
export const SELF_REVIEW_NEEDED = 4;
const NOTHING_TO_FIX = "There is nothing to fix in the basic check.";

export const FIX_HREF: Record<Exclude<DimensionKey, "stage_readiness">, string> = {
  idea_originality: "/find/idea-lab", hook_clarity: "/find/promise", story_strength: "/write/stories", bio_authority: "/find/pitch",
  video_presence: "/find/pitch", target_fit: "/find/events", pitch_sharpness: "/find/pitch",
};
export const STAGE_HREF = { before: "/write/brief", after: "/deliver/memorize" } as const;

/** The link for a dimension, from the table only. A saved stage_readiness row may carry either of its two table links. */
export function hrefFor(key: DimensionKey, saved?: unknown): string {
  if (key === "stage_readiness") return saved === STAGE_HREF.after ? STAGE_HREF.after : STAGE_HREF.before;
  return FIX_HREF[key];
}

// The action a failed check turns into. Keyed by the check id.
const ACTIONS: Record<string, string> = {
  idea_locked: "Lock your idea in the Idea Lab",
  idea_gate: "Rescore your idea and work on what holds it back",
  belief_filled: "Write the belief your idea challenges",
  hook_exists: "Write your idea in one sentence",
  hook_short: "Cut your idea sentence to 15 words or fewer",
  party_saved: "Save your say-it-at-a-party version",
  stories_three: "Save three core stories",
  stories_seven: "Save all seven core story types",
  stories_details: "Give every core story a turning point and a takeaway",
  bio_exists: "Write a short bio",
  bio_why_you: "Fill in why you are the one to give this talk",
  bio_prior_stage: "Log one stage you have already spoken on",
  video_link: "Save a link to your pitch video in the kit",
  video_shots: "Tick six of the eight items on the shot checklist",
  video_review: "Type all four self-review answers",
  target_three: "Track three or more events",
  target_actionable: "Save an event you can still apply to",
  target_avatar: "Save your audience profile",
  pitch_fresh: "Build your Pitch Pack, or refresh it after your edits",
  pitch_statement: "Bring your idea statement to 150 to 260 words",
  pitch_promise: "Complete your Speaker Promise",
  stage_brief: "Save your Idea Brief",
  stage_prior: "Log one stage you have already spoken on",
  stage_review: "Type a self-review of your pitch video in the kit",
  stage_script: "Lock your script",
  stage_fit: "Time a run of your locked script that fits your slot",
  stage_beats: "Master 80% of your beats",
};
/** The action a check id turns into, or a safe sentence for an id this file does not know. */
export const actionFor = (id: string): string => (Object.hasOwn(ACTIONS, id) ? ACTIONS[id] : "Work on this step");

const check = (id: string, ok: boolean, text: string): DimensionCheck => ({ id, ok, text });
const filled = (s: unknown) => typeof s === "string" && s.trim().length > 0;
const types = (e: RuleEvidence, ok: (s: RuleEvidence["coreStories"][number]) => boolean) =>
  new Set(e.coreStories.filter((s) => STORY_TYPES.includes(s.type) && ok(s)).map((s) => s.type)).size;

export const dimensionRules: DimensionRules = (e) => {
  const withBody = (s: RuleEvidence["coreStories"][number]) => filled(s.title) && filled(s.moment);
  const sentenceWords = wordCount(e.ideaSentence);
  const stories = e.coreStories;
  const mastered = e.beatsTotal > 0 && e.beatsMastered / e.beatsTotal >= 0.8;
  const rows: [DimensionKey, string, [DimensionCheck, DimensionCheck, DimensionCheck]][] = [
    ["idea_originality", FIX_HREF.idea_originality, [
      check("idea_locked", e.ideaLocked, "Your idea is locked"),
      check("idea_gate", e.ideaLocked && e.ideaGatePassed, "Your idea passed the idea check"),
      check("belief_filled", filled(e.beliefChallenged), "You named the belief your idea challenges")]],
    ["hook_clarity", FIX_HREF.hook_clarity, [
      check("hook_exists", filled(e.ideaSentence), "You have your idea in one sentence"),
      check("hook_short", sentenceWords > 0 && sentenceWords <= 15, "Your idea sentence is 15 words or fewer"),
      check("party_saved", e.partySaved, "Your party version is saved")]],
    ["story_strength", FIX_HREF.story_strength, [
      check("stories_three", types(e, withBody) >= 3, "You have saved 3 core story types"),
      check("stories_seven", types(e, withBody) >= 7, "You have saved all 7 core story types"),
      check("stories_details", stories.length > 0 && stories.every((s) => filled(s.turningPoint) && filled(s.takeaway)), "Every core story has a turning point and a takeaway")]],
    ["bio_authority", FIX_HREF.bio_authority, [
      check("bio_exists", filled(e.bio), "You have a bio"),
      check("bio_why_you", filled(e.whyYou), "Your \"why you\" is filled in"),
      check("bio_prior_stage", e.priorStages >= 1, "You have logged a prior stage")]],
    ["video_presence", FIX_HREF.video_presence, [
      check("video_link", e.pitchVideoLink, "A pitch video link is saved in your kit"),
      check("video_shots", e.shotsTicked >= SHOTS_NEEDED, "6 of 8 shot checklist items are ticked"),
      check("video_review", e.selfReviewAnswers >= SELF_REVIEW_NEEDED, "All four self-review answers are typed")]],
    ["target_fit", FIX_HREF.target_fit, [
      check("target_three", e.trackedEvents >= 3, "You track 3 or more events"),
      check("target_actionable", e.savedEventsActionable >= 1, "A saved event can still be started"),
      check("target_avatar", e.avatarSaved, "Your audience profile is saved")]],
    ["pitch_sharpness", FIX_HREF.pitch_sharpness, [
      check("pitch_fresh", e.pitchPack && !e.pitchPackStale, "You have a Pitch Pack that is up to date"),
      check("pitch_statement", e.pitchPack && e.ideaStatementWords >= 150 && e.ideaStatementWords <= 260, "Your idea statement is 150 to 260 words"),
      check("pitch_promise", e.promiseComplete, "Your Speaker Promise is complete")]],
    ["stage_readiness", e.accepted ? STAGE_HREF.after : STAGE_HREF.before, e.accepted ? [
      check("stage_script", e.scriptLocked, "Your script is locked"),
      check("stage_fit", e.fitToTime === true, "Your last timed run fits your slot"),
      check("stage_beats", mastered, "80% of your beats are mastered")] : [
      check("stage_brief", e.briefReady, "Your Idea Brief is saved"),
      check("stage_prior", e.priorStages >= 1, "You have logged a prior stage"),
      check("stage_review", e.selfReviewAnswers >= 1, "You have typed a self-review of your pitch")]],
  ];
  return rows.map(([key, href, checks]) => ({ key, checks, href, rulesPct: Math.round((checks.filter((c) => c.ok).length / 3) * 100) } satisfies DimensionRuleResult));
};

// ----- the merge -----

export interface ModelDimension { key: DimensionKey; level: number; reason: string; fix: string }
export interface MergedScorecard {
  method: "system" | "rules"; overall: number; lowest_dimension: DimensionKey; dimensions: DimensionResult[];
  top_fixes: { key: DimensionKey; title: string; href: string }[];
}
export const CAPS = { reason: 500, fix: 240, title: 160 } as const;
const clip = (v: unknown, max: number) => {
  const s = typeof v === "string" ? v.replace(/\s+/g, " ").trim() : "";
  if (s.length <= max) return s;
  let out = s.slice(0, max - 1);
  if (/[\uD800-\uDBFF]$/.test(out)) out = out.slice(0, -1);
  return `${out.trimEnd()}…`;
};

export function mergeScorecard(rules: DimensionRuleResult[], modelDimensions: ModelDimension[] | null): MergedScorecard {
  const model = new Map<DimensionKey, ModelDimension>();
  for (const d of modelDimensions ?? []) if (d && DIMENSIONS.includes(d.key) && !model.has(d.key) && Number.isFinite(d.level)) model.set(d.key, d);
  const dimensions: DimensionResult[] = DIMENSIONS.map((key) => {
    const r = rules.find((x) => x.key === key);
    if (!r) throw new Error(`MISSING_RULES_${key}`);
    const firstFailed = r.checks.find((c) => !c.ok);
    const ruleFix = firstFailed ? actionFor(firstFailed.id) : NOTHING_TO_FIX;
    const m = model.get(key);
    if (!m) return { key, score: r.rulesPct, rulesPct: r.rulesPct, level: null, checks: r.checks, reason: "", fix: ruleFix, href: r.href };
    const level = Math.min(4, Math.max(1, Math.round(m.level))) as 1 | 2 | 3 | 4;
    const score = Math.round(0.5 * r.rulesPct + 0.5 * ((level - 1) / 3) * 100);
    return { key, score, rulesPct: r.rulesPct, level, checks: r.checks, reason: clip(m.reason, CAPS.reason), fix: clip(m.fix, CAPS.fix) || (firstFailed ? ruleFix : `Strengthen your ${DIMENSION_LABELS[key].toLowerCase()}`), href: r.href };
  });
  const method = model.size > 0 ? "system" : "rules";
  const rank = (k: DimensionKey) => DIMENSION_TIE_ORDER.indexOf(k);
  const worstFirst = [...dimensions].sort((a, b) => a.score - b.score || rank(a.key) - rank(b.key));
  return {
    method,
    overall: Math.round(dimensions.reduce((n, d) => n + d.score, 0) / dimensions.length),
    lowest_dimension: worstFirst[0].key,
    dimensions,
    top_fixes: worstFirst.filter((d) => d.score < 100).slice(0, 3).map((d) => ({ key: d.key, title: clip(d.fix, CAPS.title) || `Work on ${DIMENSION_LABELS[d.key]}`, href: d.href })),
  };
}

// ----- reading a saved row -----
// A saved row is a shape from the database, not a promise: every part is checked, the links come from the table by key
// and the texts are capped again, so a hand-edited or older row can neither break the screen nor send a member elsewhere.

export interface SavedCheck { id: string; ok: boolean; text: string }
export interface SavedDimension { key: DimensionKey; label: string; score: number; checks: SavedCheck[]; reason: string; fix: string; href: string }
export interface SavedScorecard {
  id: string; method: "system" | "rules"; overall: number; createdAt: string;
  dimensions: SavedDimension[]; topFixes: { key: DimensionKey; title: string; href: string }[];
}
const obj = (v: unknown): v is Record<string, unknown> => typeof v === "object" && v !== null && !Array.isArray(v);
const pct = (v: unknown): number | null => (typeof v === "number" && Number.isFinite(v) ? Math.min(100, Math.max(0, Math.round(v))) : null);
const isKey = (v: unknown): v is DimensionKey => typeof v === "string" && (DIMENSIONS as readonly string[]).includes(v);

export function parseSavedScorecard(raw: unknown): SavedScorecard | null {
  if (!obj(raw) || typeof raw.id !== "string" || typeof raw.created_at !== "string") return null;
  const overall = pct(raw.overall);
  if (overall === null) return null;
  const seen = new Set<DimensionKey>();
  const found: SavedDimension[] = [];
  for (const d of Array.isArray(raw.dimensions) ? raw.dimensions : []) {
    if (!obj(d) || !isKey(d.key) || seen.has(d.key)) continue;
    const score = pct(d.score);
    if (score === null) continue;
    seen.add(d.key);
    const checks = (Array.isArray(d.checks) ? d.checks : []).filter(obj).slice(0, 3)
      .map((c) => ({ id: typeof c.id === "string" ? c.id.slice(0, 40) : "", ok: c.ok === true, text: clip(c.text, 160) })).filter((c) => c.text);
    found.push({ key: d.key, label: DIMENSION_LABELS[d.key], score, checks, reason: clip(d.reason, CAPS.reason), fix: clip(d.fix, CAPS.fix), href: hrefFor(d.key, d.href) });
  }
  const dimensions = DIMENSIONS.flatMap((k) => found.filter((d) => d.key === k));
  const topFixes: SavedScorecard["topFixes"] = [];
  for (const f of Array.isArray(raw.top_fixes) ? raw.top_fixes : []) {
    if (!obj(f) || !isKey(f.key) || topFixes.length >= 3) continue;
    const title = clip(f.title, CAPS.title);
    if (title) topFixes.push({ key: f.key, title, href: hrefFor(f.key, f.href) });
  }
  return { id: raw.id, method: raw.method === "system" ? "system" : "rules", overall, createdAt: raw.created_at, dimensions, topFixes };
}
