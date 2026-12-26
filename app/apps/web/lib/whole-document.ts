import type { supabaseServer } from "@/lib/supabase/server";

type Db = Awaited<ReturnType<typeof supabaseServer>>;

// Compare the exact database timestamp, including microseconds. A page that loaded no row may only insert.
// Some older Amplify clients still send no stamp. Callers that require the guard must reject that case.
export async function saveWhole(db: Db, table: string, userId: string, talkId: string, seen: unknown, fields: Record<string, unknown>, columns = "updated_at") {
  if (seen !== undefined && seen !== null && typeof seen !== "string") return { error: { message: "INVALID_SEEN" } };
  const row = { user_id: userId, talk_id: talkId, ...fields };
  const relation = db.from(table);
  const write = seen === undefined ? relation.upsert(row)
    : seen === null ? relation.insert(row)
    : relation.update(fields).eq("talk_id", talkId).eq("user_id", userId).eq("updated_at", seen);
  const { data, error } = await write.select(columns).maybeSingle();
  if (seen === null && error?.code === "23505") return { conflict: true };
  if (seen !== undefined && !error && !data) return { conflict: true };
  // The selection is caller-supplied and always includes updated_at.
  const saved = data as ({ updated_at: string } & Record<string, unknown>) | null;
  return { data: saved, stamp: saved?.updated_at, error };
}
