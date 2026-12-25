import { PLAN_PAUSED, pausedSentence, readPlanState } from "@/lib/access";
import type { SupabaseClient } from "@supabase/supabase-js";

export function phase2MasterFlag(action: string): "phase2_amplify" | "phase2b" | null {
  if (["clip_plan", "quote_carousel", "article_pitches"].includes(action)) return "phase2_amplify";
  if (["story_extract", "title_workshop", "interview_feedback", "stage_ladder"].includes(action)) return "phase2b";
  return null;
}

export async function phase2Gate(db: SupabaseClient, userId: string, flag: "phase2_amplify" | "phase2b") {
  const [{ data: enabled, error: flagError }, { data: access, error: accessError }] = await Promise.all([
    db.from("feature_flags").select("enabled").eq("key", flag).maybeSingle(),
    db.rpc("has_member_access", { p_user: userId }),
  ]);
  if (flagError || accessError) return { ok: false as const, status: 503, error: "GATE_CHECK_FAILED" };
  if (!enabled?.enabled) return { ok: false as const, status: 404, error: "FEATURE_OFF" };
  if (!access) {
    // A paused plan gets its own code and the sentence with the date, so the screen offers to resume (P1-M1).
    const state = await readPlanState(db, userId).catch(() => null);
    if (state?.paused) return { ok: false as const, status: 403, error: PLAN_PAUSED, message: `${pausedSentence(state.pausedUntil)} Resume it on the My account page to save and draft here.` };
    return { ok: false as const, status: 403, error: "MEMBERSHIP_REQUIRED" };
  }
  return { ok: true as const };
}
