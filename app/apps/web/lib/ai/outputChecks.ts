import { complianceFlags } from "../amplify/rules";
import { validateClipPlan } from "../amplify/phase2";
import { outlineUsable } from "../write/rules";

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

const CHECKS: Record<string, (output: unknown) => void> = { script_rubric: completeRubric, upload_pack: launchCopyPasses("upload_pack"), launch_copy: launchCopyPasses("launch_copy"), clip_plan: clipsWithinSixtySeconds, script_section: sectionHasWords, outline: outlineHasContent, bio_updater: launchCopyPasses("bio_updater") };

/** Throws when the output of this action is structurally valid but not usable. */
export function checkOutput(actionKey: string, output: unknown): void {
  CHECKS[actionKey]?.(output);
  const usable = USABLE[actionKey];
  if (usable) carriesResult(actionKey, usable)(output);
}
