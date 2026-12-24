import type { SupabaseClient } from "@supabase/supabase-js";
import { sendMail } from "./send";
import { alreadySent, memberEmail } from "./recipient";
import { addonPurchasedEmail, foundingSeatUnavailableEmail, paymentFailedEmail, planEndedEmail, planPurchasedEmail, reviewSubmittedEmail, trialEndingEmail, welcomeEmail, type MailCopy } from "./templates";

// One door for the onboarding and payment emails. It never throws: a mail problem must not undo a payment
// or block a sign-in. Every attempt is written to email_log by sendMail, which is also how "once" is checked.

export type Notice =
  | { kind: "welcome"; trialEndsAt: string | null }
  | { kind: "trial_ending"; trialEndsAt: string; seatsRemaining: number }
  | { kind: "plan_purchased"; founding: boolean; period: string; periodEnd: string }
  | { kind: "payment_failed" }
  | { kind: "plan_ended"; wasFounding: boolean; keepsFoundingPrice: boolean }
  | { kind: "addon_purchased"; addon: "application_review" | "script_review" }
  // dueOn is counted from the day of submission, never from the purchase.
  | { kind: "review_submitted"; addon: "application_review" | "script_review"; dueOn: string }
  | { kind: "founding_seat_unavailable" };

// How often each one may reach the same member. Welcome and trial ending go once ever; a failing payment
// and an ended plan can arrive from Stripe several times in a row and are sent once in three days.
export const NOTICE_RULES: Record<Notice["kind"], { onceEver?: boolean; onceWithinDays?: number }> = {
  welcome: { onceEver: true },
  trial_ending: { onceEver: true },
  plan_purchased: { onceWithinDays: 1 },
  payment_failed: { onceWithinDays: 3 },
  plan_ended: { onceWithinDays: 3 },
  addon_purchased: {},
  review_submitted: {},
  // The webhook can be delivered again after the refund; the member is told once.
  founding_seat_unavailable: { onceWithinDays: 1 },
};

export function noticeCopy(n: Notice, siteUrl: string): MailCopy {
  switch (n.kind) {
    case "welcome": return welcomeEmail(siteUrl, n.trialEndsAt);
    case "trial_ending": return trialEndingEmail(siteUrl, n.trialEndsAt, n.seatsRemaining);
    case "plan_purchased": return planPurchasedEmail(siteUrl, { founding: n.founding, period: n.period, periodEnd: n.periodEnd });
    case "payment_failed": return paymentFailedEmail(siteUrl);
    case "plan_ended": return planEndedEmail(siteUrl, { wasFounding: n.wasFounding, keepsFoundingPrice: n.keepsFoundingPrice });
    case "addon_purchased": return addonPurchasedEmail(siteUrl, { kind: n.addon });
    case "review_submitted": return reviewSubmittedEmail(siteUrl, { kind: n.addon, dueOn: n.dueOn });
    case "founding_seat_unavailable": return foundingSeatUnavailableEmail(siteUrl);
  }
}

export function siteUrl() { return (process.env.NEXT_PUBLIC_SITE_URL ?? "https://onebigtalk.com").replace(/\/$/, ""); }

export async function notifyMember(db: SupabaseClient, userId: string, n: Notice): Promise<{ sent: boolean; reason?: string }> {
  try {
    const rule = NOTICE_RULES[n.kind];
    if (rule.onceEver && (await alreadySent(db, userId, n.kind))) return { sent: false, reason: "already sent" };
    if (rule.onceWithinDays && (await alreadySent(db, userId, n.kind, rule.onceWithinDays))) return { sent: false, reason: "sent recently" };
    const to = await memberEmail(db, userId);
    if (!to) return { sent: false, reason: "no address" };
    const copy = noticeCopy(n, siteUrl());
    const r = await sendMail(db, { to, subject: copy.subject, text: copy.text, kind: n.kind, userId });
    return r.ok ? { sent: true } : { sent: false, reason: r.error ?? "send failed" };
  } catch (e) {
    return { sent: false, reason: String((e as Error)?.message ?? e) };
  }
}
