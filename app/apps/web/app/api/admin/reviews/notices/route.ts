import { NextResponse } from "next/server";
import { currentUser } from "@/lib/supabase/server";
import { supabaseAdmin } from "@/lib/supabase/admin";
import { currentRole } from "@/lib/roles";
import { reportError } from "@/lib/errors/report";
import { noticeState, type NoticeState } from "@/lib/reviews-ui";

// Where the "your review is ready" email stands for each returned review of the last 60 days. The log of sent
// reminders is readable by the service role only, so this is its own route and not part of the (preview-readable) list.
export async function GET() {
  if (!await currentUser()) return NextResponse.json({ error: "NOT_AUTHENTICATED" }, { status: 401 });
  if ((await currentRole())?.role !== "admin") return NextResponse.json({ error: "FORBIDDEN" }, { status: 403 });
  const db = supabaseAdmin();
  const since = new Date(Date.now() - 60 * 86400000).toISOString();
  const { data: reviews, error } = await db.from("reviews").select("id, returned_at, opened_at").eq("status", "returned").gt("returned_at", since);
  if (error) { reportError(error, "review_notices"); return NextResponse.json({ error: "LOAD_FAILED" }, { status: 500 }); }
  const rows = (reviews ?? []) as { id: string; returned_at: string | null; opened_at: string | null }[];
  if (!rows.length) return NextResponse.json({ notices: {} });
  const { data: log, error: logError } = await db.from("member_reminder_log").select("subject_id").eq("kind", "review_ready").in("subject_id", rows.map((r) => r.id));
  if (logError) { reportError(logError, "review_notices"); return NextResponse.json({ error: "LOAD_FAILED" }, { status: 500 }); }
  const sent = new Set((log ?? []).map((l: { subject_id: string }) => String(l.subject_id)));
  const notices: Record<string, NoticeState> = {};
  for (const r of rows) notices[r.id] = noticeState(r, sent.has(r.id));
  return NextResponse.json({ notices });
}
