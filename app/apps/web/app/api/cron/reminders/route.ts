import { randomUUID } from "node:crypto";
import { NextResponse } from "next/server";
import { cronAuthorized } from "@/lib/security/cron";
import { supabaseAdmin } from "@/lib/supabase/admin";
import { daysLeft, deadlineReminderText, eventOpenText, reapplyReminderText, scriptDeadlineReminderText, sendMail } from "@/lib/email/send";
import { reportError } from "@/lib/errors/report";
import { memberEmail } from "@/lib/email/recipient";
import { notifyMember, notifyReviewReady } from "@/lib/email/notify";

// Daily deadline reminders at 14, 7, 3 and 1 days (F1.2.4, 5.6). Once per interval per member per event,
// never when the member switched them off. The database decides who is due; this route sends and logs.
// The same daily run sends the one trial-ending notice, and the two reminders a member asks for themselves
// (ASTRA-21): to re-apply after a decline, and one week before the date an organizer asked for the script. It also tells
// members who pressed "Tell me when it opens" that a call has opened (P2-H1), and sends the "your review is ready" emails
// that did not go out when the review was returned (P2-M6).
export const runtime = "nodejs";
export const maxDuration = 120;

type Db = ReturnType<typeof supabaseAdmin>;
interface Tally { due: number; sent: number; failed: number; noAddress: number; skipped: number }

// Sends one kind of member reminder. A row in member_reminder_log is one reminder sent for one date: it is written
// only after the send succeeded, so a failed send is tried again on the next run, and a date the member changes is
// due again. `error` is set when the database could not say who is due.
// Each reminder is claimed in the database before it is sent (Codex audit, finding 41). Two runs at the same moment
// both see it as due, but only the one that gets the claim sends; the other skips it. The claim is ended after the
// send: recorded as sent, or given back when the send failed. The message also carries one key per reminder and
// date, so the mail service itself refuses a second copy.
// A claim has an owner (migration 35). A claim older than 15 minutes can be taken over by a later run while this one
// is still sending; the token made here goes with the claim and with its end, so this run can only end its own
// claim and never the one of the run that took over.
async function sendMemberReminders<Row extends { user_id: string }>(db: Db, rpc: string, kind: "reapply" | "script_deadline" | "event_open", describe: (row: Row) => { subjectId: string; dueOn: string; copy: { subject: string; text: string } }): Promise<{ tally: Tally; error: string | null }> {
  const tally: Tally = { due: 0, sent: 0, failed: 0, noAddress: 0, skipped: 0 };
  const { data, error } = await db.rpc(rpc);
  if (error) return { tally, error: error.message };
  const rows = (data ?? []) as Row[];
  tally.due = rows.length;
  for (const row of rows) {
    const email = await memberEmail(db, row.user_id);
    if (!email) { tally.noAddress++; continue; }
    const { subjectId, dueOn, copy } = describe(row);
    const claim = { p_kind: kind, p_subject: subjectId, p_due: dueOn, p_user: row.user_id, p_token: randomUUID() };
    const { data: claimed, error: claimError } = await db.rpc("claim_member_reminder", claim);
    // No claim, no send: either another run is sending this one, or the database could not say. It is due again next run.
    if (claimError) { tally.failed++; reportError(new Error(claimError.message), "member_reminder_log", { kind }); continue; }
    if (claimed !== true) { tally.skipped++; continue; }
    let sent = false;
    try { sent = (await sendMail(db, { to: email, subject: copy.subject, text: copy.text, kind: `${kind}_reminder`, userId: row.user_id, idempotencyKey: `${kind}-reminder:${subjectId}:${dueOn}` })).ok; }
    catch { sent = false; }
    if (sent) tally.sent++; else tally.failed++;
    const { error: logError } = await db.rpc("finish_member_reminder", { ...claim, p_sent: sent });
    // Sent but not recorded would be sent again on a later run: the team must see it.
    if (logError) reportError(new Error(logError.message), "member_reminder_log", { kind });
  }
  return { tally, error: null };
}

// One step of the run. A step that fails or throws is reported and named at the end; the other steps still run.
async function runDeadlineReminders(db: Db, site: string): Promise<{ due: number; sent: number; failed: number; noAddress: number; error: string | null }> {
  const out = { due: 0, sent: 0, failed: 0, noAddress: 0, error: null as string | null };
  const { data: due, error } = await db.rpc("deadline_reminders_due");
  if (error) { reportError(new Error(error.message), "deadline_reminders_due"); out.error = `deadline_reminders_due: ${error.message}`; return out; }
  const rows = (due ?? []) as { user_id: string; event_id: string; event_name: string; deadline: string; days_before: number }[];
  out.due = rows.length;
  for (const d of rows) {
    const email = await memberEmail(db, d.user_id);   // auth admin API; the auth schema is not reachable through the data API
    if (!email) { out.noAddress++; continue; }
    const copy = deadlineReminderText(d.event_name, d.deadline, daysLeft(d.deadline), site);
    // The key and the log row stay on the milestone, so each milestone is sent once however late it runs.
    const r = await sendMail(db, { to: email, subject: copy.subject, text: copy.text, kind: `deadline_${d.days_before}d`, userId: d.user_id, idempotencyKey: `deadline-reminder:${d.user_id}:${d.event_id}:${d.days_before}:${d.deadline}` });
    if (!r.ok) { out.failed++; continue; }
    out.sent++;
    const { error: logError } = await db.from("reminder_log").insert({ user_id: d.user_id, event_id: d.event_id, days_before: d.days_before, deadline: d.deadline });
    // Sent but not recorded would be sent again on a later run: the team must see it.
    if (logError) reportError(new Error(logError.message), "reminder_log", { days: d.days_before });
  }
  return out;
}

export async function GET(req: Request) {
  if (!cronAuthorized(req)) return NextResponse.json({ error: "NOT_AUTHORIZED" }, { status: 401 });
  const db = supabaseAdmin();
  const site = process.env.NEXT_PUBLIC_SITE_URL ?? "https://onebigtalk.com";
  const errors: string[] = [];
  const guard = async <T,>(name: string, fallback: T, fn: () => Promise<T>): Promise<T> => {
    try { return await fn(); }
    catch (e) { reportError(e, name); errors.push(`${name}: ${e instanceof Error ? e.message : String(e)}`); return fallback; }
  };

  const noRun = { tally: { due: 0, sent: 0, failed: 0, noAddress: 0, skipped: 0 } as Tally, error: null as string | null };
  let followUpsPromoted: unknown = null;
  await guard("mark_follow_ups_due", null, async () => {
    const { data, error } = await db.rpc("mark_follow_ups_due");
    if (error) { reportError(new Error(error.message), "mark_follow_ups_due"); errors.push(`mark_follow_ups_due: ${error.message}`); } else followUpsPromoted = data;
  });
  const deadlines = await guard("deadline_reminders_due", { due: 0, sent: 0, failed: 0, noAddress: 0, error: null as string | null }, () => runDeadlineReminders(db, site));
  if (deadlines.error) errors.push(deadlines.error);
  const { due, sent, failed, noAddress } = deadlines;

  const reapply = await guard("reapply_reminders_due", noRun, () => sendMemberReminders<{ user_id: string; application_id: string; event_name: string | null; reapply_at: string }>(db, "reapply_reminders_due", "reapply",
    (d) => ({ subjectId: d.application_id, dueOn: d.reapply_at, copy: reapplyReminderText(d.event_name ?? "the event", site) })));
  const scriptDeadlines = await guard("script_deadline_reminders_due", noRun, () => sendMemberReminders<{ user_id: string; script_id: string; talk_title: string | null; deadline: string }>(db, "script_deadline_reminders_due", "script_deadline",
    (d) => ({ subjectId: d.script_id, dueOn: d.deadline, copy: scriptDeadlineReminderText(d.talk_title, d.deadline, site) })));
  // The subject is the watch, so each member hears about each opening once (event_open_alerts_due, migration 0038).
  // The database applies the same event-date rule as the Event Finder and the public preview: a call counts as open only
  // while the event date has not passed (A2-M25), so nobody is told about a call for an event that already happened.
  const eventOpen = await guard("event_open_alerts_due", noRun, () => sendMemberReminders<{ user_id: string; watch_id: string; event_id: string; event_name: string; deadline: string | null; opened_on: string }>(db, "event_open_alerts_due", "event_open",
    (d) => ({ subjectId: d.watch_id, dueOn: d.opened_on, copy: eventOpenText(d.event_name, d.event_id, d.deadline, site) })));
  let reviewNotices = 0;
  let reviewsError: { message: string } | null = null;
  await guard("review_ready_notices_due", null, async () => {
    const { data: reviewsDue, error } = await db.rpc("review_ready_notices_due");
    reviewsError = error;
    for (const r of (reviewsDue ?? []) as { user_id: string; review_id: string; kind: "application_review" | "script_review"; returned_on: string }[]) {
      if ((await notifyReviewReady(db, { userId: r.user_id, reviewId: r.review_id, addon: r.kind, returnedOn: r.returned_on })).sent) reviewNotices++;
    }
  });

  // Trial ending (once per member): everyone on the free plan whose trial ends within the next 24 hours.
  let trialNotices = 0;
  await guard("trial_ending", null, async () => {
  const now = new Date(); const soon = new Date(now.getTime() + 24 * 3600 * 1000);
  const { data: ending } = await db.from("memberships").select("user_id, trial_ends_at").eq("plan", "spark").gt("trial_ends_at", now.toISOString()).lte("trial_ends_at", soon.toISOString()).limit(500);
  const { data: counts } = await db.from("public_counts").select("founding_seats_remaining").maybeSingle();
  for (const m of (ending ?? []) as { user_id: string; trial_ends_at: string }[]) {
    const r = await notifyMember(db, m.user_id, { kind: "trial_ending", trialEndsAt: m.trial_ends_at, seatsRemaining: Number(counts?.founding_seats_remaining ?? 0) });
    if (r.sent) trialNotices++;
  }
  });
  const summary = { followUpsPromoted, due, sent, failed, noAddress, trialNotices, reapply: reapply.tally, scriptDeadlines: scriptDeadlines.tally, eventOpen: eventOpen.tally, reviewNotices };
  // A reminder query that failed is a failed run, reported after the rest of the run has been done.
  const reminderError = [...errors, reapply.error, scriptDeadlines.error, eventOpen.error, (reviewsError as { message: string } | null)?.message].filter(Boolean)[0] ?? null;
  if (reminderError) return NextResponse.json({ error: reminderError, ...summary }, { status: 500 });
  return NextResponse.json(summary);
}
