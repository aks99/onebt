import Anthropic from "@anthropic-ai/sdk";
import { supabaseAdmin } from "@/lib/supabase/admin";
import { reportError } from "@/lib/errors/report";
import type { AiDeps, AiResult, ModelResult } from "./runAiAction";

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

export function realAiDeps(): AiDeps {
  const db = supabaseAdmin();
  const publicCache = new Map<string, AiResult>();   // visitors only, per process; member results are kept in the database
  return {
    async flagEnabled(key) { const { data } = await db.from("feature_flags").select("enabled").eq("key", key).maybeSingle(); return !!data?.enabled; },
    async consumeAllowance(userId, key) { const { error } = await db.rpc("consume_allowance", { p_user: userId, p_key: key }); if (error) throw new Error(error.message); },
    async consumeFairUse(userId, key, cap) { const { error } = await db.rpc("consume_fair_use", { p_user: userId, p_key: key, p_cap: cap }); if (error) throw new Error(error.message); },
    async consumeAllowanceOnce(userId, key, scope) {
      const { data, error } = await db.rpc("consume_allowance_once", { p_user: userId, p_key: key, p_scope: scope });
      if (error) throw new Error(error.message);
      return data === true;
    },
    async refundAllowance(userId, key, scope) { await db.rpc("refund_allowance", { p_user: userId, p_key: key, p_scope: scope ?? null }); },
    async refundFairUse(userId, key) { await db.rpc("refund_fair_use", { p_user: userId, p_key: key }); },
    async reserveCredits(userId, action, credits, idempotencyKey, talkId) {
      const { data, error } = await db.rpc("reserve_credits", { p_user: userId, p_action: action, p_credits: credits, p_idempotency_key: idempotencyKey, p_talk: talkId ?? null });
      if (error) throw new Error(error.message);
      const reservation = Array.isArray(data) ? data[0] : data;
      if (!reservation?.id) throw new Error("The database did not return a credit reservation.");
      return reservation as { id: number; status: string };
    },
    async settleCredits(id, llmCallId) { const { error } = await db.rpc("settle_credits", { p_ledger_id: id, p_llm_call: llmCallId || null }); if (error) throw new Error(error.message); },
    async releaseCredits(id, note) { const { error } = await db.rpc("release_credits", { p_ledger_id: id, p_note: note }); if (error) throw new Error(error.message); },
    reportIssue: reportError,
    async activePromptVersion(actionKey) {
      const { data, error } = await db.from("prompt_versions").select("version")
        .eq("action_key", actionKey).eq("active", true).eq("eval_pass_rate", 100).maybeSingle();
      if (error) throw new Error(error.message);
      return data?.version ?? null;
    },
    callModel: callClaude,
    async logCall(row) {
      const { data, error } = await db.from("llm_calls").insert({
        user_id: row.userId === "public" ? null : row.userId, talk_id: row.talkId ?? null, action_key: row.actionKey, model: row.model, prompt_version: row.promptVersion,
        input_tokens: row.inputTokens, output_tokens: row.outputTokens, cache_read_tokens: row.cacheReadTokens, cost_usd: row.costUsd, latency_ms: row.latencyMs,
        credits_charged: row.creditsCharged, status: row.status, error_code: row.errorCode ?? null, credits_ledger_id: row.creditsLedgerId ?? null,
      }).select("id").single();
      if (error) reportError(new Error(error.message), "ai_call_log", { action: row.actionKey });
      return data?.id ?? "";
    },
    // Saved results (migration 18): a retry with the same key gets the finished result back for two days.
    async getCachedResult(userId, key) {
      if (userId === "public") return publicCache.get(key) ?? null;
      const { data } = await db.rpc("ai_result_get", { p_user: userId, p_key: key });
      return (data as AiResult | null) ?? null;
    },
    async putCachedResult(userId, key, result) {
      if (userId === "public") { publicCache.set(key, result); return; }
      await db.rpc("ai_result_put", { p_user: userId, p_key: key, p_result: result });
    },
    async claimAction(userId, key) {
      const { data, error } = await db.rpc("ai_action_claim", { p_user: userId, p_key: key });
      if (error) throw new Error(error.message);
      return data === true;
    },
    async releaseAction(userId, key) { await db.rpc("ai_action_release", { p_user: userId, p_key: key }); },
  };
}
