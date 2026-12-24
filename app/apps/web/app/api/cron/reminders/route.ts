import { NextResponse } from "next/server";
import { cronAuthorized } from "@/lib/security/cron";
import { supabaseAdmin } from "@/lib/supabase/admin";
import { deadlineReminderText, sendMail } from "@/lib/email/send";
import { memberEmail } from "@/lib/email/recipient";
import { notifyMember } from "@/lib/email/notify";

// Daily deadline reminders at 14, 7, 3 and 1 days (F1.2.4, 5.6). Once per interval per member per event,
// never when the member switched them off. The database decides who is due; this route sends and logs.
// The same daily run sends the one trial-ending notice.
export const runtime = "nodejs";
export const maxDuration = 120;

export async function GET(req: Request) {
  if (!cronAuthorized(req)) return NextResponse.json({ error: "NOT_AUTHORIZED" }, { status: 401 });
  const db = supabaseAdmin();
  const { data: followUpsPromoted, error: followUpError } = await db.rpc("mark_follow_ups_due");
  if (followUpError) return NextResponse.json({ error: followUpError.message }, { status: 500 });
  const site = process.env.NEXT_PUBLIC_SITE_URL ?? "https://onebigtalk.com";
  const { data: due, error } = await db.rpc("deadline_reminders_due");
  if (error) return NextResponse.json({ error: error.message }, { status: 500 });
  let sent = 0, failed = 0, noAddress = 0;
  for (const d of (due ?? []) as { user_id: string; event_id: string; event_name: string; deadline: string; days_before: number }[]) {
    const email = await memberEmail(db, d.user_id);   // auth admin API; the auth schema is not reachable through the data API
    if (!email) { noAddress++; continue; }
    const copy = deadlineReminderText(d.event_name, d.deadline, d.days_before, site);
    const r = await sendMail(db, { to: email, subject: copy.subject, text: copy.text, kind: `deadline_${d.days_before}d`, userId: d.user_id });
    if (r.ok) { sent++; await db.from("reminder_log").insert({ user_id: d.user_id, event_id: d.event_id, days_before: d.days_before, deadline: d.deadline }); } else failed++;
  }

  // Trial ending (once per member): everyone on the free plan whose trial ends within the next 24 hours.
  const now = new Date(); const soon = new Date(now.getTime() + 24 * 3600 * 1000);
  const { data: ending } = await db.from("memberships").select("user_id, trial_ends_at").eq("plan", "spark").gt("trial_ends_at", now.toISOString()).lte("trial_ends_at", soon.toISOString()).limit(500);
  const { data: counts } = await db.from("public_counts").select("founding_seats_remaining").maybeSingle();
  let trialNotices = 0;
  for (const m of (ending ?? []) as { user_id: string; trial_ends_at: string }[]) {
    const r = await notifyMember(db, m.user_id, { kind: "trial_ending", trialEndsAt: m.trial_ends_at, seatsRemaining: Number(counts?.founding_seats_remaining ?? 0) });
    if (r.sent) trialNotices++;
  }
  return NextResponse.json({ followUpsPromoted, due: (due ?? []).length, sent, failed, noAddress, trialNotices });
}
