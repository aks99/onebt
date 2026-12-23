import type { SupabaseClient } from "@supabase/supabase-js";

export async function phase2Gate(db: SupabaseClient, userId: string, flag: "phase2_amplify" | "phase2b") {
  const [{ data: enabled, error: flagError }, { data: access, error: accessError }] = await Promise.all([
    db.from("feature_flags").select("enabled").eq("key", flag).maybeSingle(),
    db.rpc("has_member_access", { p_user: userId }),
  ]);
  if (flagError || accessError) return { ok: false as const, status: 503, error: "GATE_CHECK_FAILED" };
  if (!enabled?.enabled) return { ok: false as const, status: 404, error: "FEATURE_OFF" };
  if (!access) return { ok: false as const, status: 403, error: "MEMBERSHIP_REQUIRED" };
  return { ok: true as const };
}
