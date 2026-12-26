import type { SupabaseClient } from "@supabase/supabase-js";
import { DISCLAIMER, PRODUCT_NAME } from "@/lib/product";

// Transactional email through Resend's HTTP API (12.1). Plain text first, a minimal HTML twin. Every send
// is logged in email_log. Without RESEND_API_KEY the message is logged as "skipped" so nothing is lost
// in development and tests. House style: plain, warm, no exclamation marks.

// idempotencyKey: one key for one message. The mail service sends a key once, so a request that is repeated (two
// runs of the same job, a retry after a lost answer) does not become a second email.
export interface Mail { to: string; subject: string; text: string; kind: string; userId?: string | null; idempotencyKey?: string }

export async function sendMail(db: SupabaseClient, m: Mail, fetchFn: typeof fetch = fetch): Promise<{ ok: boolean; id?: string; skipped?: boolean; error?: string }> {
  const key = process.env.RESEND_API_KEY;
  const from = process.env.EMAIL_FROM ?? `${PRODUCT_NAME} <hello@onebigtalk.com>`;
  const footer = `\n\n${PRODUCT_NAME}\n${DISCLAIMER}`;
  const text = m.text + footer;
  const html = `<div style="font-family:Inter,system-ui,sans-serif;font-size:16px;line-height:1.5;color:#1b1b1f;max-width:560px">${text.split("\n\n").map((p) => `<p>${escapeHtml(p).replace(/\n/g, "<br>")}</p>`).join("")}</div>`;
  if (!key) {
    await db.from("email_log").insert({ user_id: m.userId ?? null, to_email: m.to, template: m.kind, subject: m.subject, status: "skipped" });
    return { ok: true, skipped: true };
  }
  const res = await fetchFn("https://api.resend.com/emails", { method: "POST", headers: { authorization: `Bearer ${key}`, "content-type": "application/json", ...(m.idempotencyKey ? { "idempotency-key": m.idempotencyKey.slice(0, 256) } : {}) }, body: JSON.stringify({ from, to: [m.to], subject: m.subject, text, html }) });
  const j = (await res.json().catch(() => ({}))) as { id?: string; message?: string };
  await db.from("email_log").insert({ user_id: m.userId ?? null, to_email: m.to, template: m.kind, subject: m.subject, status: res.ok ? "sent" : `failed: ${(j.message ?? `HTTP ${res.status}`).slice(0, 120)}`, provider_message_id: j.id ?? null, sent_at: res.ok ? new Date().toISOString() : null });
  return res.ok ? { ok: true, id: j.id } : { ok: false, error: j.message ?? `HTTP ${res.status}` };
}

function escapeHtml(s: string) { return s.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;"); }

// Deadline reminder copy (5.6, F1.2.4). One event per message. Facts only; no urgency theatre.
// Whole days from today (UTC) to the deadline. days_before is the milestone (14, 7, 3, 1); a reminder the database
// returns on a later day than its milestone must still say how many days are really left.
export function daysLeft(deadline: string, now: Date = new Date()): number {
  const today = Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), now.getUTCDate());
  return Math.max(0, Math.round((Date.parse(deadline + "T00:00:00Z") - today) / 86400000));
}

export function deadlineReminderText(eventName: string, deadline: string, days: number, siteUrl: string) {
  const when = days <= 0 ? "today" : days === 1 ? "tomorrow" : `in ${days} days`;
  const date = new Date(deadline + "T00:00:00Z").toLocaleDateString("en-US", { day: "numeric", month: "long", year: "numeric", timeZone: "UTC" });
  return {
    subject: `${eventName}: application deadline ${when}`,
    text: `The application deadline for ${eventName} is ${when}, on ${date}.\n\nIf your application is ready, submit it on the organizer's form, then open the application and tick "I submitted the organizer form". If it is not ready, the Readiness Review will show you what is missing.\n\nOpen your applications: ${siteUrl}/find/applications\n\nWe show the deadline as the organizer published it. Check the organizer's page for the time of day and the timezone.`,
  };
}

const longDate = (iso: string) => new Date(iso + "T00:00:00Z").toLocaleDateString("en-US", { day: "numeric", month: "long", year: "numeric", timeZone: "UTC" });

// Re-apply reminder (F1.3.9): the member ticked "Remind me to re-apply next cycle" when logging a decline. One message
// per application and date. We do not know the organizer's new dates, and the copy says so.
export function reapplyReminderText(eventName: string, siteUrl: string) {
  return {
    subject: `${eventName}: time to look at applying again`,
    text: `When you logged the decision from ${eventName}, you asked for a reminder before their next cycle. This is it.\n\nOrganizers usually open applications about a year apart, so now is a good time to check their page for new dates. If applications are open, track the new event and start a fresh application. Your earlier answers and research notes are still in your pipeline to work from.\n\nOpen your applications: ${siteUrl}/find/applications\n\nWe do not know the new dates until the organizer publishes them. Check their page for the deadline.`,
  };
}

// The call of an event the member asked to be told about has opened (P2-H1, "Tell me when it opens"). One message for one
// opening. The deadline is given only when the organizer published one.
export function eventOpenText(eventName: string, eventId: string, deadline: string | null, siteUrl: string) {
  return {
    subject: `${eventName}: applications are open`,
    text: `You asked us to tell you when applications open for ${eventName}. They are open now.\n\n${deadline ? `The deadline we have is ${longDate(deadline)}.` : "We do not have a deadline for it yet, so it is best to look at the organizer's page soon."}\n\nSee the event and start your application: ${siteUrl}/find/events/${eventId}\n\nWe show what the organizer published. Check their page for the exact rules and dates before you apply. You will not get another email about this opening.`,
  };
}

// Script deadline reminder (Script Studio): sent once, from one week before the date the organizer asked for the
// script. `today` is only passed by tests.
export function scriptDeadlineReminderText(talkTitle: string | null, deadline: string, siteUrl: string, today: string = new Date().toISOString().slice(0, 10)) {
  const days = Math.round((new Date(deadline + "T00:00:00Z").getTime() - new Date(today + "T00:00:00Z").getTime()) / 86400000);
  const when = days <= 0 ? "today" : days === 1 ? "tomorrow" : `in ${days} days`;
  const talk = talkTitle?.trim() ? `"${talkTitle.trim()}"` : "your talk";
  return {
    subject: `Your script is due to the organizer ${when}`,
    text: `The organizer asked for the script of ${talk} by ${longDate(deadline)}. That is ${when}.\n\nIf the script is locked, export it from Script Studio and send it to them yourself. If it is not locked yet, Script Studio shows what is left to do.\n\nOpen Script Studio: ${siteUrl}/write/script\n\nThis is the date you entered. Check the organizer's message for the time of day and the timezone.`,
  };
}
