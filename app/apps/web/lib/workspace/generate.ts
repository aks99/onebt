import { actionSpec } from "@onebigtalk/prompts";
import { inputSizeError } from "@/lib/ai/runAiAction";
import { currentUser, supabaseServer } from "@/lib/supabase/server";
import { supabaseAdmin } from "@/lib/supabase/admin";
import { activePreviewRole } from "@/lib/preview/server";
import { realAiDeps } from "@/lib/ai/deps";
import { PREVIEW_AI_MESSAGE, runActionForUser, type AiOutcome } from "@/lib/ai/server";
import type { ActionRequest } from "@/lib/ai/context";
import { pausedSentence } from "@/lib/access";
import { subjectHash, underLimit } from "@/lib/security/rateLimit";
import { TALK_TRY_AGAIN } from "@/lib/pipeline/talkLoad";
import { GENERATION_LIMITS, limitMessage, type WorkspaceAction } from "./limits";
import { workspaceRefusal } from "./switch";

// The one door for the workspace's drafting actions (plan 5.0). Every refusal below happens before the rate count is
// spent and before anything reaches the model, in this order: preview role, signed in, the workspace switch, the talk is
// the caller's, brand tool access (has_paid_member_access), input size, rate limit, then the shared runner.

const refuse = (code: string, message: string): { ok: false; code: string; message: string } => ({ ok: false, code, message });

export async function runMemberGeneration<T = unknown>(action: WorkspaceAction, req: ActionRequest): Promise<AiOutcome<T>> {
  if (await activePreviewRole()) return refuse("PREVIEW_READ_ONLY", PREVIEW_AI_MESSAGE);
  const user = await currentUser();
  if (!user) return refuse("NOT_AUTHENTICATED", "Log in to use this.");
  const limit = Object.hasOwn(GENERATION_LIMITS, action) ? GENERATION_LIMITS[action] : null;
  if (!limit) return refuse("BAD_ACTION", "That cannot be drafted here.");
  const talkId = req?.talkId;
  if (typeof talkId !== "string" || !talkId) return refuse("NOT_FOUND", "That talk is not here.");
  try {
    const sb = await supabaseServer();
    const off = await workspaceRefusal(sb);
    if (off) return off;
    // The caller's own client: a talk that is not theirs reads as missing.
    const { data: talk, error } = await sb.from("talks").select("id").eq("id", talkId).eq("user_id", user.id).maybeSingle();
    if (error) return TALK_TRY_AGAIN;
    if (!talk) return refuse("NOT_FOUND", "That talk is not here.");

    // Access before the count, so a caller without it cannot use up (or probe) the limiter. A paid plan or the access
    // extension (owner decisions 4A and 2A). Same code and words as the runner, whose own check would let a free plan
    // inside its trial through.
    const db = supabaseAdmin();
    const { data: access, error: accessError } = await db.rpc("has_paid_member_access", { p_user: user.id });
    if (accessError) return refuse("TRY_AGAIN", "We could not load your settings. Nothing was sent or charged. Try again.");
    if (!access) {
      const until = await realAiDeps().pausedUntil?.(user.id).catch(() => null);
      return until ? refuse("PLAN_PAUSED", pausedSentence(until)) : refuse("PLAN_REQUIRED", "This is a member feature.");
    }

    const oversize = inputSizeError(req.vars ?? {}, actionSpec(action));
    if (oversize) return { ...refuse(oversize.code, oversize.message), detail: oversize.detail };
    if (!(await underLimit(db, limit.bucket, subjectHash(user.id), limit.rule))) return refuse("RATE_LIMITED", limitMessage(limit.rule));
  } catch {
    return refuse("TRY_AGAIN", "We could not check that just now. Nothing was sent or charged. Try again.");
  }
  return runActionForUser<T>(action, req);
}
