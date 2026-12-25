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

const CHECKS: Record<string, (output: unknown) => void> = { script_rubric: completeRubric, upload_pack: launchCopyPasses("upload_pack"), launch_copy: launchCopyPasses("launch_copy"), clip_plan: clipsWithinSixtySeconds, script_section: sectionHasWords, outline: outlineHasContent, bio_updater: launchCopyPasses("bio_updater") };

/** Throws when the output of this action is structurally valid but not usable. */
export function checkOutput(actionKey: string, output: unknown): void {
  CHECKS[actionKey]?.(output);
}
