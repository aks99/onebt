import { DIMENSIONS } from "@/lib/workspace/types";
import { outputSchema, registry } from "@onebigtalk/prompts";
import type { AiDeps, AiResult, GateContext, Member } from "@/lib/ai/runAiAction";

// Shared by the recs-b tests: an example output made from an action's own schema, and a world of injected dependencies
// that counts every reservation, release, charge and saved result.

export const WORDS = "Plain words that say something real.";

type Schema = { type?: string; enum?: unknown[]; properties?: Record<string, Schema>; items?: Schema; minItems?: number; minLength?: number; minimum?: number; maximum?: number };
function make(schema: Schema, text: string): unknown {
  switch (schema.type) {
    case "object": return Object.fromEntries(Object.entries(schema.properties ?? {}).map(([k, v]) => [k, make(v, text)]));
    case "array": return Array.from({ length: Math.max(schema.minItems ?? 1, 1) }, () => make(schema.items ?? {}, text));
    case "string": return schema.enum ? schema.enum[0] : text;
    case "integer": case "number": return Math.min(Math.max(schema.minimum ?? 1, 1), schema.maximum ?? Infinity);
    case "boolean": return false;
    default: return text;
  }
}
const RUBRIC = Array.from({ length: 11 }, (_, i) => ({ criterion: i + 1, level: 3, reason: WORDS }));
/** A usable output for this action: every field filled, the lists with items, and the rules the schema cannot say met. */
export function validOutput(key: string, text = WORDS): Record<string, unknown> {
  const out = make(outputSchema(key) as Schema, text) as Record<string, unknown>;
  if (key === "script_rubric") out.scores = RUBRIC;
  if (key === "readiness_scorecard") out.dimensions = DIMENSIONS.map((k) => ({ key: k, level: 3, reason: text, fix: text }));
  if (key === "stage_plan") out.weeks = [1, 2, 3, 4].map((week) => ({ week, focus: text, actions: [{ id: `w${week}a1`, text }] }));
  if (key === "visibility_review") out.pillars = ["search", "positioning", "proof", "footprint"].map((k) => ({ key: k, finding: text }));
  return out;
}
/** The same shape with nothing in it: blank strings, empty lists. */
export function emptied(v: unknown): unknown {
  if (typeof v === "string") return "";
  if (Array.isArray(v)) return [];
  if (v && typeof v === "object") return Object.fromEntries(Object.entries(v).map(([k, x]) => [k, emptied(x)]));
  return v;
}
/** Every input the prompt reads, so the prompt can be built without the real screens. */
export function promptVars(key: string, body: string): Record<string, unknown> {
  return Object.fromEntries(Array.from(body.matchAll(/\{\{(\w+)\}\}/g), ([, name]) => [name, "x"]));
}

export const asAll: GateContext = { talkId: "t1", ideaLocked: true, briefCharCount: 900, outlineStatus: "final", researchComplete: true, eventAiPolicy: "allowed", scriptLocked: true, dossierCharCount: 900, allowanceScopeId: "scope-1", cacheResult: true };
export const founding: Member = { id: "u1", role: "member", plan: "founding", hasMemberAccess: true, aiEnabled: true };

export type World = ReturnType<typeof world>;
export function world(opts: { reply?: (schema: Record<string, unknown>, n: number) => unknown; modelFailsFirst?: boolean; finishFails?: boolean; cacheReadFails?: boolean; linterBlocks?: boolean } = {}) {
  const state = { reserved: [] as any[], released: [] as any[], finished: [] as any[], logs: [] as any[], reports: [] as string[], calls: 0, cache: new Map<string, AiResult>(), claimed: new Set<string>() };
  const linter = JSON.stringify(outputSchema("linter"));
  const deps: AiDeps = {
    flagEnabled: async () => true,
    reserveUsage: async (r) => { state.reserved.push(r); return { ledgerId: state.reserved.length, credits: r.credits, allowanceTaken: !!r.allowanceKey, fairUseTaken: !!r.fairUseKey }; },
    releaseUsage: async (id, note) => { state.released.push({ id, note }); },
    finishUsage: async (done) => {
      if (opts.finishFails) throw new Error("database unavailable");
      state.finished.push(done);
      if (done.cacheKey && done.result) state.cache.set(`${done.userId}:${done.cacheKey}`, done.result);
      return { creditsCharged: done.call.creditsCharged };
    },
    resolveUsage: async () => ({ creditsCharged: 0 }),
    callModel: async (_model, _system, _user, schema) => {
      state.calls++;
      const isLinter = JSON.stringify(schema) === linter;
      if (isLinter) return { text: JSON.stringify({ flags: opts.linterBlocks ? [{ rule: "R2", quote: "my book", why: "selling", fix: "the research" }] : [], self_promotion_score: 0, blocking: !!opts.linterBlocks }), inputTokens: 10, outputTokens: 10, cacheReadTokens: 0, latencyMs: 1 };
      if (opts.modelFailsFirst && state.calls === 1) throw new Error("the model went away");
      return { text: JSON.stringify(opts.reply!(schema, state.calls)), inputTokens: 1000, outputTokens: 300, cacheReadTokens: 0, latencyMs: 1 };
    },
    logCall: async (row) => { state.logs.push(row); return `llm_${state.logs.length}`; },
    reportIssue: (_e, where) => { state.reports.push(where); },
    getCachedResult: async (u, k) => { if (opts.cacheReadFails) throw new Error("unreadable"); return state.cache.get(`${u}:${k}`) ?? null; },
  };
  return { deps, state };
}

export const paidActions = () => Object.entries(registry.actions).filter(([, a]) => a.credits > 0).map(([key]) => key);
