import { createHash, randomUUID } from "node:crypto";
import { actionSpec, buildPrompt, estimateCostUsd, outputSchema, registry, type ActionSpec, type ModelKey } from "@onebigtalk/prompts";
import { checkOutput } from "./outputChecks";
import { AI_FAILED } from "@/lib/ui/copy";

// The one door every AI action goes through (blueprint 12.10, 12.4):
//   plan and flag checks -> gates -> prompt (preamble + versioned body) -> saved result for a retry
//   -> one reservation (allowance, fair use and credits together) -> model with a structured output
//   -> schema and completeness checks -> linter -> finish (the delivered call's log entry, the charge and the saved
//   result, in one database transaction) or release (everything the reservation took) -> structured result.
// A generation the linter blocks is never returned: it is released, not charged, and reported as COMPLIANCE_BLOCKED.
// One result is charged once. A member's request holds a claim on its action; the claim can be taken over after ten
// minutes, so two requests for the same result can be running. The finish step, in the database, charges only the
// request that still holds the claim, and only while no other call has saved a result under the same key; the
// other request's reservation is given back and it hands out what was saved. `creditsCharged` is what the
// database says was charged, also when the finish step's own answer was lost.
// The database and the model are injected so every rule below is unit-tested without either.

import { pausedSentence } from "@/lib/access";

export type ErrorCode =
  | "NOT_AUTHENTICATED" | "PLAN_REQUIRED" | "FEATURE_OFF" | "BRIEF_TOO_SHORT" | "OUTLINE_NOT_FINAL"
  | "RESEARCH_STEP_INCOMPLETE" | "AI_PROHIBITED_BY_ORGANIZER" | "IDEA_NOT_LOCKED" | "SCRIPT_NOT_LOCKED"
  | "DOSSIER_TOO_SHORT" | "ALLOWANCE_EXHAUSTED" | "FAIR_USE_REACHED" | "TRIAL_LIMIT" | "COST_CAP_REACHED"
  | "MODEL_FAILED" | "BAD_OUTPUT" | "AI_DISABLED" | "INPUT_TOO_LARGE" | "RATE_LIMITED" | "IN_PROGRESS"
  | "COMPLIANCE_BLOCKED" | "TRY_AGAIN" | "SPARK_PACK_LIMIT" | "SPARK_BIO_LIMIT" | "PLAN_PAUSED";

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

export interface UsageRequest {
  userId: string; action: string; credits: number; idempotencyKey: string; talkId?: string;
  allowanceKey?: string;       // the monthly allowance this action uses
  allowanceScope?: string;     // the piece of work the allowance is used once for (a script draft)
  fairUseKey?: string; fairUseCap?: number;
}
// ledgerId is null when the request used nothing (a later section of a script draft that is already paid for).
export interface UsageReservation { ledgerId: number | null; credits: number; allowanceTaken: boolean; fairUseTaken: boolean }
// The claim a request holds on its action: the action's key and the token this request made for it.
export interface ActionClaim { key: string; token: string }
// What the finish step did. creditsCharged is what the member was charged for this call: 0 when another request
// was the one to charge (this one lost its claim, or a result was already saved under the key). `result` is the
// result that request saved, when there is one: it is what a retry would get, so it is what this request returns.
export interface UsageOutcome { creditsCharged: number; result?: AiResult | null }
export interface FinishedCall { userId: string; ledgerId: number | null; call: CallRow & { id: string }; cacheKey: string | null; result: AiResult | null; claim?: ActionClaim | null }

export interface AiDeps {
  flagEnabled(key: string): Promise<boolean>;
  // When the member's paid plan is paused until (null when it is not paused). Asked only when member access is refused,
  // so a pause is told apart from "no plan" (P1-M1). A dependency without it treats every refusal as "no plan".
  pausedUntil?(userId: string): Promise<string | null>;
  // One reservation for the whole request (reserve_ai_usage): allowance, fair use and credits are taken together or
  // not at all. Throws ALLOWANCE_EXHAUSTED: ..., FAIR_USE_REACHED: ..., COST_CAP_REACHED or SPARK_PACK_LIMIT.
  reserveUsage(request: UsageRequest): Promise<UsageReservation>;
  // Gives back everything the reservation took, in the month it was taken (release_ai_usage). Safe to repeat.
  releaseUsage(ledgerId: number, note: string): Promise<void>;
  // Writes the delivered call's log entry, charges the reservation and saves the result for a retry, all in one
  // database transaction (finish_ai_call). The charge and the saved result may each be absent; the log entry never
  // is. `call.id` is made here, so repeating the step after a lost answer writes nothing twice.
  // Answers with what was charged. No answer (a dependency that keeps no ledger) means: charged as reserved.
  finishUsage(done: FinishedCall): Promise<UsageOutcome | void>;
  // Asked when finishUsage failed every time: the step may have been written and only its answer lost. Says what
  // the ledger holds for this call (resolve_ai_call). If the step was not written it is closed here, for good: the
  // reservation is given back and the call is logged as delivered and not charged. Throws when it cannot say.
  resolveUsage?(done: Pick<FinishedCall, "userId" | "ledgerId" | "call">): Promise<{ creditsCharged: number }>;
  activePromptVersion?(actionKey: string): Promise<string | null>;
  callModel(modelId: string, system: string, user: string, schema: Record<string, unknown>, maxTokens: number): Promise<ModelResult>;
  logCall(row: CallRow): Promise<string>;
  // Problems the member is not shown but the team must see: a ledger write that failed, a prompt version that did not run.
  reportIssue?(error: unknown, where: "ai_ledger" | "ai_prompt_fallback", facts: Record<string, string | number>): void;
  // Public actions only: true when this caller is still under the limit. The route supplies it; without it a public action is refused.
  publicRateLimit?(actionKey: string): Promise<boolean>;
  // Throws when the saved results cannot be read: the request then stops before anything is reserved or sent.
  getCachedResult?(userId: string, idempotencyKey: string): Promise<AiResult | null>;
  // One request at a time per member and action. `token` names this request as the holder: a claim that was taken
  // over (after ten minutes) answers to the new holder's token only, in the finish step and in the release.
  claimAction?(userId: string, idempotencyKey: string, token: string): Promise<boolean>;
  releaseAction?(userId: string, idempotencyKey: string, token: string): Promise<void>;
}

// One row of llm_calls. `id` is given only when the caller has already made it (see finishUsage).
export interface CallRow { id?: string; userId: string; talkId?: string; actionKey: string; model: string; promptVersion: string; inputTokens: number; outputTokens: number; cacheReadTokens: number; costUsd: number; latencyMs: number; creditsCharged: number; status: string; errorCode?: string; creditsLedgerId?: number }

export interface AiResult<T = unknown> {
  output: T;
  flags: Array<{ rule: string; quote: string; why: string; fix: string }>;
  blocking: boolean;             // always false on a returned result: a blocked generation is an error, never a result
  linterRan: boolean;            // false when the linter could not run; the UI says so instead of showing a clean result
  llmCallId: string;
  promptVersion: string;
  model: string;
  creditsCharged: number;
}

export const SPARK_PACK_LIMIT_MESSAGE = "The free plan includes one Pitch Pack. Your pack stays here; members regenerate as they like.";

export const SPARK_BIO_LIMIT_MESSAGE = "The free plan includes one bio rewrite, and you have used it. Members can rewrite as often as they need.";

export const DEFAULT_MAX_INPUT_CHARS = 40_000;   // used when an action sets no maxInputChars in the registry

// Counts every character an action would send to the model: all variables, nested values included.
export function inputChars(v: unknown): number {
  if (typeof v === "string") return v.length;
  if (typeof v === "number" || typeof v === "boolean") return String(v).length;
  if (Array.isArray(v)) return v.reduce((n: number, x) => n + inputChars(x), 0);
  if (v && typeof v === "object") return Object.entries(v as Record<string, unknown>).reduce((n, [k, x]) => n + k.length + inputChars(x), 0);
  return 0;
}

export function inputSizeError(vars: Record<string, unknown>, spec: ActionSpec): AiActionError | null {
  const limit = spec.maxInputChars ?? DEFAULT_MAX_INPUT_CHARS;
  const size = inputChars(vars);
  return size <= limit ? null : new AiActionError("INPUT_TOO_LARGE", `That is more text than this step can take (${size.toLocaleString("en-US")} characters; the limit is ${limit.toLocaleString("en-US")}). Shorten it and try again.`, { size, limit });
}

export async function runAiAction<T = unknown>(
  actionKey: string, vars: Record<string, unknown>, member: Member | null, ctx: GateContext, idempotencyKey: string, deps: AiDeps,
): Promise<AiResult<T>> {
  const userId = member?.id ?? "public";
  // The token is this request's name as the holder of the claim. If the claim is taken over while this request is
  // still running, the finish step refuses to charge under this token and the release leaves the new holder's
  // claim in place (Codex recheck, High 6).
  const claim: ActionClaim | null = member && deps.claimAction ? { key: idempotencyKey, token: randomUUID() } : null;
  if (claim && !(await deps.claimAction!(userId, claim.key, claim.token))) throw new AiActionError("IN_PROGRESS", "This request is already running. Wait a moment and check again.");
  try { return await runAiActionCore<T>(actionKey, vars, member, ctx, idempotencyKey, deps, claim); }
  finally { if (claim) await deps.releaseAction?.(userId, claim.key, claim.token); }
}

async function runAiActionCore<T = unknown>(
  actionKey: string, vars: Record<string, unknown>, member: Member | null, ctx: GateContext, idempotencyKey: string, deps: AiDeps, claim: ActionClaim | null,
): Promise<AiResult<T>> {
  const spec = actionSpec(actionKey);

  // 1. Who may call this
  if (spec.plan !== "public") {
    if (!member) throw new AiActionError("NOT_AUTHENTICATED", "Log in to use this.");
    if (!member.aiEnabled) throw new AiActionError("AI_DISABLED", "Drafting by our system is switched off in your settings.");
    if (spec.plan === "curator" && !(member.role === "curator" || member.role === "admin")) throw new AiActionError("PLAN_REQUIRED", "Curators only.");
    if (!member.hasMemberAccess && (spec.plan === "member" || actionKey === "bio_updater" || actionKey === "pitch_pack")) {
      // A paused plan is still a plan: the screen shows the date and a way to resume, not the prices (P1-M1).
      const until = await deps.pausedUntil?.(member.id).catch(() => null);
      if (until) throw new AiActionError("PLAN_PAUSED", pausedSentence(until));
      if (spec.plan === "member") throw new AiActionError("PLAN_REQUIRED", "This is a member feature.");
    }
  }
  if (spec.flag && !(await deps.flagEnabled(spec.flag))) throw new AiActionError("FEATURE_OFF", "This feature is not available yet.");

  // 1b. Size limit on everything sent to the model, checked before any allowance, credit or model call
  const oversize = inputSizeError(vars, spec);
  if (oversize) throw oversize;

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
        // The organizer's published restriction always applies; it is not a feature to switch on.
        if (ctx.eventAiPolicy === "prohibited")
          throw new AiActionError("AI_PROHIBITED_BY_ORGANIZER", "This organizer asks applicants to write every answer themselves, so drafting is off for this event. The linter and the readiness review still work.");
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

  // 3. Idempotency: a retry with the same prompt versions returns the finished result. If the saved results cannot
  //    be read, stop here: running anyway could charge twice for work the member already has.
  const userId = member?.id ?? "public";
  const caching = !!deps.getCachedResult && (!!ctx.cacheResult || !member);
  if (caching) {
    try {
      const cached = await deps.getCachedResult!(userId, cacheKey);
      if (cached && !cached.blocking && stillUsable(actionKey, cached)) return cached as AiResult<T>;
      // Keep retries of pre-deployment results working for the same bundled prompts.
      if (version === `${actionKey}.${spec.version}` && (!linterVersion || linterVersion === `linter.${actionSpec("linter").version}`)) {
        const legacy = await deps.getCachedResult!(userId, idempotencyKey);
        if (legacy?.promptVersion === version && !legacy.blocking && stillUsable(actionKey, legacy)) return legacy as AiResult<T>;
      }
    } catch {
      throw new AiActionError("TRY_AGAIN", "We could not check for your earlier result. Nothing was sent or charged. Try again.");
    }
  }

  // 4. One reservation: allowance, fair use, the monthly cap and the credits are taken together in the database, or
  //    not at all. An action marked allowanceOncePer (a script section) uses the allowance and the credits once for
  //    the whole piece of work, however many calls it takes: later calls come back with nothing taken. Whatever is
  //    taken is given back by releaseUsage if the generation fails, so the member-facing count only moves for work
  //    they received.
  let ledgerId: number | null = null;
  let credits = 0;
  if (member) {
    if (spec.allowance && spec.allowanceOncePer && !ctx.allowanceScopeId) throw new Error(`SCOPE_REQUIRED: ${actionKey} needs the id of the work its allowance is used once for`);
    if (spec.credits > 0 || spec.allowance || spec.fairUse) {
      // A fresh attempt needs a new ledger key even when its result cache key is unchanged.
      const reservation = await translateDbError(() => deps.reserveUsage({
        userId: member.id, action: actionKey, credits: spec.credits, idempotencyKey: `${idempotencyKey}:attempt:${randomUUID()}`, talkId: ctx.talkId,
        allowanceKey: spec.allowance ?? undefined,
        allowanceScope: spec.allowance && spec.allowanceOncePer ? `${spec.allowanceOncePer}:${ctx.allowanceScopeId}` : undefined,
        fairUseKey: spec.fairUse?.key, fairUseCap: spec.fairUse?.cap,
      }));
      ledgerId = reservation.ledgerId;
      credits = ledgerId === null ? 0 : reservation.credits;
    }
  }
  const release = async (note: string) => { if (ledgerId !== null) { const id = ledgerId; await ledgerStep(deps, actionKey, () => deps.releaseUsage(id, note)); } };
  const usage = (r: ModelResult) => ({ inputTokens: r.inputTokens, outputTokens: r.outputTokens, cacheReadTokens: r.cacheReadTokens ?? 0, latencyMs: r.latencyMs });

  // 5. The model
  const model = registry.models[spec.model as ModelKey];
  const call = { userId, talkId: ctx.talkId, actionKey, model: model.id, promptVersion: version };
  let res: ModelResult;
  try {
    res = await deps.callModel(model.id, system, user, schema, spec.maxTokens);
  } catch (e) {
    await release("model failed");
    await deps.logCall({ ...call, inputTokens: 0, outputTokens: 0, cacheReadTokens: 0, costUsd: 0, latencyMs: 0, creditsCharged: 0, status: "error", errorCode: "MODEL_FAILED" });
    throw new AiActionError("MODEL_FAILED", AI_FAILED);
  }
  const costUsd = estimateCostUsd(spec.model, res.inputTokens, res.outputTokens, res.cacheReadTokens);

  // 6. Validate the structured output: the schema, then what the schema cannot say (a complete rubric)
  let output: T;
  try { output = validate<T>(JSON.parse(res.text), schema); checkOutput(actionKey, output); }
  catch (e) {
    await release("bad output");
    await deps.logCall({ ...call, ...usage(res), costUsd, creditsCharged: 0, status: "error", errorCode: "BAD_OUTPUT" });
    throw new AiActionError("BAD_OUTPUT", AI_FAILED);
  }

  // 7. Linter on generated text (13.2). Its reply is checked against its own schema: a reply that is not a verdict
  //    counts as the linter not having run, never as a clean result.
  let flags: AiResult["flags"] = [];
  let blocking = false;
  let linterRan = !spec.lint;
  if (spec.lint) {
    const lintSpec = actionSpec("linter");
    const text = collectText(output).slice(0, lintSpec.maxInputChars ?? DEFAULT_MAX_INPUT_CHARS);
    if (!text.trim()) linterRan = true;
    else {
      try {
        const lp = buildPrompt("linter", { text, context: lintContext(actionKey) }, activeLinterVersion);
        const lintModel = registry.models[lintSpec.model].id;
        const lr = await deps.callModel(lintModel, lp.system, lp.user, outputSchema("linter"), lintSpec.maxTokens);
        const lintCall = { userId, talkId: ctx.talkId, actionKey: "linter", model: lintModel, promptVersion: lp.version, ...usage(lr), costUsd: estimateCostUsd(lintSpec.model, lr.inputTokens, lr.outputTokens, lr.cacheReadTokens), creditsCharged: 0 };
        let verdict: { flags: AiResult["flags"]; blocking: boolean } | null = null;
        try { verdict = validate<{ flags: AiResult["flags"]; blocking: boolean }>(JSON.parse(lr.text), outputSchema("linter")); } catch { /* not a verdict */ }
        if (verdict) { flags = verdict.flags; blocking = verdict.blocking; linterRan = true; }
        await deps.logCall(verdict ? { ...lintCall, status: "ok" } : { ...lintCall, status: "error", errorCode: "BAD_OUTPUT" });
      } catch { /* the linter failing never blocks the member's own work; linterRan stays false so the UI can say the check did not run */ }
    }
  }

  // 8. A blocked generation is not delivered, not saved for a retry and not charged (everything reserved goes back).
  if (blocking) {
    await release("blocked by linter");
    await deps.logCall({ ...call, ...usage(res), costUsd, creditsCharged: 0, status: "blocked_by_linter", errorCode: "COMPLIANCE_BLOCKED", creditsLedgerId: ledgerId ?? undefined });
    const first = flags[0];
    throw new AiActionError("COMPLIANCE_BLOCKED", `This draft did not pass the content guidelines check${first ? ` (${first.rule}: ${first.fix})` : ""}. It was not saved and you were not charged. Try again.`, { flags });
  }

  // 9. The delivered call is logged, charged and saved for a retry in one transaction (Codex audit, finding 3). A
  //    log entry that says "delivered" and names the reservation is what lease recovery charges from, so it must
  //    never exist without the charge and the saved result beside it. Written first and on its own, it let a retry
  //    after a failed finish reserve and charge again while the first reservation was still collected later.
  //    The finish step also decides whether this call is the one to charge (Codex recheck, High 6). When another
  //    request delivered the same result first, or took this request's claim over, this call's reservation is given
  //    back in the same transaction. The member is then handed the result that was saved, as a retry would be, or
  //    this result at no charge when nothing was saved.
  const delivered = { ...call, ...usage(res), costUsd, creditsCharged: credits, status: "ok" };
  if (ledgerId === null && !caching) {
    const llmCallId = await deps.logCall(delivered);
    return { output, flags, blocking: false, linterRan, llmCallId, promptVersion: version, model: model.id, creditsCharged: credits };
  }
  const llmCallId = randomUUID();
  const result: AiResult<T> = { output, flags, blocking: false, linterRan, llmCallId, promptVersion: version, model: model.id, creditsCharged: credits };
  const done: FinishedCall = { userId, ledgerId, call: { ...delivered, id: llmCallId, creditsLedgerId: ledgerId ?? undefined }, cacheKey: caching ? cacheKey : null, result: caching ? result : null, ...(claim ? { claim } : {}) };
  const finished = await ledgerStep(deps, actionKey, () => deps.finishUsage(done));
  if (finished.ok) {
    const outcome = finished.value;
    if (!outcome) return result;
    if (outcome.result && !outcome.result.blocking && stillUsable(actionKey, outcome.result)) return outcome.result as AiResult<T>;
    return { ...result, creditsCharged: outcome.creditsCharged };
  }
  // The finish step failed every time it was tried. That does not say it was not written: the database may have
  // committed the charge and lost the answer (Codex recheck, Medium 3). So the database is asked what the ledger
  // holds for this call, and the member is told that. If the step was not written, the same question closes it:
  // the reservation is given back and the call is logged as delivered and not charged, so a retry is the only charge.
  if (deps.resolveUsage) {
    const resolved = await ledgerStep(deps, actionKey, () => deps.resolveUsage!({ userId, ledgerId, call: done.call }));
    if (resolved.ok) return { ...result, creditsCharged: resolved.value.creditsCharged };
  }
  // Nothing can be read or written. The call is logged, if that works, as not charged and without its reservation,
  // which lease recovery gives back. Both failures are reported.
  try { await deps.logCall({ ...delivered, id: llmCallId, creditsCharged: 0 }); } catch { /* the ledger failure is already reported */ }
  return { ...result, creditsCharged: 0 };
}

// A result saved before an output check existed (an empty script section) is not handed out again: it counts as no
// saved result, so the member gets a fresh one instead of the same empty answer every time.
function stillUsable(actionKey: string, saved: AiResult): boolean {
  try { checkOutput(actionKey, saved.output); return true; } catch { return false; }
}

async function resolveActiveVersion(deps: AiDeps, actionKey: string): Promise<string | null> {
  try { return await deps.activePromptVersion?.(actionKey) ?? null; }
  catch (error) { deps.reportIssue?.(error, "ai_prompt_fallback", { action: actionKey, active: "unknown" }); return null; }
}

// Finishing, resolving and releasing are safe to repeat. If the ledger stays down, the member still gets the finished
// work (or the real error): the failure is reported and the reservation's lease lets the database release it later.
// ok with the step's answer when the step was written.
async function ledgerStep<R>(deps: AiDeps, action: string, step: () => Promise<R>): Promise<{ ok: true; value: R } | { ok: false }> {
  for (let attempt = 1; ; attempt++) {
    try { return { ok: true, value: await step() }; }
    catch (error) {
      if (attempt === 3) { deps.reportIssue?.(error, "ai_ledger", { action }); return { ok: false }; }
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
    if (msg.startsWith("SPARK_PACK_LIMIT")) throw new AiActionError("SPARK_PACK_LIMIT", SPARK_PACK_LIMIT_MESSAGE);
    if (msg.startsWith("SPARK_BIO_LIMIT")) throw new AiActionError("SPARK_BIO_LIMIT", SPARK_BIO_LIMIT_MESSAGE);
    throw e;
  }
}

function lintContext(actionKey: string): string {
  if (actionKey === "pitch_pack") return "pitch_video_script";
  if (["personalization", "prior_stages_framing", "experience_summary", "readiness_review", "audience_avatar", "sentence_suggest", "polish_stronger", "stage_plan"].includes(actionKey)) return "application";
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
    if (schema.minLength !== undefined && value.length < schema.minLength) throw new Error(`${path}: shorter than ${schema.minLength}`);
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
