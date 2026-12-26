import { promptVersionProblem, registry } from "@onebigtalk/prompts";

export interface PromptVersionRow { action_key: string; version: string; active: boolean; eval_pass_rate: number | null }
export interface PromptRuntime { version: string; active: string; problem: string | null }

// What each action really runs, by the same rules as activePromptVersion and buildPrompt: the active row if its
// evaluation passed and its file renders with the app's inputs, otherwise the registry version. The console shows
// both when they differ, so "active" never hides a fallback.
export function promptRuntime(rows: PromptVersionRow[]): Record<string, PromptRuntime> {
  return Object.fromEntries(Object.entries(registry.actions).map(([key, spec]) => {
    const row = rows.find((r) => r.action_key === key && r.active);
    if (!row) return [key, { version: spec.version, active: spec.version, problem: null }];
    const problem = Number(row.eval_pass_rate) !== 100 ? "its evaluation has not passed" : promptVersionProblem(key, row.version)?.message ?? null;
    return [key, { version: problem ? spec.version : row.version, active: row.version, problem }];
  }));
}
