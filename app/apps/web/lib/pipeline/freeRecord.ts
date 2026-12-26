import type { supabaseServer } from "@/lib/supabase/server";

// True for a member on the free plan (trial over) who has not used the plan's one application record. The card asks
// that member to confirm before "Start application" uses it (trial_limit_check, kind "application"). A read that fails
// is "no": the server refuses a second record anyway and says so.
export async function freeRecordLeft(sb: Awaited<ReturnType<typeof supabaseServer>>, userId: string): Promise<boolean> {
  const [free, used] = await Promise.all([sb.rpc("is_spark_free", { p_user: userId }), sb.from("applications").select("id", { count: "exact", head: true }).eq("user_id", userId)]);
  return free.data === true && !free.error && !used.error && used.count === 0;
}
