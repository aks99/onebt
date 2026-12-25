import { PRICING, PRODUCT_NAME, THE_PROMISE } from "@/lib/product";

// Onboarding and payment emails (build step 15; blueprint 5.6, 10.7, 10.10, 11.10). Plain text, one subject each,
// facts only. No urgency theatre, no exclamation marks, no promise of selection. Every message says what
// happened, what it means for the member's work, and the one place to act. sendMail adds the footer.

export interface MailCopy { subject: string; text: string }

function longDate(iso: string | Date) {
  return new Date(iso).toLocaleDateString("en-US", { day: "numeric", month: "long", year: "numeric", timeZone: "UTC" });
}
const periodWords: Record<string, string> = { monthly: "a month", six_month: "for six months", twelve_month: "for twelve months" };
const foundingPrice: Record<string, number> = { monthly: PRICING.founding.monthly, six_month: PRICING.founding.sixMonth, twelve_month: PRICING.founding.twelveMonth };

// Sent once, after the first sign-in.
export function welcomeEmail(siteUrl: string, trialEndsAt: string | Date | null): MailCopy {
  const trial = trialEndsAt
    ? `For the next ${PRICING.trial.days} days the member tools are open for one idea and three events, with no card. That is until ${longDate(trialEndsAt)}. After that your account stays on the free plan and your work stays with it.`
    : `Your account is on the free plan. Your work stays with it.`;
  return {
    subject: `Welcome to ${PRODUCT_NAME}`,
    text: [
      `You are in. Here is the first thing to do.`,
      `Answer three questions about what you know, choose one idea from the ones that come back, and see three events that fit it. Start here: ${siteUrl}/onboarding`,
      trial,
      `Two things we will always be straight about. ${PRODUCT_NAME} is text only: nothing is ever recorded. And nobody can promise you a stage. Organizers choose ideas, and our job is to help you prepare one they will want to hear.`,
      `If something is unclear, reply to this email.`,
    ].join("\n\n"),
  };
}

// Sent once, about a day before the trial ends.
export function trialEndingEmail(siteUrl: string, trialEndsAt: string | Date, seatsRemaining: number): MailCopy {
  const price = seatsRemaining > 0
    ? `Founding Member is $${PRICING.founding.monthly} a month, $${PRICING.founding.sixMonth} for six months or $${PRICING.founding.twelveMonth} for twelve months, and the price stays for as long as the membership is active. ${seatsRemaining} of the ${PRICING.founding.seats} founding seats are open today.`
    : `Membership is $${PRICING.regular.monthly} a month.`;
  return {
    subject: `Your ${PRODUCT_NAME} trial ends on ${longDate(trialEndsAt)}`,
    text: [
      `Your trial ends on ${longDate(trialEndsAt)}.`,
      `Nothing is lost when it does. Your idea, its scorecard and your first application record stay on the free plan, and so do the memorization drills on the sample script.`,
      `What needs a membership: the Idea Brief to outline to script flow, tailored applications with deadlines and alerts, and the full memorization system for your own talk.`,
      price,
      `See the plans: ${siteUrl}/pricing`,
      `If now is not the time, there is nothing to do. The free plan has no end date.`,
    ].join("\n\n"),
  };
}

// Sent when a plan checkout is paid. Stripe sends the receipt; this says what the member now has.
export function planPurchasedEmail(siteUrl: string, p: { founding: boolean; period: string; periodEnd: string | Date }): MailCopy {
  const what = p.founding
    ? `You are a Founding Member: $${foundingPrice[p.period] ?? PRICING.founding.monthly} ${periodWords[p.period] ?? "a month"}. That price is yours for as long as the membership stays active.`
    : `Your membership is active: $${PRICING.regular.monthly} a month.`;
  return {
    subject: p.founding ? `You are a Founding Member of ${PRODUCT_NAME}` : `Your ${PRODUCT_NAME} membership is active`,
    text: [
      what,
      `Your current period runs to ${longDate(p.periodEnd)}. Stripe has sent your receipt separately.`,
      `Everything is open now. The best next step is the one on your Today screen: ${siteUrl}/today`,
      `You can change the period, update your card or cancel in two clicks under My account: ${siteUrl}/me/plan. If this was not the right decision, tell us within 30 days of this first purchase and we refund it.`,
      THE_PROMISE,
    ].join("\n\n"),
  };
}

// Sent when a renewal payment fails (at most once every three days while it is failing).
export function paymentFailedEmail(siteUrl: string): MailCopy {
  return {
    subject: `We could not take your ${PRODUCT_NAME} payment`,
    text: [
      `Your latest membership payment did not go through. This is usually an expired card or a bank check, and it is quick to fix.`,
      `We will try again over the next few days. To update your card now, open My account: ${siteUrl}/me/plan`,
      `Your work is safe whatever happens. If the payment cannot be taken, the account moves to the free plan and everything you have written stays in it.`,
    ].join("\n\n"),
  };
}

// Sent when a membership ends (cancelled or unpaid).
export function planEndedEmail(siteUrl: string, p: { wasFounding: boolean; keepsFoundingPrice: boolean }): MailCopy {
  const founding = p.wasFounding
    ? (p.keepsFoundingPrice
      ? `Your founding price is held for 30 days. Come back within that time and it is still yours.`
      : `The founding price needed an active membership, so it no longer applies to this account.`)
    : null;
  return {
    subject: `Your ${PRODUCT_NAME} membership has ended`,
    text: [
      `Your membership has ended and your account is now on the free plan.`,
      `Everything you wrote is still there: your idea, your brief, your outline, your script and your applications. You can read and export them at any time.`,
      founding,
      `If you want to pick it up again: ${siteUrl}/pricing`,
      `If you left because something did not work for you, reply and tell us.`,
    ].filter(Boolean).join("\n\n"),
  };
}

const reviewName = (kind: "application_review" | "script_review") => kind === "application_review" ? "application review" : "script review";

// Sent when one of the two paid reviews is bought. It names no date: the business days run from the day the
// member submits what is to be read, and that day is not known yet (ASTRA-29). reviewSubmittedEmail has the date.
export function addonPurchasedEmail(siteUrl: string, p: { kind: "application_review" | "script_review" }): MailCopy {
  const name = reviewName(p.kind);
  return {
    subject: `Your ${name} is booked`,
    text: [
      `Thank you. Your ${name} is booked. The written review will reach you within ${PRICING.addons.slaBusinessDays} business days of submitting the ${p.kind === "application_review" ? "application" : "script"} you want read.`,
      p.kind === "application_review"
        ? `A person on our team reads your application against the same rubric the app uses and writes back with what is strong, what is unclear and what to change. It is a review of the idea and the writing. It is not a view on whether an organizer will choose you; nobody can know that.`
        : `A person on our team reads your locked script against the script rubric and writes back with what is strong, what is unclear and what to cut or change. Every word stays yours.`,
      `To send us what to review, open Reviews: ${siteUrl}/reviews. We will email you the date once you have submitted it.`,
    ].join("\n\n"),
  };
}

// Sent when the member submits the material for a paid review. This is where the clock starts, so this is the
// email that carries the date.
export function reviewSubmittedEmail(siteUrl: string, p: { kind: "application_review" | "script_review"; dueOn: string | Date }): MailCopy {
  const name = reviewName(p.kind);
  return {
    subject: `We have what you sent for your ${name}`,
    text: [
      `We have what you sent for your ${name}, and a person on our team is reading it.`,
      `The written review will reach you by ${longDate(p.dueOn)}. That is ${PRICING.addons.slaBusinessDays} business days from the day you submitted it.`,
      `You will find it under Reviews: ${siteUrl}/reviews`,
    ].join("\n\n"),
  };
}

// Sent once when a paid review comes back (P2-M6).
export function reviewReadyEmail(siteUrl: string, p: { kind: "application_review" | "script_review" }): MailCopy {
  const name = reviewName(p.kind);
  return {
    subject: `Your ${name} is ready to read`,
    text: [
      `Your ${name} is finished. The written notes are waiting for you in your account.`,
      `Read it under Reviews: ${siteUrl}/reviews`,
      `It says what is strong, what is unclear and what to change next. Every change is yours to make or leave.`,
      `If something in the review is not clear, reply to this email.`,
    ].join("\n\n"),
  };
}

// Sent when a founding payment arrived after the last founding seat had been sold to someone else. The payment
// is already refunded and the subscription canceled when this goes out (ASTRA-4, decision D2).
export function foundingSeatUnavailableEmail(siteUrl: string): MailCopy {
  return {
    subject: `Your founding seat payment has been refunded`,
    text: [
      `Your payment for a Founding Member seat reached us after the last of the ${PRICING.founding.seats} founding seats had been sold. We have canceled that membership and refunded the payment in full. It can take a few days to show on your statement.`,
      `This happens when a checkout stays open longer than its seat is held, and another member buys the seat in that time. We are sorry it happened to you.`,
      `Your account and everything you have written are as they were. Membership at the regular price of $${PRICING.regular.monthly} a month is open if you want it: ${siteUrl}/pricing`,
      `If the refund has not reached you within ten days, reply to this email and we will trace it.`,
    ].join("\n\n"),
  };
}
