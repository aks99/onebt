// Promptfoo prompt functions: one per action. Each returns the messages runAiAction sends, built by the
// same renderer, so the evals test the exact prompts the product uses. The structured-output tool is
// attached by the provider config.
//
// PROMPT_VERSIONS names the versions under test, for example "outline=v2,linter=v3"; any action not named
// uses the registry version. A version that cannot be rendered fails the eval instead of falling back.
import { actionSpec, buildPromptVersion } from "../../prompts/src/index.ts";

const versions = Object.fromEntries((process.env.PROMPT_VERSIONS ?? "").split(",").filter(Boolean).map((pair) => pair.split("=").map((s) => s.trim())));
for (const action of Object.keys(versions)) actionSpec(action);   // a misspelt action must not quietly test the registry version

function make(action) {
  return async ({ vars }) => {
    const { system, user } = buildPromptVersion(action, vars, versions[action] ?? actionSpec(action).version);
    return [{ role: "system", content: system }, { role: "user", content: user }];
  };
}
export const linter = make("linter");
export const idea_scorecard = make("idea_scorecard");
export const outline = make("outline");
export const script_section = make("script_section");
export const prior_stages_framing = make("prior_stages_framing");
export const personalization = make("personalization");
export const run_log_summary = make("run_log_summary");
export const event_tagging = make("event_tagging");
