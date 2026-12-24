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

const CHECKS: Record<string, (output: unknown) => void> = { script_rubric: completeRubric };

/** Throws when the output of this action is structurally valid but not usable. */
export function checkOutput(actionKey: string, output: unknown): void {
  CHECKS[actionKey]?.(output);
}
