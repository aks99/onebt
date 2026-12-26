import { reportError } from "@/lib/errors/report";
import { supabaseAdmin } from "@/lib/supabase/admin";
import { mirrorOf, readStripeSubscription, stripe } from "./deps";
import { preferredSubscription } from "./subscription-selection";
import type { SubscriptionMirror } from "./webhook";
import { PAUSE_MONTHS, addMonths, isPaused, pauseCoversRenewal, pauseDate, type PauseMonths } from "./pause-rules";

// Pausing a plan (Fable audit M5): "Pause for up to three months once a year" on the pricing page.
//
// Stripe holds the pause: pause_collection with behavior "void" and the day it ends. No payment is taken while it lasts
// and Stripe takes it off by itself on that day. The database mirrors it (memberships.paused_until, which
// has_member_access reads) from what Stripe reports, here and in the webhook, through the same function, so the two
// cannot disagree about it.
//
// Voiding is right for a monthly plan only: the months not paid are the months locked. On a six- or twelve-month plan a
// voided renewal was a whole free period (P1-H1), so there a pause that would cover the renewal day is refused, here and
// in the database. A renewal voided in some other way (a pause set in the Stripe dashboard) does not extend the plan:
// see note_unpaid_renewal in migration 0038.
//
// The rule is decided in the database (claim_subscription_pause, migration 0038), under the member's plan lock and
// before Stripe is called. The year is counted from the start of a pause Stripe confirmed, so a request that failed
// uses nothing up.
// Pure functions over injected dependencies, so every rule is unit-tested without Stripe or a database.

export type PauseCode = "NO_SUBSCRIPTION" | "NOT_ACTIVE" | "PAST_DUE" | "ENDING" | "ALREADY_PAUSED" | "PAUSE_LIMIT" | "PAUSE_IN_PROGRESS" | "RENEWAL_IN_PAUSE" | "INVALID_LENGTH" | "PAUSE_FAILED" | "RESUME_FAILED";
export class PauseError extends Error {
  constructor(public code: PauseCode, message: string) { super(message); }
}

export interface PauseDeps {
  // The member's stored subscription that holds the plan; null for a plan without one (given by an admin).
  storedSubscription(userId: string): Promise<{ id: string; founding: boolean } | null>;
  // The subscription as Stripe reports it now. Null when its price is not one of the plans.
  readSubscription(id: string, userId: string, founding: boolean): Promise<SubscriptionMirror | null>;
  claimPause(userId: string, subscriptionId: string, resumesAt: Date): Promise<{ status: string; next_at?: string | null; renews_at?: string | null }>;
  releaseClaim(userId: string): Promise<void>;
  // Sets the pause, or takes it off with null. Answers with the subscription as it is after the change.
  setPause(sub: SubscriptionMirror, resumesAt: Date | null): Promise<SubscriptionMirror | null>;
  // Stores the subscription and what it means for the membership, as the webhook does.
  project(sub: SubscriptionMirror): Promise<void>;
  reportProblem(error: unknown, step: string): void;
}

const noSubscription = () => new PauseError("NO_SUBSCRIPTION", "There is no Stripe subscription to pause for this plan.");
const renewalInPause = (renewsAt: string | null | undefined) => new PauseError("RENEWAL_IN_PAUSE", renewsAt
  ? `Your plan renews on ${pauseDate(renewsAt)}, and a plan paid six or twelve months ahead cannot be paused over its renewal day. Choose a shorter pause that ends before then, or pause after the renewal.`
  : "We could not read the renewal day of your plan, so it cannot be paused right now. Please try again later.");
const notActive = () => new PauseError("NOT_ACTIVE", "Only an active membership can be paused.");

async function load(d: PauseDeps, userId: string): Promise<SubscriptionMirror> {
  const stored = await d.storedSubscription(userId);
  if (!stored) throw noSubscription();
  const live = await d.readSubscription(stored.id, userId, stored.founding);
  if (!live) throw notActive();
  return live;
}
// Stripe is the truth and the webhook brings the same news again, so a failure to store it here is reported and not
// shown to the member as a failed pause.
async function store(d: PauseDeps, sub: SubscriptionMirror | null): Promise<void> {
  if (!sub) return;
  try { await d.project(sub); } catch (e) { d.reportProblem(e, "pause_mirror"); }
}

export async function pausePlanWith(d: PauseDeps, userId: string, months: PauseMonths, now = new Date()): Promise<{ pausedUntil: string }> {
  if (!PAUSE_MONTHS.includes(months)) throw new PauseError("INVALID_LENGTH", "Choose a pause of one, two or three months.");
  const live = await load(d, userId);
  if (live.status === "past_due") throw new PauseError("PAST_DUE", "Your last payment did not go through. Update your card first, then pause.");
  if (live.status !== "active" && live.status !== "trialing") throw notActive();
  if (isPaused(live.paused_until, now)) {
    await store(d, live);
    throw new PauseError("ALREADY_PAUSED", "Your plan is already paused.");
  }
  if (live.cancel_at) throw new PauseError("ENDING", `Your plan is set to end on ${pauseDate(live.cancel_at)}. Keep the plan first if you would like to pause it instead.`);

  // The database decides from its own copy, so that copy is brought up to date first (a cancellation taken back a
  // moment ago, a renewal).
  await store(d, live);
  const resumesAt = addMonths(now, months);
  // Stripe's own dates, read a moment ago. The database applies the same rule to what was just stored.
  if (pauseCoversRenewal(live.billing_period, live.current_period_end, resumesAt)) throw renewalInPause(live.current_period_end);
  const claim = await d.claimPause(userId, live.id, resumesAt);
  switch (claim.status) {
    case "ok": break;
    case "ALREADY_PAUSED": throw new PauseError("ALREADY_PAUSED", "Your plan is already paused.");
    case "PAUSE_LIMIT": throw new PauseError("PAUSE_LIMIT", `You can pause once a year.${claim.next_at ? ` You can pause again from ${pauseDate(claim.next_at)}.` : ""}`);
    case "PAUSE_IN_PROGRESS": throw new PauseError("PAUSE_IN_PROGRESS", "Your pause is already being set up. Wait a moment, then refresh this page.");
    case "RENEWAL_IN_PAUSE": throw renewalInPause(claim.renews_at);
    case "INVALID_LENGTH": throw new PauseError("INVALID_LENGTH", "Choose a pause of one, two or three months.");
    case "ENDING": throw new PauseError("ENDING", "Your plan is set to end. Keep the plan first if you would like to pause it instead.");
    default: throw notActive();
  }

  let paused: SubscriptionMirror | null = null;
  try { paused = await d.setPause(live, resumesAt); }
  catch (e) {
    d.reportProblem(e, "pause_stripe");
    // The answer may have been lost after Stripe took the pause. Its own word decides.
    paused = await d.readSubscription(live.id, userId, live.founding_price).catch(() => null);
    if (!isPaused(paused?.paused_until, now)) {
      await d.releaseClaim(userId).catch((x) => d.reportProblem(x, "pause_claim_release"));
      throw new PauseError("PAUSE_FAILED", "We could not pause your plan. Refresh this page in a minute before you try again.");
    }
  }
  await store(d, paused);
  return { pausedUntil: paused?.paused_until ?? resumesAt.toISOString() };
}

export async function resumePlanWith(d: PauseDeps, userId: string): Promise<{ pausedUntil: null }> {
  const live = await load(d, userId);
  if (!["active", "trialing", "past_due"].includes(live.status)) throw notActive();
  // Not paused at Stripe (the pause ended, or was taken off already): what is stored is put right, and that is all.
  if (!live.paused_until) { await store(d, live); return { pausedUntil: null }; }
  let resumed: SubscriptionMirror | null;
  try { resumed = await d.setPause(live, null); }
  catch (e) {
    d.reportProblem(e, "resume_stripe");
    throw new PauseError("RESUME_FAILED", "We could not resume your plan. Please try again in a minute.");
  }
  await store(d, resumed);
  return { pausedUntil: null };
}

export function realPauseDeps(): PauseDeps {
  const db = supabaseAdmin();
  return {
    async storedSubscription(userId) {
      const { data, error } = await db.from("subscriptions").select("id, status, founding_price").eq("user_id", userId).order("updated_at", { ascending: false });
      if (error) throw new Error(`Could not read the subscription: ${error.message}`);
      const row = preferredSubscription(data ?? []);
      return row ? { id: row.id as string, founding: !!row.founding_price } : null;
    },
    readSubscription: readStripeSubscription,
    async claimPause(userId, subscriptionId, resumesAt) {
      const { data, error } = await db.rpc("claim_subscription_pause", { p_user: userId, p_subscription: subscriptionId, p_resumes_at: resumesAt.toISOString() });
      if (error) throw new Error(`Could not check the pause: ${error.message}`);
      return data as { status: string; next_at?: string | null; renews_at?: string | null };
    },
    async releaseClaim(userId) {
      const { error } = await db.rpc("release_pause_claim", { p_user: userId });
      if (error) throw new Error(`Could not give back the pause: ${error.message}`);
    },
    async setPause(sub, resumesAt) {
      const observedAt = new Date().toISOString();
      const after = await stripe().subscriptions.update(sub.id, {
        pause_collection: resumesAt ? { behavior: "void", resumes_at: Math.floor(resumesAt.getTime() / 1000) } : "",
      }, { timeout: 25_000 });
      return mirrorOf(after, sub.user_id, sub.founding_price, observedAt);
    },
    async project(sub) {
      const { error } = await db.rpc("project_subscription_snapshot", { p_subscription: sub });
      if (error) throw new Error(`Could not store the subscription: ${error.message}`);
    },
    reportProblem(error, step) { reportError(error, "billing_pause", { step }); },
  };
}

export const pausePlan = (userId: string, months: PauseMonths) => pausePlanWith(realPauseDeps(), userId, months);
export const resumePlan = (userId: string) => resumePlanWith(realPauseDeps(), userId);
