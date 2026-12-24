import { createHash, randomUUID } from "node:crypto";
import { actionSpec, buildPrompt, estimateCostUsd, outputSchema, registry, type ActionSpec, type ModelKey } from "@onebigtalk/prompts";

// The one door every AI action goes through (blueprint 12.10, 12.4):
//   plan and flag checks -> gates -> allowance or fair use -> credit reservation -> prompt (preamble +
//   versioned body) -> model with a structured output -> schema validation -> linter -> llm_calls log
//   -> settle (or release) credits -> structured result.
// The database and the model are injected so every rule below is unit-tested without either.

export type ErrorCode =
  | "NOT_AUTHENTICATED" | "PLAN_REQUIRED" | "FEATURE_OFF" | "BRIEF_TOO_SHORT" | "OUTLINE_NOT_FINAL"
  | "RESEARCH_STEP_INCOMPLETE" | "AI_PROHIBITED_BY_ORGANIZER" | "IDEA_NOT_LOCKED" | "SCRIPT_NOT_LOCKED"
  | "DOSSIER_TOO_SHORT" | "ALLOWANCE_EXHAUSTED" | "FAIR_USE_REACHED" | "TRIAL_LIMIT" | "COST_CAP_REACHED"
  | "MODEL_FAILED" | "BAD_OUTPUT" | "AI_DISABLED" | "INPUT_TOO_LARGE" | "RATE_LIMITED" | "IN_PROGRESS";

export class AiActionError extends Error {
  constructor(public code: ErrorCode, message: string, public detail?: Record<string, unknown>) { super(message); }
}

export interface Member {
  id: string;
  role: "member" | "coach" | "curator" | "admin";
  plan: "spark" | "founding" | "regular";
  hasMemberAccess: boolean;      // paid, trialing or extended (has_member_access)
  aiEnabled: boolean;            // Me -> AI global switch
}

export interface GateContext {
  talkId?: string;
  briefCharCount?: number;         // brief_minimum
  outlineStatus?: "draft" | "final"; // outline_final
  researchComplete?: boolean;      // research_step_complete
  eventAiPolicy?: "allowed" | "restricted" | "prohibited" | "unknown"; // organizer_ai_policy
  ideaLocked?: boolean;            // idea_locked
  scriptLocked?: boolean;          // script_locked
  dossierCharCount?: number;       // dossier_min_300
  allowanceScopeId?: string;       // the piece of work an allowance is used once for (a script draft id)
  cacheResult?: boolean;           // keep the result for two days so a retry with the same key costs nothing
}

export interface ModelResult { text: string; inputTokens: number; outputTokens: number; cacheReadTokens?: number; latencyMs: number }

export interface AiDeps {
  flagEnabled(key: string): Promise<boolean>;
  consumeAllowance(userId: string, key: string): Promise<void>;                 // throws ALLOWANCE_EXHAUSTED: ...
  consumeFairUse(userId: string, key: string, cap: number): Promise<void>;      // throws FAIR_USE_REACHED: ...
  consumeAllowanceOnce(userId: string, key: string, scope: string): Promise<boolean>;  // true = used now, false = this work was already paid for
  refundAllowance(userId: string, key: string, scope?: string): Promise<void>;  // a failed generation gives the allowance back
  refundFairUse(userId: string, key: string): Promise<void>;
  reserveCredits(userId: string, action: string, credits: number, idempotencyKey: string, talkId?: string): Promise<{ id: number; status: string }>;
  settleCredits(id: number, llmCallId: string): Promise<void>;
  releaseCredits(id: number, note: string): Promise<void>;
  activePromptVersion?(actionKey: string): Promise<string | null>;
  callModel(modelId: string, system: string, user: string, schema: Record<string, unknown>, maxTokens: number): Promise<ModelResult>;
  logCall(row: { userId: string; talkId?: string; actionKey: string; model: string; promptVersion: string; inputTokens: number; outputTokens: number; cacheReadTokens: number; costUsd: number; latencyMs: number; creditsCharged: number; status: string; errorCode?: string; creditsLedgerId?: number }): Promise<string>;
  // Problems the member is not shown but the team must see: a ledger write that failed, a prompt version that did not run.
  reportIssue?(error: unknown, where: "ai_ledger" | "ai_prompt_fallback", facts: Record<string, string | number>): void;
  // Public actions only: true when this caller is still under the limit. The route supplies it; without it a public action is refused.
  publicRateLimit?(actionKey: string): Promise<boolean>;
  getCachedResult?(userId: string, idempotencyKey: string): Promise<AiResult | null>;
  putCachedResult?(userId: string, idempotencyKey: string, result: AiResult): Promise<void>;
  claimAction?(userId: string, idempotencyKey: string): Promise<boolean>;
  releaseAction?(userId: string, idempotencyKey: string): Promise<void>;
}

export interface AiResult<T = unknown> {
  output: T;
  flags: Array<{ rule: string; quote: string; why: string; fix: string }>;
  blocking: boolean;
  linterRan: boolean;            // false when the linter could not run; the UI says so instead of showing a clean result
  llmCallId: string;
  promptVersion: string;
  model: string;
  creditsCharged: number;
}

export const DEFAULT_MAX_INPUT_CHARS = 40_000;   // used when an action sets no maxInputChars in the registry

// Counts every character an action would send to the model: all variables, nested values included.
export function inputChars(v: unknown): number {
  if (typeof v === "string") return v.length;
  if (typeof v === "number" || typeof v === "boolean") return String(v).length;
  if (Array.isArray(v)) return v.reduce((n: number, x) => n + inputChars(x), 0);
  if (v && typeof v === "object") return Object.entries(v as Record<string, unknown>).reduce((n, [k, x]) => n + k.length + inputChars(x), 0);
  return 0;
}

export async function runAiAction<T = unknown>(
  actionKey: string, vars: Record<string, unknown>, member: Member | null, ctx: GateContext, idempotencyKey: string, deps: AiDeps,
): Promise<AiResult<T>> {
  const userId = member?.id ?? "public";
  if (member && deps.claimAction && !(await deps.claimAction(userId, idempotencyKey))) throw new AiActionError("IN_PROGRESS", "This request is already running. Wait a moment and check again.");
  try { return await runAiActionCore<T>(actionKey, vars, member, ctx, idempotencyKey, deps); }
  finally { if (member) await deps.releaseAction?.(userId, idempotencyKey); }
}

async function runAiActionCore<T = unknown>(
  actionKey: string, vars: Record<string, unknown>, member: Member | null, ctx: GateContext, idempotencyKey: string, deps: AiDeps,
): Promise<AiResult<T>> {
  const spec = actionSpec(actionKey);

  // 1. Who may call this
  if (spec.plan !== "public") {
    if (!member) throw new AiActionError("NOT_AUTHENTICATED", "Log in to use this.");
    if (!member.aiEnabled) throw new AiActionError("AI_DISABLED", "AI features are switched off in your settings.");
    if (spec.plan === "curator" && !(member.role === "curator" || member.role === "admin")) throw new AiActionError("PLAN_REQUIRED", "Curators only.");
    if (spec.plan === "member" && !member.hasMemberAccess) throw new AiActionError("PLAN_REQUIRED", "This is a member feature.");
  }
  if (spec.flag && !(await deps.flagEnabled(spec.flag))) throw new AiActionError("FEATURE_OFF", "This feature is not available yet.");

  // 1b. Size limit on everything sent to the model, checked before any allowance, credit or model call
  const limit = spec.maxInputChars ?? DEFAULT_MAX_INPUT_CHARS;
  const size = inputChars(vars);
  if (size > limit) throw new AiActionError("INPUT_TOO_LARGE", `That is more text than this step can take (${size.toLocaleString("en-US")} characters; the limit is ${limit.toLocaleString("en-US")}). Shorten it and try again.`, { size, limit });

  // 1c. Public actions have no member to meter, so they are rate limited by caller. No limiter means no call.
  if (spec.plan === "public" && !(deps.publicRateLimit && (await deps.publicRateLimit(actionKey))))
    throw new AiActionError("RATE_LIMITED", "Too many tries from this connection. Try again in an hour.");

  // 2. Gates (12.4): the two-step writing rules and the pipeline rules, enforced before any model call
  for (const gate of spec.gates) {
    switch (gate) {
      case "brief_minimum":
        if ((ctx.briefCharCount ?? 0) < 500) throw new AiActionError("BRIEF_TOO_SHORT", "Your Idea Brief needs at least 500 characters before an outline can be built.", { charCount: ctx.briefCharCount ?? 0 });
        break;
      case "outline_final":
        if (ctx.outlineStatus !== "final") throw new AiActionError("OUTLINE_NOT_FINAL", "Finalize your outline before writing the script.");
        break;
      case "research_step_complete":
        if (!ctx.researchComplete) throw new AiActionError("RESEARCH_STEP_INCOMPLETE", "Answer the three research questions about this event first.");
        break;
      case "organizer_ai_policy":
        if (ctx.eventAiPolicy === "prohibited" && (await deps.flagEnabled("organizer_ai_policy_gate")))
          throw new AiActionError("AI_PROHIBITED_BY_ORGANIZER", "This organizer has published an AI-content restriction. The answers must be written by you; the linter and the readiness review still work.");
        break;
      case "idea_locked":
        if (!ctx.ideaLocked) throw new AiActionError("IDEA_NOT_LOCKED", "Lock one idea first.");
        break;
      case "script_locked":
        if (!ctx.scriptLocked) throw new AiActionError("SCRIPT_NOT_LOCKED", "Lock your script first; the beat map is built from the locked version.");
        break;
      case "dossier_min_300":
        if ((ctx.dossierCharCount ?? 0) < 300) throw new AiActionError("DOSSIER_TOO_SHORT", "Give the Idea Lab at least 300 characters to work with.", { charCount: ctx.dossierCharCount ?? 0 });
        break;
      default:
        throw new Error(`UNKNOWN_GATE: ${gate}`);
    }
  }

  // Build before metering so prompt errors leave credits and allowances untouched.
  const [activeVersion, activeLinterVersion] = await Promise.all([
    resolveActiveVersion(deps, actionKey),
    spec.lint ? resolveActiveVersion(deps, "linter") : null,
  ]);
  const { system, user, version, fallback } = buildPrompt(actionKey, vars, activeVersion);
  const schema = outputSchema(actionKey);
  const linterPrompt = spec.lint ? buildPrompt("linter", { text: "", context: "" }, activeLinterVersion) : null;
  const linterVersion = linterPrompt?.version ?? null;
  for (const [action, failed] of [[actionKey, fallback], ["linter", linterPrompt?.fallback]] as const)
    if (failed) deps.reportIssue?.(failed.error, "ai_prompt_fallback", { action, active: failed.from });
  const cacheKey = createHash("sha256").update(JSON.stringify([version, linterVersion, idempotencyKey])).digest("hex");

  // 3. Idempotency: a retry with the same prompt versions returns the finished result.
  const userId = member?.id ?? "public";
  if (deps.getCachedResult && (ctx.cacheResult || !member)) {
    const cached = await deps.getCachedResult(userId, cacheKey);
    if (cached && !cached.blocking) return cached as AiResult<T>;
    // Keep retries of pre-deployment results working for the same bundled prompts.
    if (version === `${actionKey}.${spec.version}` && (!linterVersion || linterVersion === `linter.${actionSpec("linter").version}`)) {
      const legacy = await deps.getCachedResult(userId, idempotencyKey);
      if (legacy?.promptVersion === version && !legacy.blocking) return legacy as AiResult<T>;
    }
  }

  // 4. Allowance, fair use, cost cap. An action marked allowanceOncePer (a script section) uses the allowance
  //    and the credits once for the whole piece of work, however many calls it takes. Whatever is used here
  //    is given back if the generation fails, so the member-facing count only moves for work they received.
  let credits = spec.credits;
  let allowanceUsed = false, fairUseUsed = false;
  const scope = spec.allowanceOncePer ? `${spec.allowanceOncePer}:${ctx.allowanceScopeId ?? ""}` : undefined;
  const giveBack = async () => {
    if (!member) return;
    try { if (allowanceUsed && spec.allowance) await deps.refundAllowance(member.id, spec.allowance, scope); } catch { /* the failure itself is what the member needs to see */ }
    try { if (fairUseUsed && spec.fairUse) await deps.refundFairUse(member.id, spec.fairUse.key); } catch { /* same */ }
  };
  if (member) {
    if (spec.allowance && spec.allowanceOncePer) {
      if (!ctx.allowanceScopeId) throw new Error(`SCOPE_REQUIRED: ${actionKey} needs the id of the work its allowance is used once for`);
      allowanceUsed = await translateDbError(() => deps.consumeAllowanceOnce(member.id, spec.allowance!, scope!));
      if (!allowanceUsed) credits = 0;   // this draft is already paid for
    } else if (spec.allowance) {
      await translateDbError(() => deps.consumeAllowance(member.id, spec.allowance!)); allowanceUsed = true;
    }
    if (spec.fairUse) { try { await translateDbError(() => deps.consumeFairUse(member.id, spec.fairUse!.key, spec.fairUse!.cap)); fairUseUsed = true; } catch (e) { await giveBack(); throw e; } }
  }

  // A fresh attempt needs a new ledger key even when its result cache key is unchanged.
  let reservation: Awaited<ReturnType<AiDeps["reserveCredits"]>> | null = null;
  if (member && credits > 0) {
    try {
      reservation = await translateDbError(() => deps.reserveCredits(member.id, actionKey, credits, `${idempotencyKey}:attempt:${randomUUID()}`, ctx.talkId));
    } catch (error) {
      await giveBack();
      throw error;
    }
  }
  const model = registry.models[spec.model as ModelKey];
  let res: ModelResult;
  try {
    res = await deps.callModel(model.id, system, user, schema, spec.maxTokens);
  } catch (e) {
    if (reservation) await finishReservation(deps, actionKey, () => deps.releaseCredits(reservation.id, "model failed"));
    await giveBack();
    await deps.logCall({ userId, talkId: ctx.talkId, actionKey, model: model.id, promptVersion: version, inputTokens: 0, outputTokens: 0, cacheReadTokens: 0, costUsd: 0, latencyMs: 0, creditsCharged: 0, status: "error", errorCode: "MODEL_FAILED" });
    throw new AiActionError("MODEL_FAILED", "That didn't work. You weren't charged a credit. Try again.");
  }

  // 6. Validate the structured output
  let output: T;
  try { output = validate<T>(JSON.parse(res.text), schema); }
  catch (e) {
    if (reservation) await finishReservation(deps, actionKey, () => deps.releaseCredits(reservation.id, "bad output"));
    await giveBack();
    await deps.logCall({ userId, talkId: ctx.talkId, actionKey, model: model.id, promptVersion: version, inputTokens: res.inputTokens, outputTokens: res.outputTokens, cacheReadTokens: res.cacheReadTokens ?? 0, costUsd: estimateCostUsd(spec.model, res.inputTokens, res.outputTokens, res.cacheReadTokens), latencyMs: res.latencyMs, creditsCharged: 0, status: "error", errorCode: "BAD_OUTPUT" });
    throw new AiActionError("BAD_OUTPUT", "That didn't work. You weren't charged a credit. Try again.");
  }

  // 7. Linter on generated text (13.2): flags are returned with the output, never hidden
  let flags: AiResult["flags"] = [];
  let blocking = false;
  let linterRan = !spec.lint;
  if (spec.lint) {
    const text = collectText(output).slice(0, actionSpec("linter").maxInputChars ?? DEFAULT_MAX_INPUT_CHARS);
    if (text.trim()) {
      const lintSpec = actionSpec("linter");
      try {
        const lp = buildPrompt("linter", { text, context: lintContext(actionKey) }, activeLinterVersion);
        const lr = await deps.callModel(registry.models[lintSpec.model].id, lp.system, lp.user, outputSchema("linter"), lintSpec.maxTokens);
        const parsed = JSON.parse(lr.text) as { flags: AiResult["flags"]; blocking: boolean };
        flags = parsed.flags ?? []; blocking = !!parsed.blocking; linterRan = true;
        await deps.logCall({ userId, talkId: ctx.talkId, actionKey: "linter", model: registry.models[lintSpec.model].id, promptVersion: lp.version, inputTokens: lr.inputTokens, outputTokens: lr.outputTokens, cacheReadTokens: lr.cacheReadTokens ?? 0, costUsd: estimateCostUsd(lintSpec.model, lr.inputTokens, lr.outputTokens, lr.cacheReadTokens), latencyMs: lr.latencyMs, creditsCharged: 0, status: "ok" });
      } catch { /* the linter failing never blocks the member's own work; linterRan stays false so the UI can say the check did not run */ }
    } else linterRan = true;
  }

  // 8. Log, settle, return
  const llmCallId = await deps.logCall({ userId, talkId: ctx.talkId, actionKey, model: model.id, promptVersion: version, inputTokens: res.inputTokens, outputTokens: res.outputTokens, cacheReadTokens: res.cacheReadTokens ?? 0, costUsd: estimateCostUsd(spec.model, res.inputTokens, res.outputTokens, res.cacheReadTokens), latencyMs: res.latencyMs, creditsCharged: reservation ? credits : 0, status: blocking ? "blocked_by_linter" : "ok", creditsLedgerId: reservation?.id });
  if (reservation) await finishReservation(deps, actionKey, () => deps.settleCredits(reservation.id, llmCallId));
  const result: AiResult<T> = { output, flags, blocking, linterRan, llmCallId, promptVersion: version, model: model.id, creditsCharged: reservation ? credits : 0 };
  if (!blocking && deps.putCachedResult && (ctx.cacheResult || !member)) await deps.putCachedResult(userId, cacheKey, result);
  return result;
}

async function resolveActiveVersion(deps: AiDeps, actionKey: string): Promise<string | null> {
  try { return await deps.activePromptVersion?.(actionKey) ?? null; }
  catch (error) { deps.reportIssue?.(error, "ai_prompt_fallback", { action: actionKey, active: "unknown" }); return null; }
}

// Settling and releasing are safe to repeat. If the ledger stays down, the member still gets the finished work (or
// the real error): the failure is reported and the reservation's lease lets the database settle or release it later.
async function finishReservation(deps: AiDeps, action: string, step: () => Promise<void>): Promise<void> {
  for (let attempt = 1; ; attempt++) {
    try { return await step(); }
    catch (error) {
      if (attempt === 3) { deps.reportIssue?.(error, "ai_ledger", { action }); return; }
      await new Promise((resolve) => setTimeout(resolve, 100 * attempt));
    }
  }
}

async function translateDbError<R>(fn: () => Promise<R>): Promise<R> {
  try { return await fn(); }
  catch (e: any) {
    const msg = String(e?.message ?? e);
    if (msg.startsWith("COST_CAP_REACHED")) throw new AiActionError("COST_CAP_REACHED", "You have reached this month's limit. It resets on the first of next month.");
    if (msg.startsWith("ALLOWANCE_EXHAUSTED")) throw new AiActionError("ALLOWANCE_EXHAUSTED", msg.replace(/^ALLOWANCE_EXHAUSTED:\s*/, "").replace(/^\w/, (c) => c.toUpperCase()));
    if (msg.startsWith("FAIR_USE_REACHED")) throw new AiActionError("FAIR_USE_REACHED", msg.replace(/^FAIR_USE_REACHED:\s*/, "").replace(/^\w/, (c) => c.toUpperCase()));
    throw e;
  }
}

function lintContext(actionKey: string): string {
  if (actionKey === "pitch_pack") return "pitch_video_script";
  if (["personalization", "prior_stages_framing", "experience_summary", "readiness_review"].includes(actionKey)) return "application";
  if (["script_section", "editing_pass", "outline"].includes(actionKey)) return "script";
  if (["launch_copy", "upload_pack", "bio_updater", "clip_plan"].includes(actionKey)) return "launch_copy";
  return "idea";
}

// Gathers every string in a structured output so the linter sees all generated prose at once.
export function collectText(v: unknown, acc: string[] = []): string {
  if (typeof v === "string") acc.push(v);
  else if (Array.isArray(v)) v.forEach((x) => collectText(x, acc));
  else if (v && typeof v === "object") Object.values(v as Record<string, unknown>).forEach((x) => collectText(x, acc));
  return acc.join("\n");
}

// A small JSON-schema validator for the closed object schemas the library uses (type, enum, min/max,
// required, additionalProperties false, arrays, nested objects). Throws on the first problem.
export function validate<T>(value: unknown, schema: any, path = "$"): T {
  const t = schema.type;
  if (t === "object") {
    if (!value || typeof value !== "object" || Array.isArray(value)) throw new Error(`${path}: expected object`);
    const obj = value as Record<string, unknown>;
    for (const k of schema.required ?? []) if (!(k in obj)) throw new Error(`${path}.${k}: missing`);
    if (schema.additionalProperties === false) for (const k of Object.keys(obj)) if (!(k in (schema.properties ?? {}))) throw new Error(`${path}.${k}: unexpected`);
    for (const [k, sub] of Object.entries(schema.properties ?? {})) if (k in obj) validate(obj[k], sub, `${path}.${k}`);
    return value as T;
  }
  if (t === "array") {
    if (!Array.isArray(value)) throw new Error(`${path}: expected array`);
    value.forEach((x, i) => validate(x, schema.items, `${path}[${i}]`));
    return value as T;
  }
  if (t === "string") {
    if (typeof value !== "string") throw new Error(`${path}: expected string`);
    if (schema.enum && !schema.enum.includes(value)) throw new Error(`${path}: ${value} not in enum`);
    return value as T;
  }
  if (t === "integer" || t === "number") {
    if (typeof value !== "number" || (t === "integer" && !Number.isInteger(value))) throw new Error(`${path}: expected ${t}`);
    if (schema.minimum !== undefined && value < schema.minimum) throw new Error(`${path}: below minimum`);
    if (schema.maximum !== undefined && value > schema.maximum) throw new Error(`${path}: above maximum`);
    return value as T;
  }
  if (t === "boolean") { if (typeof value !== "boolean") throw new Error(`${path}: expected boolean`); return value as T; }
  return value as T;
}

export type { ActionSpec };
