import { complianceFlags } from "../amplify/rules";
import { validateClipPlan } from "../amplify/phase2";
import { outlineUsable } from "../write/rules";
import { DIMENSIONS } from "../workspace/types";

// Checks on a structured output that its JSON schema cannot express. runAiAction runs them right after schema
// validation, so a failure is BAD_OUTPUT: the reservation is released, nothing is saved for a retry and nothing is
// charged.

// The script rubric has eleven criteria. Script Lock reads four of them, and a criterion that is missing or scored
// twice would let the database and the editor disagree about the same rubric (script_lock_check, lockCheck).
export const SCRIPT_RUBRIC_CRITERIA = 11;

function completeRubric(output: unknown) {
  const scores = (output as { scores?: unknown } | null)?.scores;
  if (!Array.isArray(scores)) throw new Error("script_rubric: scores missing");
  const seen = new Set<number>();
  for (const score of scores) {
    const criterion = (score as { criterion?: unknown } | null)?.criterion;
    if (typeof criterion !== "number" || !Number.isInteger(criterion) || criterion < 1 || criterion > SCRIPT_RUBRIC_CRITERIA) throw new Error(`script_rubric: unknown criterion ${String(criterion)}`);
    if (seen.has(criterion)) throw new Error(`script_rubric: criterion ${criterion} scored twice`);
    seen.add(criterion);
  }
  if (seen.size !== SCRIPT_RUBRIC_CRITERIA) throw new Error(`script_rubric: ${SCRIPT_RUBRIC_CRITERIA - seen.size} criteria missing`);
}

const filled = (v: unknown) => typeof v === "string" && v.trim().length > 0;

// The eight-dimension scorecard feeds the member's overall score, so a dimension that is missing, scored twice or outside
// 1 to 4 would let the screen and the saved row disagree. Same shape as completeRubric, with names instead of numbers.
function completeScorecard(output: unknown) {
  const dims = (output as { dimensions?: unknown } | null)?.dimensions;
  if (!Array.isArray(dims)) throw new Error("readiness_scorecard: dimensions missing");
  const seen = new Set<string>();
  for (const d of dims) {
    const { key, level, reason, fix } = (d ?? {}) as { key?: unknown; level?: unknown; reason?: unknown; fix?: unknown };
    if (typeof key !== "string" || !(DIMENSIONS as readonly string[]).includes(key)) throw new Error(`readiness_scorecard: unknown dimension ${String(key)}`);
    if (seen.has(key)) throw new Error(`readiness_scorecard: ${key} scored twice`);
    if (typeof level !== "number" || !Number.isInteger(level) || level < 1 || level > 4) throw new Error(`readiness_scorecard: ${key} has no level from 1 to 4`);
    if (!filled(reason) || !filled(fix)) throw new Error(`readiness_scorecard: ${key} has no reason or no fix`);
    seen.add(key);
  }
  if (seen.size !== DIMENSIONS.length) throw new Error(`readiness_scorecard: ${DIMENSIONS.length - seen.size} dimensions missing`);
}

// The schema cannot count, so the plan's shape is checked here: weeks 1 to 4 once each, every week with at least one
// action that has an id and words. The ids are what ties a rewritten action to the template one the member ticks off.
function completePlan(output: unknown) {
  const weeks = (output as { weeks?: unknown } | null)?.weeks;
  if (!Array.isArray(weeks)) throw new Error("stage_plan: weeks missing");
  const seen = new Set<number>();
  for (const w of weeks) {
    const { week, actions } = (w ?? {}) as { week?: unknown; actions?: unknown };
    if (typeof week !== "number" || !Number.isInteger(week) || week < 1 || week > 4) throw new Error(`stage_plan: unknown week ${String(week)}`);
    if (seen.has(week)) throw new Error(`stage_plan: week ${week} appears twice`);
    seen.add(week);
    const ok = Array.isArray(actions) && actions.some((a) => { const x = (a ?? {}) as { id?: unknown; text?: unknown }; return typeof x.id === "string" && x.id.trim() && typeof x.text === "string" && x.text.trim(); });
    if (!ok) throw new Error(`stage_plan: week ${week} has no action with an id and text`);
  }
  if (seen.size !== 4) throw new Error(`stage_plan: ${4 - seen.size} weeks missing`);
}

const PILLARS = ["search", "positioning", "proof", "footprint"];
function completePillars(output: unknown) {
  const pillars = (output as { pillars?: unknown } | null)?.pillars;
  if (!Array.isArray(pillars)) throw new Error("visibility_review: pillars missing");
  const seen = new Set<string>();
  for (const p of pillars) {
    const key = (p as { key?: unknown } | null)?.key;
    if (typeof key !== "string" || !PILLARS.includes(key)) throw new Error(`visibility_review: unknown pillar ${String(key)}`);
    if (seen.has(key)) throw new Error(`visibility_review: pillar ${key} given twice`);
    if (!filled((p as { finding?: unknown }).finding)) throw new Error(`visibility_review: pillar ${key} says nothing`);
    seen.add(key);
  }
  if (seen.size !== PILLARS.length) throw new Error(`visibility_review: ${PILLARS.length - seen.size} pillars missing`);
}

// Blank names alone are not an answer: hasWords would count them. A suggestion needs a filled blank, or a note.
function suggestionSaysSomething(output: unknown) {
  const o = (output ?? {}) as { parts?: unknown; notes?: unknown };
  const suggested = Array.isArray(o.parts) && o.parts.some((p) => typeof (p as { text?: unknown } | null)?.text === "string" && ((p as { text: string }).text).trim());
  const noted = Array.isArray(o.notes) && o.notes.some((n) => typeof n === "string" && n.trim());
  if (!suggested && !noted) throw new Error("sentence_suggest: no blank filled and nothing said about what is missing");
}

// Every block of the organizer and audience screen has to have something in it: a profile with half its blocks empty is
// not worth ten credits.
function completeAvatar(output: unknown) {
  const o = (output ?? {}) as { organizer?: { looks_for?: unknown; rejects?: unknown }; audience?: { who?: unknown } };
  const some = (v: unknown, get: (x: any) => unknown) => Array.isArray(v) && v.some((x) => filled(get(x)));
  if (!some(o.organizer?.looks_for, (x) => x) || !some(o.organizer?.rejects, (x) => x?.reason)) throw new Error("audience_avatar: the organizer half is empty");
  if (!filled(o.audience?.who)) throw new Error("audience_avatar: the audience half is empty");
}

// P2-L3: copy the app itself would refuse is refused here, before the charge is settled, so a draft the member
// cannot use is released like any other bad output and is not paid for. The same rules guard what is saved.
function strings(v: unknown, out: string[] = []): string[] {
  if (typeof v === "string") out.push(v);
  else if (Array.isArray(v)) for (const x of v) strings(x, out);
  else if (v && typeof v === "object") for (const x of Object.values(v)) strings(x, out);
  return out;
}
function launchCopyPasses(name: string) {
  return (output: unknown) => {
    const blocking = complianceFlags(strings(output).join("\n")).filter((f) => f.blocking);
    if (blocking.length) throw new Error(`${name}: refused by the compliance rule "${blocking[0].rule}"`);
  };
}
// A clip over 60 seconds is refused by the clip plan screen (and by the API route), so it is not charged either.
function clipsWithinSixtySeconds(output: unknown) {
  if (!validateClipPlan((output as { clips?: unknown } | null)?.clips)) throw new Error("clip_plan: a clip is over 60 seconds or incomplete");
}

// A script section with no words is not a section: the draft would go on treating it as unwritten and the member
// would be charged for nothing (A2-M5). The same check runs on a result saved earlier.
function sectionHasWords(output: unknown) {
  const text = (output as { text?: unknown } | null)?.text;
  if (typeof text !== "string" || !text.trim()) throw new Error("script_section: the text is empty");
}

function outlineHasContent(output: unknown) {
  if (!outlineUsable(output)) throw new Error("outline: no section has a purpose or a talking point");
}

// The least a result must hold to be worth a charge. Most schemas allow a blank string or an empty list, so a model that
// answered with nothing would pass them and be paid for. `words` are top-level fields that must carry text, `lists`
// are top-level lists that must hold at least one item with words in it, and `any` means one of them is enough (a
// fact-check of a script with no checkable claim says so in its note, a pass that finds nothing to change does too, and
// prior stages that all overlap the idea are only listed as a warning). Every paid action is in the table, and a test
// fails when one is not.
type Usable = { words?: string[]; lists?: string[]; any?: boolean };
export const USABLE: Record<string, Usable> = {
  idea_generator: { lists: ["ideas"] },
  idea_scorecard: { lists: ["scores"] },
  idea_expansion: { words: ["thesis", "why_it_matters"] },
  throughline_refine: { words: ["recommended"] },
  brief_completeness: { lists: ["answers"] },
  prior_stages_framing: { words: ["experience_sentences"], lists: ["overlap_warning"], any: true },
  experience_summary: { words: ["paragraph"] },
  readiness_review: { lists: ["scores"] },
  script_rubric: {},
  pitch_pack: { words: ["one_sentence", "idea_statement"], lists: ["titles"] },
  personalization: { lists: ["fields"] },
  outline: {},
  script_section: {},
  editing_pass: { lists: ["sections", "notes"], any: true },
  factcheck: { words: ["note"], lists: ["claims"], any: true },
  beat_map: { lists: ["beats"] },
  run_log_summary: { words: ["trend"] },
  clip_plan: { lists: ["clips"] },
  launch_copy: { words: ["personal_email", "linkedin_post"] },
  upload_pack: { words: ["description"], lists: ["titles"] },
  launch_plan: { lists: ["items"] },
  bio_updater: { words: ["linkedin_about", "website_bio"] },
  quote_carousel: { lists: ["quotes"] },
  article_pitches: { words: ["article_title", "article_body"] },
  story_extract: { lists: ["stories"] },
  title_workshop: { lists: ["candidates"] },
  interview_feedback: { words: ["strength", "tighten"] },
  stage_ladder: { lists: ["steps"] },
  // Workspace actions. sentence_suggest: every blank may be empty when the material is thin and notes then says what
  // is missing, which is still an answer, so one of the two is enough (suggestionSaysSomething is the exact test).
  sentence_suggest: { lists: ["parts", "notes"], any: true },
  polish_grammar: { words: ["text"] },
  polish_stronger: { words: ["text"] },
  // The two nested halves are checked by completeAvatar.
  audience_avatar: { lists: ["pitch_angles", "myths"] },
  // A thin note leaves parts empty and asks in missing, so a title or a moment is the least a card holds.
  story_card: { words: ["title", "moment"], any: true },
  readiness_scorecard: { lists: ["dimensions"] },
  visibility_review: { words: ["headline"], lists: ["pillars"] },
  stage_plan: { lists: ["weeks"] },
};
const hasWords = (v: unknown) => strings(v).some((t) => t.trim().length > 0);
function carriesResult(name: string, rule: Usable) {
  return (output: unknown) => {
    const o = (output && typeof output === "object" ? output : {}) as Record<string, unknown>;
    const missing = [
      ...(rule.words ?? []).filter((k) => !(typeof o[k] === "string" && (o[k] as string).trim())),
      ...(rule.lists ?? []).filter((k) => !(Array.isArray(o[k]) && (o[k] as unknown[]).some(hasWords))),
    ];
    const total = (rule.words?.length ?? 0) + (rule.lists?.length ?? 0);
    if (rule.any ? missing.length >= total : missing.length) throw new Error(`${name}: nothing usable in ${missing.join(", ")}`);
  };
}

const CHECKS: Record<string, (output: unknown) => void> = { script_rubric: completeRubric, upload_pack: launchCopyPasses("upload_pack"), launch_copy: launchCopyPasses("launch_copy"), clip_plan: clipsWithinSixtySeconds, script_section: sectionHasWords, outline: outlineHasContent, bio_updater: launchCopyPasses("bio_updater"), readiness_scorecard: completeScorecard, stage_plan: completePlan, visibility_review: completePillars, sentence_suggest: suggestionSaysSomething, audience_avatar: completeAvatar };

/** Throws when the output of this action is structurally valid but not usable. */
export function checkOutput(actionKey: string, output: unknown): void {
  CHECKS[actionKey]?.(output);
  const usable = USABLE[actionKey];
  if (usable) carriesResult(actionKey, usable)(output);
}
