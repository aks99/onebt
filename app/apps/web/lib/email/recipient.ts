import type { SupabaseClient } from "@supabase/supabase-js";

// A member's email address, read through the auth admin API (service role). The auth schema is not
// reachable through the data API on hosted Supabase, so a table query there returns nothing.
export async function memberEmail(db: SupabaseClient, userId: string): Promise<string | null> {
  try {
    const { data, error } = await db.auth.admin.getUserById(userId);
    if (error) return null;
    return data?.user?.email ?? null;
  } catch { return null; }
}

// True when this member already received this template (optionally within the last N days).
export async function alreadySent(db: SupabaseClient, userId: string, template: string, withinDays?: number): Promise<boolean> {
  let q = db.from("email_log").select("id", { count: "exact", head: true }).eq("user_id", userId).eq("template", template).in("status", ["sent", "skipped"]);
  if (withinDays) q = q.gte("created_at", new Date(Date.now() - withinDays * 86400000).toISOString());
  const { count } = await q;
  return (count ?? 0) > 0;
}
