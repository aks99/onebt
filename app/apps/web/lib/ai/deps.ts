import Anthropic from "@anthropic-ai/sdk";
import { supabaseAdmin } from "@/lib/supabase/admin";
import { isPaused } from "@/lib/billing/pause-rules";
import { reportError } from "@/lib/errors/report";
import type { AiDeps, AiResult, CallRow, ModelResult } from "./runAiAction";

// Real dependencies: Supabase (service role, after the caller has verified the member) and the Claude API
// with structured output through a single forced tool whose input schema is the action's output schema.

export function anthropic() {
  return new Anthropic({ apiKey: process.env.ANTHROPIC_API_KEY });
}

export function cachedSystemBlock(system: string) {
  return [{ type: "text" as const, text: system, cache_control: { type: "ephemeral" as const } }];
}

export async function callClaude(modelId: string, system: string, user: string, schema: Record<string, unknown>, maxTokens: number): Promise<ModelResult> {
  const t0 = Date.now();
  const client = anthropic();
  const msg = await client.messages.create({
    model: modelId,
    max_tokens: maxTokens,
    system: cachedSystemBlock(system),
    messages: [{ role: "user", content: user }],
    tools: [{ name: "return_result", description: "Return the result in the required structure.", input_schema: schema as any }],
    tool_choice: { type: "tool", name: "return_result" },
  });
  const tool = msg.content.find((c) => c.type === "tool_use") as { input: unknown } | undefined;
  if (!tool) throw new Error("no structured output");
  const usage: any = msg.usage;
  return {
    text: JSON.stringify(tool.input),
    inputTokens: usage.input_tokens ?? 0,
    outputTokens: usage.output_tokens ?? 0,
    cacheReadTokens: usage.cache_read_input_tokens ?? 0,
    latencyMs: Date.now() - t0,
  };
}

// A delivered call as finish_ai_call and resolve_ai_call take it (p_call).
function callJson(call: CallRow & { id: string }) {
  return { id: call.id, talk_id: call.talkId ?? null, action_key: call.actionKey, model: call.model, prompt_version: call.promptVersion,
    input_tokens: call.inputTokens, output_tokens: call.outputTokens, cache_read_tokens: call.cacheReadTokens, cost_usd: call.costUsd,
    latency_ms: call.latencyMs, credits_charged: call.creditsCharged };
}
// The credits a finish or resolve answer says were charged. An answer without the number is not an answer.
function chargedIn(data: unknown, step: string): number {
  const charged = (data as { charged?: unknown } | null)?.charged;
  if (typeof charged !== "number" || !Number.isFinite(charged)) throw new Error(`The database did not say what ${step} charged.`);
  return charged;
}

export function realAiDeps(): AiDeps {
  const db = supabaseAdmin();
  const publicCache = new Map<string, AiResult>();   // visitors only, per process; member results are kept in the database
  const logCall: AiDeps["logCall"] = async (row) => {
    const { data, error } = await db.from("llm_calls").insert({
      ...(row.id ? { id: row.id } : {}),
      user_id: row.userId === "public" ? null : row.userId, talk_id: row.talkId ?? null, action_key: row.actionKey, model: row.model, prompt_version: row.promptVersion,
      input_tokens: row.inputTokens, output_tokens: row.outputTokens, cache_read_tokens: row.cacheReadTokens, cost_usd: row.costUsd, latency_ms: row.latencyMs,
      credits_charged: row.creditsCharged, status: row.status, error_code: row.errorCode ?? null, credits_ledger_id: row.creditsLedgerId ?? null,
    }).select("id").single();
    // A call whose id is already there was written by the finish step whose answer was lost: nothing is missing.
    if (error && row.id && error.code === "23505") return row.id;
    if (error) reportError(new Error(error.message), "ai_call_log", { action: row.actionKey });
    return data?.id ?? "";
  };
  return {
    // Only a paid plan that is paused counts (has_paid_plan stays true through a pause).
    async pausedUntil(userId) {
      const [{ data: paid }, { data: m }] = await Promise.all([db.rpc("has_paid_plan", { p_user: userId }), db.from("memberships").select("paused_until").eq("user_id", userId).maybeSingle()]);
      const until = (m as { paused_until?: string | null } | null)?.paused_until ?? null;
      return paid && isPaused(until) ? until : null;
    },
    async flagEnabled(key) { const { data } = await db.from("feature_flags").select("enabled").eq("key", key).maybeSingle(); return !!data?.enabled; },
    // One reservation for the request (migration 33): allowance, the piece of work it is used once for, fair use,
    // the monthly cap and the credits are taken in one transaction, and recorded on one ledger row.
    async reserveUsage(r) {
      const { data, error } = await db.rpc("reserve_ai_usage", {
        p_user: r.userId, p_action: r.action, p_credits: r.credits, p_idempotency_key: r.idempotencyKey, p_talk: r.talkId ?? null,
        p_allowance_key: r.allowanceKey ?? null, p_allowance_scope: r.allowanceScope ?? null,
        p_fair_use_key: r.fairUseKey ?? null, p_fair_use_cap: r.fairUseCap ?? null,
      });
      if (error) throw new Error(error.message);
      const row = (Array.isArray(data) ? data[0] : data) as { ledger_id?: number | string | null; credits?: number; allowance_taken?: boolean; fair_use_taken?: boolean } | null;
      if (!row || typeof row !== "object") throw new Error("The database did not return a usage reservation.");
      return { ledgerId: row.ledger_id == null ? null : Number(row.ledger_id), credits: Number(row.credits ?? 0), allowanceTaken: !!row.allowance_taken, fairUseTaken: !!row.fair_use_taken };
    },
    // Gives back the credits, the allowance and the fair use of one reservation, in the month they were taken.
    async releaseUsage(ledgerId, note) { const { error } = await db.rpc("release_ai_usage", { p_ledger_id: ledgerId, p_note: note }); if (error) throw new Error(error.message); },
    // The delivered call's log entry, the charge and the saved result are written in one transaction (migration 34),
    // so a retry always finds the result it was charged for and a charge never waits on a log entry alone.
    // The same step decides whether this call is the one to charge (migration 35): not when the request lost its
    // claim to a retry, and not when another call already saved a result under the key. Its answer says what was
    // charged, and carries the saved result when there is one.
    async finishUsage({ userId, ledgerId, call, cacheKey, result, claim }) {
      if (userId === "public") {
        // A visitor has no ledger and no saved results in the database: the call is logged, the result kept here.
        await logCall(call);
        if (cacheKey && result) publicCache.set(cacheKey, result);
        return;
      }
      const { data, error } = await db.rpc("finish_ai_call", {
        p_user: userId, p_ledger_id: ledgerId, p_cache_key: cacheKey, p_result: cacheKey ? result : null, p_call: callJson(call),
        p_claim_key: claim?.key ?? null, p_claim_token: claim?.token ?? null,
      });
      if (error) throw new Error(error.message);
      return { creditsCharged: chargedIn(data, "the finish step"), result: ((data as { result?: AiResult | null }).result) ?? null };
    },
    // What the ledger holds for a call whose finish step never answered (migration 35).
    async resolveUsage({ userId, ledgerId, call }) {
      const { data, error } = await db.rpc("resolve_ai_call", { p_user: userId, p_ledger_id: ledgerId, p_call: callJson(call) });
      if (error) throw new Error(error.message);
      return { creditsCharged: chargedIn(data, "the call") };
    },
    reportIssue: reportError,
    async activePromptVersion(actionKey) {
      const { data, error } = await db.from("prompt_versions").select("version")
        .eq("action_key", actionKey).eq("active", true).eq("eval_pass_rate", 100).maybeSingle();
      if (error) throw new Error(error.message);
      return data?.version ?? null;
    },
    callModel: callClaude,
    logCall,
    // Saved results (migration 18): a retry with the same key gets the finished result back for two days. A read
    // that fails is an error, not "nothing saved": the caller stops before anything is reserved or sent.
    async getCachedResult(userId, key) {
      if (userId === "public") return publicCache.get(key) ?? null;
      const { data, error } = await db.rpc("ai_result_get", { p_user: userId, p_key: key });
      if (error) throw new Error(error.message);
      return (data as AiResult | null) ?? null;
    },
    // The claim names its holder (migration 35): the token goes to the claim, the finish step and the release.
    async claimAction(userId, key, token) {
      const { data, error } = await db.rpc("ai_action_claim", { p_user: userId, p_key: key, p_token: token });
      if (error) throw new Error(error.message);
      return data === true;
    },
    async releaseAction(userId, key, token) { await db.rpc("ai_action_release", { p_user: userId, p_key: key, p_token: token }); },
  };
}
