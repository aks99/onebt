"use server";
import { revalidatePath } from "next/cache";
import type { ActionResult } from "@/app/(app)/find/idea-lab/actions";
import { attemptToken } from "@/lib/ai/server";
import { memberForAction } from "@/lib/workspace/access";
import { runMemberGeneration } from "@/lib/workspace/generate";
import { dimensionRules, mergeScorecard, type MergedScorecard, type ModelDimension } from "@/lib/workspace/scorecard";
import { scorecardEvidence } from "@/lib/workspace/scorecardEvidence";
import { DIMENSIONS } from "@/lib/workspace/types";

// Runs the Readiness Scorecard (plan 5.4). Unchanged material gives the saved score back at no charge. When our system
// cannot read it, the basic check (the rules alone) is saved instead and the note says so.

type Data = { id: string; unchanged: boolean; method: "system" | "rules"; note: string | null };
const TRY_AGAIN = "We could not read your saved work just now. Nothing was charged. Try again in a moment.";
// The database makes room by removing the oldest of 100 (0041), so this is only for a database that still refuses.
const ROW_LIMIT = "You have 100 saved scores for this talk, which is the most we keep. Contact us if you need more room.";
// Refused as they are: these are about who is asking, not about the scoring.
const AS_IS = new Set(["PREVIEW_READ_ONLY", "FEATURE_OFF", "PLAN_REQUIRED", "PLAN_PAUSED", "NOT_AUTHENTICATED", "NOT_FOUND"]);

function whyNot(code: string): string {
  if (["RATE_LIMITED", "FAIR_USE_REACHED", "COST_CAP_REACHED", "ALLOWANCE_EXHAUSTED", "SPARK_PACK_LIMIT", "SPARK_BIO_LIMIT"].includes(code)) return "you have reached your limit for now";
  if (code === "IN_PROGRESS") return "another run was still going";
  if (["AI_DISABLED", "FEATURE_OFF", "AI_PROHIBITED_BY_ORGANIZER"].includes(code)) return "it is switched off for you";
  return "something went wrong on our side";
}
const basicNote = (code: string) => `Our system could not read your material this time, because ${whyNot(code)}. This is the basic check: it counts what you have saved and nothing else.`;

function modelDimensions(output: unknown): ModelDimension[] {
  const list = (output as { dimensions?: unknown } | null)?.dimensions;
  if (!Array.isArray(list)) return [];
  const out: ModelDimension[] = [];
  for (const d of list) {
    const x = d as Record<string, unknown> | null;
    if (!x || typeof x !== "object" || typeof x.key !== "string" || !(DIMENSIONS as readonly string[]).includes(x.key) || typeof x.level !== "number" || !Number.isFinite(x.level)) continue;
    out.push({ key: x.key as ModelDimension["key"], level: x.level, reason: typeof x.reason === "string" ? x.reason : "", fix: typeof x.fix === "string" ? x.fix : "" });
  }
  return out;
}

const bump = () => { for (const p of ["/journey/scorecard", "/journey/plan", "/today", "/journey"]) revalidatePath(p); };

export async function runScorecard(talkId: string): Promise<ActionResult<Data>> {
  const m = await memberForAction(talkId);
  if (!m.ok) return m;
  const { sb, userId, talk } = m;
  const ev = await scorecardEvidence(sb, userId, talk);
  if (!ev) return { ok: false, code: "TRY_AGAIN", message: TRY_AGAIN };

  const { data: latest, error: readError } = await sb.from("readiness_scorecards").select("id, method, evidence_hash")
    .eq("talk_id", talk.id).order("created_at", { ascending: false }).limit(1).maybeSingle();
  if (readError) return { ok: false, code: "TRY_AGAIN", message: TRY_AGAIN };
  if (latest && latest.evidence_hash === ev.hash && latest.method === "system") return { ok: true, data: { id: latest.id as string, unchanged: true, method: "system", note: null } };

  const insert = async (merged: MergedScorecard, llmCallId: string | null) => {
    const { data, error } = await sb.from("readiness_scorecards").insert({
      talk_id: talk.id, user_id: userId, method: merged.method, overall: merged.overall, lowest_dimension: merged.lowest_dimension,
      dimensions: merged.dimensions, top_fixes: merged.top_fixes, evidence_hash: ev.hash, llm_call_id: llmCallId,
    }).select("id").maybeSingle();
    return { id: (data?.id as string | undefined) ?? null, error: error ?? (data ? null : { message: "no row" }) };
  };
  const failedSave = (error: { message?: string }, charged: boolean): ActionResult<Data> => ({
    ok: false, code: String(error.message ?? "").includes("ROW_LIMIT_REACHED") ? "ROW_LIMIT_REACHED" : "SAVE_FAILED",
    message: String(error.message ?? "").includes("ROW_LIMIT_REACHED") ? ROW_LIMIT : `Your score could not be saved. ${charged ? "Press the button again: you will not be charged twice." : "Nothing was charged. Try again."}`,
  });

  const run = await runMemberGeneration<{ dimensions?: unknown }>("readiness_scorecard", {
    talkId: talk.id, attempt: attemptToken([ev.hash]), idempotencyKey: `readiness:${talk.id}`, vars: { evidence_json: ev.evidenceJson },
  });
  const rules = dimensionRules(ev.rules);
  if (run.ok) {
    const dims = modelDimensions(run.result.output);
    if (dims.length > 0) {
      const saved = await insert(mergeScorecard(rules, dims), run.result.llmCallId ?? null);
      if (saved.error) return failedSave(saved.error, true);
      bump();
      return { ok: true, data: { id: saved.id!, unchanged: false, method: "system", note: null } };
    }
  } else if (AS_IS.has(run.code)) return { ok: false, code: run.code, message: run.message };

  const note = basicNote(run.ok ? "BAD_OUTPUT" : run.code);
  if (latest && latest.method === "rules" && latest.evidence_hash === ev.hash) return { ok: true, data: { id: latest.id as string, unchanged: false, method: "rules", note } };
  const saved = await insert(mergeScorecard(rules, null), null);
  if (saved.error) return failedSave(saved.error, false);
  bump();
  return { ok: true, data: { id: saved.id!, unchanged: false, method: "rules", note } };
}
