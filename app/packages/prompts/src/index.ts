import { existsSync, readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import registryJson from "../registry.json" with { type: "json" };

// Loads a versioned prompt: the shared preamble (13.1, rules R1 to R11) plus the action body with
// its placeholders filled. Missing placeholders are an error, never silently empty.

const moduleRoot = join(dirname(fileURLToPath(import.meta.url)), "..");
// Next compiles import.meta.url to a build-time path. The traced files also ship
// under packages/prompts when the server build is moved to its runtime directory.
const promptRoot = [join(process.cwd(), "packages/prompts"), join(process.cwd(), "../../packages/prompts"), moduleRoot]
  .find((root) => existsSync(join(root, "preamble.md"))) ?? moduleRoot;
export type ModelKey = "sonnet" | "haiku";
export interface ActionSpec {
  model: ModelKey; credits: number; plan: "public" | "spark" | "member" | "curator";
  allowance?: string; allowanceOncePer?: string; fairUse?: { key: string; cap: number }; flag?: string;
  gates: string[]; lint: boolean; version: string; maxTokens: number; maxInputChars?: number;
}
export const registry = registryJson as unknown as { actions: Record<string, ActionSpec>; models: Record<ModelKey, { id: string; inputPerMTok: number; outputPerMTok: number; cacheReadPerMTok: number }> };

export function actionSpec(key: string): ActionSpec {
  if (!Object.hasOwn(registry.actions, key)) throw new Error(`UNKNOWN_ACTION: ${key}`);
  return registry.actions[key];
}
export function preamble(): string { return readFileSync(join(promptRoot, "preamble.md"), "utf8"); }
export function promptBody(key: string, version = actionSpec(key).version): string {
  actionSpec(key);
  if (!/^[a-z0-9][a-z0-9._-]*$/i.test(version)) throw new Error("INVALID_PROMPT_VERSION");
  const body = readFileSync(join(promptRoot, `actions/${key}/${version}.md`), "utf8");
  if (!body.trim()) throw new Error("EMPTY_PROMPT");
  return body;
}
export function outputSchema(key: string): Record<string, unknown> {
  return JSON.parse(readFileSync(join(promptRoot, `actions/${key}/schema.json`), "utf8"));
}
export function render(template: string, vars: Record<string, unknown>): string {
  const missing: string[] = [];
  const out = template.replace(/\{\{(\w+)\}\}/g, (_, k: string) => {
    if (!(k in vars)) { missing.push(k); return ""; }
    const v = vars[k];
    return typeof v === "string" ? v : v === undefined || v === null ? "" : JSON.stringify(v, null, 1);
  });
  if (missing.length) throw new Error(`MISSING_PLACEHOLDERS: ${missing.join(", ")}`);
  return out;
}
export interface BuiltPrompt { system: string; user: string; version: string }

// The active version, or the registry's when the active one cannot be used. A fallback is always returned with
// its cause, so the caller can report that the version marked active is not the one that ran.
export function buildPrompt(key: string, vars: Record<string, unknown>, activeVersion?: string | null): BuiltPrompt & { fallback?: { from: string; error: unknown } } {
  const defaultVersion = actionSpec(key).version;
  if (!activeVersion || activeVersion === defaultVersion) return buildPromptVersion(key, vars, defaultVersion);
  try { return buildPromptVersion(key, vars, activeVersion); }
  catch (error) { return { ...buildPromptVersion(key, vars, defaultVersion), fallback: { from: activeVersion, error } }; }
}

// Why a version cannot run in production, or null. The app sends each action the inputs its registry version
// reads, so a version that reads anything else would fail on every request and fall back.
export function promptVersionProblem(key: string, version: string): { code: "PROMPT_NOT_DEPLOYED" | "PROMPT_INPUTS_CHANGED"; message: string } | null {
  try { promptBody(key, version); }
  catch { return { code: "PROMPT_NOT_DEPLOYED", message: "its file is missing from the deployment" }; }
  const inputs = Object.fromEntries(Array.from(promptBody(key).matchAll(/\{\{(\w+)\}\}/g), ([, name]) => [name, "x"]));
  try { buildPromptVersion(key, inputs, version); return null; }
  catch (error) {
    const missing = String((error as Error).message).match(/^MISSING_PLACEHOLDERS: (.*)$/)?.[1];
    return { code: "PROMPT_INPUTS_CHANGED", message: missing ? `it reads inputs the app does not send (${missing})` : "its layout does not match how the app sends this prompt" };
  }
}

// Exactly this version, or an error. The evals use it too, so what is evaluated is what the product sends.
export function buildPromptVersion(key: string, vars: Record<string, unknown>, version: string): BuiltPrompt {
  const template = promptBody(key, version);
  const body = render(template, vars);
  if (key === "script_section") {
    // Without these marks the split below would silently drop the outline or the earlier sections.
    if (!["\nMatch the speaker's rhythm", "\nFinalized outline: ", "\nPrior sections:"].every((mark) => template.includes(mark))) throw new Error("PROMPT_LAYOUT");
    const [main, priorAndProfile] = body.split("\nPrior sections:");
    const styleStart = main.indexOf("\nMatch the speaker's rhythm");
    const variableSection = styleStart < 0 ? main : main.slice(0, styleStart);
    const style = styleStart < 0 ? "" : main.slice(styleStart + 1);
    // Static writing rules, writing sample, and the finalized outline stay in the cached system.
    // Only section-specific instructions and continuity context are sent in the user message.
    const outlineMatch = style.match(/Finalized outline: ([\s\S]*)$/);
    const staticRules = style.replace(/\nFinalized outline: [\s\S]*$/, "");
    const cachedSystem = `${preamble()}\n\n${staticRules}\nFinalized outline: ${outlineMatch?.[1] ?? ""}`;
    const variableContext = priorAndProfile ?? "";
    return { system: cachedSystem, user: `${variableSection}${variableContext ? `\nPrior sections:${variableContext}` : ""}`, version: `${key}.${version}` };
  }
  return { system: preamble(), user: body, version: `${key}.${version}` };
}
export function estimateCostUsd(model: ModelKey, inputTokens: number, outputTokens: number, cacheReadTokens = 0): number {
  const m = registry.models[model];
  return (inputTokens * m.inputPerMTok + outputTokens * m.outputPerMTok + cacheReadTokens * m.cacheReadPerMTok) / 1_000_000;
}
