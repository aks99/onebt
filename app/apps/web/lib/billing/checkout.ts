import { supabaseAdmin } from "@/lib/supabase/admin";
import { reportError } from "@/lib/errors/report";
import { LIMITS, underLimit } from "@/lib/security/rateLimit";
import { SUPPORT_EMAIL } from "@/lib/legal/content";
import { missingForCheckout } from "@/lib/config/env";
import { priceIdFor, stripe, verifyPrice } from "./deps";
import type { Period, Tier } from "./webhook";

// Creates a Stripe Checkout Session for a plan. USD only. Stripe Tax on.
//
// Founding seats (blueprint 10.1 rule 7; rules tightened in build step 14, Appendix C):
//  * a seat counts as sold only when it is paid, so the public count cannot fall with nothing sold;
//  * starting a checkout holds one seat for that member, so the price they see is the price they pay;
//  * one member holds at most one seat: a second click closes the earlier checkout and reuses the hold;
//  * if Stripe refuses to create the session the hold is given back at once;
//  * a member who already has a plan cannot buy a second one;
//  * when unsold seats exist but all are in checkouts, nobody is quietly charged the regular price.
//
// One payable checkout per member (migration 0024):
//  * the member's single open reservation is claimed in the database BEFORE Stripe is called, so two
//    requests at the same moment cannot both create a session;
//  * an earlier checkout is replaced only after Stripe confirms it is expired. If Stripe cannot say,
//    or refuses to expire it, the request stops and the earlier checkout stays on record;
//  * the checkout address is handed out only after the new session is recorded against the claim. If the
//    claim was lost in the meantime the new session is expired and its address is never returned.
//
// ASTRA audit 1 (migration 0033):
//  * a payment that is still being confirmed blocks a second purchase: the database refuses the claim and
//    the member is told their payment is being confirmed (ASTRA-3);
//  * a founding seat held by a checkout is no longer freed by age alone. Before a seat is claimed, checkouts
//    whose time has run out are checked with Stripe, and a hold is given back only when Stripe confirms the
//    checkout can no longer be paid (ASTRA-4);
//  * every way of starting a checkout, plan or review, counts against one hourly limit per member (ASTRA-31).
// The work is a pure function over injected dependencies so every rule is unit-tested without Stripe or a database.

export class CheckoutError extends Error {
  constructor(public code: "ALREADY_MEMBER" | "FOUNDING_SEATS_HELD" | "RATE_LIMITED" | "CHECKOUT_IN_PROGRESS" | "CHECKOUT_UNCONFIRMED" | "MEMBERSHIP_REQUIRED" | "RENEWAL_NOT_CHARGED" | "TERMS_CHANGED" | "NOT_CONFIGURED", message: string) { super(message); }
}

// A claim with no Stripe session after this long belongs to a request that died. The same limit is in claim_plan_checkout.
export const PENDING_CLAIM_STALE_MS = 2 * 60_000;

// A recorded checkout is looked at again once its Stripe expiry is this far in the past. Stripe sends its own
// expiry event first; this only catches the ones whose event is late or lost.
export const STALE_CHECKOUT_GRACE_MS = 2 * 60_000;
// How many of them one request checks with Stripe.
export const STALE_CHECKOUTS_PER_REQUEST = 5;

// Stripe requires 30 minutes from its receipt of the request. This leaves room for clock skew
// and request latency. The reservation records the returned expiry before exposing the URL.
export const PLAN_CHECKOUT_LIFETIME_SECONDS = 35 * 60;

export interface CheckoutDeps {
  hasPaidPlan(userId: string): Promise<boolean>;
  // A subscription still runs at Stripe, but a pause voided its last six- or twelve-month renewal (P1-H1).
  hasUnchargedRenewal?(userId: string): Promise<boolean>;
  hasFoundingGrace(userId: string): Promise<boolean>;
  // The member's one unresolved reservation. pending: claimed, but no Stripe session recorded yet.
  openReservation(userId: string): Promise<{ id: string; pending: boolean; ageMs: number } | null>;
  // Must throw when Stripe cannot give a definite answer. A failed lookup is never "probably closed".
  sessionStatus(sessionId: string): Promise<"open" | "complete" | "expired">;
  expireSession(sessionId: string): Promise<void>;
  // Atomically resolves `replace` (if given and still open) and claims the member's single open
  // reservation. Returns the claim token, or null when another checkout of this member is unresolved.
  claimCheckout(userId: string, replace: string | null): Promise<string | null>;
  // Gives back a claim that has no session, and with it (releaseHold) the founding seat hold this request took.
  // Both happen in one database step: the hold goes back only if the claim was still this request's, and never
  // when a newer checkout has bound it to its own session. True when the claim was still this request's.
  abandonCheckout(userId: string, token: string, releaseHold: boolean): Promise<boolean>;
  claimSeat(userId: string): Promise<Tier>;                                 // throws an Error starting FOUNDING_SEATS_HELD
  priceIdFor(tier: Tier, period: Period): string;
  createSession(args: { userId: string; email: string; priceId: string; tier: Tier; period: Period; origin: string; idempotencyKey: string }): Promise<{ id: string; url: string; expiresAt: number }>;
  // Swaps the session id into the claim. False when the claim is gone.
  recordReservation(token: string, sessionId: string, userId: string, tier: Tier, seatHeld: boolean, expiresAt: number): Promise<boolean>;
  // Checkouts of any member that are still on record as open after their Stripe expiry has passed.
  staleReservations?(): Promise<StaleReservation[]>;
  // Gives back the hold of that one checkout (never a newer checkout's) and records it as expired.
  expireReservation?(userId: string, sessionId: string): Promise<void>;
  // A failure in the best-effort clean-up. It never stops a checkout, and it must not go unseen.
  reportProblem?(error: unknown, where: string): void;
}

export interface StaleReservation { userId: string; sessionId: string }

const beingConfirmed = () => new CheckoutError("ALREADY_MEMBER", "Your payment is being confirmed. Your plan will show under My account in a moment.");
const inProgress = () => new CheckoutError("CHECKOUT_IN_PROGRESS", "A checkout is already being opened for you. Wait a moment, then try again. Nothing was charged.");
const unconfirmed = () => new CheckoutError("CHECKOUT_UNCONFIRMED", "We could not confirm that your earlier checkout is closed, so we did not open a second one. Nothing was charged. Try again in a moment.");

// Returns only when Stripe has confirmed the earlier session can no longer be paid.
async function closeEarlierCheckout(d: CheckoutDeps, sessionId: string): Promise<void> {
  let status: "open" | "complete" | "expired";
  try { status = await d.sessionStatus(sessionId); } catch { throw unconfirmed(); }
  if (status === "open") {
    try { await d.expireSession(sessionId); status = "expired"; }
    catch {
      // It may have been paid or have expired in the same moment. Ask again; anything but a clear answer stops here.
      try { status = await d.sessionStatus(sessionId); } catch { throw unconfirmed(); }
      if (status === "open") throw unconfirmed();
    }
  }
  if (status === "complete") throw beingConfirmed();
  if (status !== "expired") throw unconfirmed();
}

// ASTRA-4. The database no longer frees a seat because its checkout is old: a late payment on that checkout
// would then be for a seat someone else has bought. Here each overdue checkout is checked with Stripe and
// its hold is given back only on a definite answer that it can no longer be paid:
//   expired   -> released;
//   open      -> expired at Stripe first, then released. If Stripe refuses, it stays held;
//   complete  -> never released. It was paid, or is being paid, and the webhook settles it;
//   no answer -> never released.
// Best effort: nothing here can fail the member's request. Returns the sessions it released.
export async function reconcileStaleCheckouts(d: Pick<CheckoutDeps, "staleReservations" | "expireReservation" | "sessionStatus" | "expireSession" | "reportProblem">, exceptUserId?: string): Promise<string[]> {
  const released: string[] = [];
  if (!d.staleReservations || !d.expireReservation) return released;
  let stale: StaleReservation[];
  try { stale = await d.staleReservations(); }
  catch (e) { d.reportProblem?.(e, "stale_checkouts_read"); return released; }
  // The member's own earlier checkout is closed and replaced by the request itself, and keeps its hold.
  for (const r of stale.filter((x) => x.userId !== exceptUserId).slice(0, STALE_CHECKOUTS_PER_REQUEST)) {
    try {
      let status = await d.sessionStatus(r.sessionId);
      if (status === "open") { await d.expireSession(r.sessionId); status = "expired"; }
      if (status !== "expired") continue;
      await d.expireReservation(r.userId, r.sessionId);
      released.push(r.sessionId);
    } catch (e) { d.reportProblem?.(e, "stale_checkout_release"); }
  }
  return released;
}

export async function createPlanCheckoutWith(d: CheckoutDeps, userId: string, email: string, period: Period, origin: string, expectedTier?: Tier) {
  if (await d.hasPaidPlan(userId)) throw new CheckoutError("ALREADY_MEMBER", "You already have a plan. Change or cancel it under My account.");
  // P1-H1: a running subscription whose last renewal was voided by a pause. A second one beside it would be charged and
  // then sorted out as a duplicate, so a person puts this right instead.
  if (await d.hasUnchargedRenewal?.(userId)) throw new CheckoutError("RENEWAL_NOT_CHARGED", `Your plan renewed while it was paused, so that renewal was never charged. Write to ${SUPPORT_EMAIL} and we will set it right with you. Nothing was charged now.`);
  const foundingGrace = await d.hasFoundingGrace(userId);

  // Close this member's earlier checkout and claim the single open reservation, so an old tab can neither
  // be paid twice nor free the new hold when it expires, and a second request cannot run beside this one.
  // A request that loses the claim to another one stops; it never retries against the winner's new session.
  const open = await d.openReservation(userId);
  if (open?.pending && open.ageMs < PENDING_CLAIM_STALE_MS) throw inProgress();
  if (open && !open.pending) await closeEarlierCheckout(d, open.id);
  // Before the claim, so the Stripe calls it makes do not use up the claim's two minutes. A returning
  // founder inside their 30 days needs no seat, so nothing is looked up for them.
  if (!foundingGrace) await reconcileStaleCheckouts(d, userId);
  // Throws ALREADY_MEMBER when the database finds a plan, or a payment still being confirmed (ASTRA-3).
  const token = await d.claimCheckout(userId, open?.id ?? null);
  if (!token) throw inProgress();
  const claim = token;

  // Gives the claim back, and the hold with it, in one step (Codex audit, finding 8). Done as two calls, a second
  // request could take the freed claim and bind the hold to its own Stripe session in between, and the second call
  // would then free the seat of a checkout that can still be paid.
  const giveBack = async (seatHeld: boolean) => { await d.abandonCheckout(userId, claim, seatHeld).catch(() => false); };

  let tier: Tier;
  try { tier = foundingGrace ? "founding" : await d.claimSeat(userId); }
  catch (e) {
    await giveBack(false);
    if (String((e as Error)?.message ?? e).includes("FOUNDING_SEATS_HELD"))
      throw new CheckoutError("FOUNDING_SEATS_HELD", "Every remaining founding seat is in someone's checkout right now. Try again in about 30 minutes. You will not be charged the regular price while a founding seat may still open.");
    throw e;
  }
  const seatHeld = tier === "founding" && !foundingGrace;
  // A1-M3. The last seat went while the request was on its way: the member chose founding, or a period only founding has.
  // Nothing is opened. The claim and the hold go back and the member chooses again from what is offered now.
  if (tier === "regular" && (expectedTier === "founding" || period !== "monthly")) {
    await giveBack(seatHeld);
    throw new CheckoutError("TERMS_CHANGED", "The last founding seat was just taken, so that price is no longer available. Nothing was charged. Look at the plan below and choose again if you still want it.");
  }
  // Regular members only have a monthly price until the owner sets six- and twelve-month regular prices [NEEDS CONFIRMATION]
  const effectivePeriod: Period = tier === "regular" ? "monthly" : period;
  let session: Awaited<ReturnType<CheckoutDeps["createSession"]>>;
  try {
    const priceId = d.priceIdFor(tier, effectivePeriod);
    session = await d.createSession({ userId, email, priceId, tier, period: effectivePeriod, origin, idempotencyKey: `plan-checkout:${claim}` });
  } catch (e) {
    await giveBack(seatHeld);
    throw e;
  }
  let recorded = false; let recordError: unknown = null;
  try { recorded = await d.recordReservation(claim, session.id, userId, tier, seatHeld, session.expiresAt); }
  catch (e) { recordError = e; }
  if (!recorded) {
    // The session exists but is not on record, so its address is never returned. Close it as well; if
    // that fails it still expires on its own, and a payment on it is caught by the webhook.
    await d.expireSession(session.id).catch(() => {});
    await giveBack(seatHeld);
    if (recordError) throw recordError;
    // The database also refuses the record when the member's plan arrived while Stripe was being called.
    if (await d.hasPaidPlan(userId).catch(() => false)) throw new CheckoutError("ALREADY_MEMBER", "You already have a plan. Change or cancel it under My account.");
    throw inProgress();
  }
  return { url: session.url, tier, period: effectivePeriod };
}

export function realCheckoutDeps(): CheckoutDeps {
  const db = supabaseAdmin();
  return {
    async hasPaidPlan(userId) {
      const { data, error } = await db.rpc("has_paid_plan", { p_user: userId });
      if (error) throw new Error(`Could not check the member’s plan: ${error.message}`);
      return !!data;
    },
    async hasUnchargedRenewal(userId) {
      const { data, error } = await db.from("subscriptions").select("id").eq("user_id", userId).in("status", ["active", "trialing", "past_due"]).not("unpaid_period_end", "is", null).limit(1);
      if (error) throw new Error(`Could not check the member's last renewal: ${error.message}`);
      return !!data?.length;
    },
    async hasFoundingGrace(userId) {
      const { data } = await db.from("memberships").select("founding_price, plan_ends_at").eq("user_id", userId).maybeSingle();
      if (!data?.founding_price || !data.plan_ends_at) return false;
      const elapsed = Date.now() - new Date(data.plan_ends_at).getTime();
      return elapsed >= 0 && elapsed <= 30 * 86400000;
    },
    async openReservation(userId) {
      const { data, error } = await db.from("founding_seat_reservations").select("checkout_session_id, created_at").eq("user_id", userId).is("resolution", null).order("created_at", { ascending: false }).limit(1);
      if (error) throw new Error(`Could not read checkout reservations: ${error.message}`);
      const row = data?.[0];
      if (!row) return null;
      const id = row.checkout_session_id as string;
      return { id, pending: id.startsWith("pending:"), ageMs: Date.now() - new Date(row.created_at as string).getTime() };
    },
    async sessionStatus(sessionId) {
      const s = await stripe().checkout.sessions.retrieve(sessionId);
      if (s.status !== "open" && s.status !== "complete" && s.status !== "expired") throw new Error(`Checkout session ${sessionId} has no status`);
      return s.status;
    },
    async expireSession(sessionId) { await stripe().checkout.sessions.expire(sessionId); },
    async claimCheckout(userId, replace) {
      const { data, error } = await db.rpc("claim_plan_checkout", { p_user: userId, p_replace: replace });
      // Raised inside the lock: the member has a plan, or a paid checkout whose plan is not applied yet.
      if (error && String(error.message ?? "").startsWith("ALREADY_MEMBER")) throw beingConfirmed();
      if (error) throw new Error(`Could not claim checkout: ${error.message}`);
      return (data as string | null) ?? null;
    },
    async abandonCheckout(userId, token, releaseHold) {
      const { data, error } = await db.rpc("give_back_plan_checkout", { p_user: userId, p_token: token, p_release_hold: releaseHold });
      if (error) throw new Error(`Could not give back checkout claim: ${error.message}`);
      return !!data;
    },
    async claimSeat(userId) {
      const { data, error } = await db.rpc("claim_founding_seat", { p_user: userId });
      if (error) throw new Error(error.message);
      return ((data as Tier) ?? "regular");
    },
    priceIdFor,
    async createSession({ userId, email, priceId, tier, period, origin, idempotencyKey }) {
      await verifyPrice(priceId);
      // Bounded well under PENDING_CLAIM_STALE_MS, so a claim is not taken over while this call is still running.
      const session = await stripe().checkout.sessions.create({
        mode: "subscription",
        // M6: cards only. A delayed method (a bank debit) leaves a checkout complete and unpaid for days.
        payment_method_types: ["card"],
        customer_email: email,
        client_reference_id: userId,
        line_items: [{ price: priceId, quantity: 1 }],
        automatic_tax: { enabled: true },
        allow_promotion_codes: false,
        subscription_data: { metadata: { user_id: userId, tier, period } },
        metadata: { user_id: userId, price_id: priceId, tier, period },
        success_url: `${origin}/me/plan?purchased=1`,
        cancel_url: `${origin}/pricing?canceled=1`,
        expires_at: Math.floor(Date.now() / 1000) + PLAN_CHECKOUT_LIFETIME_SECONDS,
      }, { idempotencyKey, timeout: 25_000, maxNetworkRetries: 0 });
      return { id: session.id, url: String(session.url), expiresAt: session.expires_at };
    },
    async recordReservation(token, sessionId, userId, tier, seatHeld, expiresAt) {
      const { data, error } = await db.rpc("record_plan_checkout", { p_user: userId, p_token: token, p_session: sessionId, p_tier: tier, p_seat_held: seatHeld, p_expires_at: new Date(expiresAt * 1000).toISOString() });
      if (error) throw new Error(`Could not record checkout reservation: ${error.message}`);
      return !!data;
    },
    async staleReservations() {
      // Every recorded checkout carries the expiry Stripe gave it (record_plan_checkout refuses one without).
      // A claim with no session yet has none, and is left to the database, which frees those by age.
      const overdue = new Date(Date.now() - STALE_CHECKOUT_GRACE_MS).toISOString();
      const { data, error } = await db.from("founding_seat_reservations").select("checkout_session_id, user_id")
        .is("resolution", null).not("checkout_session_id", "like", "pending:%").lt("expires_at", overdue)
        // Those holding a seat first: they are the ones that keep a seat from the next member.
        .order("seat_held", { ascending: false }).order("created_at", { ascending: true }).limit(STALE_CHECKOUTS_PER_REQUEST * 2);
      if (error) throw new Error(`Could not read overdue checkouts: ${error.message}`);
      return (data ?? []).map((r) => ({ userId: r.user_id as string, sessionId: r.checkout_session_id as string }));
    },
    async expireReservation(userId, sessionId) {
      const released = await db.rpc("release_founding_hold", { p_user: userId, p_session: sessionId });
      if (released.error) throw new Error(`Could not release the hold of ${sessionId}: ${released.error.message}`);
      const { error } = await db.from("founding_seat_reservations").update({ resolution: "expired", resolved_at: new Date().toISOString() })
        .eq("checkout_session_id", sessionId).eq("user_id", userId).is("resolution", null);
      if (error) throw new Error(`Could not close reservation ${sessionId}: ${error.message}`);
    },
    reportProblem(error, where) { reportError(error, "checkout", { step: where }); },
  };
}

// ASTRA-31. One limit for every checkout a member starts, whichever route or kind it comes through. If the
// limiter cannot be reached the request is refused (see underLimit), so an outage never opens spending.
export async function enforceCheckoutLimit(userId: string): Promise<void> {
  if (!(await underLimit(supabaseAdmin(), "checkout", userId, LIMITS.checkoutPerMember)))
    throw new CheckoutError("RATE_LIMITED", "That is a lot of checkouts in one hour. Try again later. Nothing was charged.");
}

// A payment the site cannot turn into a membership is never taken. Asked before the hourly limit, so it uses up no try.
function assertReadyToSell(): void {
  const missing = missingForCheckout();
  if (!missing.length) return;
  reportError(new Error(`Checkout is closed. Missing settings: ${missing.join(", ")}`), "checkout_settings");
  throw new CheckoutError("NOT_CONFIGURED", `Payments are not available right now. Nothing was charged. Write to ${SUPPORT_EMAIL} and we will help you.`);
}

export async function createPlanCheckout(userId: string, email: string, period: Period, origin: string, expectedTier?: Tier) {
  assertReadyToSell();
  await enforceCheckoutLimit(userId);
  return createPlanCheckoutWith(realCheckoutDeps(), userId, email, period, origin, expectedTier);
}

export async function createAddonCheckout(userId: string, email: string, kind: "application_review" | "script_review", origin: string) {
  assertReadyToSell();
  // L8: human reviews are sold to paying members, as the Pricing and Plan pages say. Checked here, so every route that
  // sells one applies the same rule, and before the hourly limit, so a refusal does not use up a try.
  const { data: paid, error } = await supabaseAdmin().rpc("has_paid_plan", { p_user: userId });
  if (error) throw new Error(`Could not check the member's plan: ${error.message}`);
  if (paid !== true) throw new CheckoutError("MEMBERSHIP_REQUIRED", "Human reviews are for members. Choose a plan first, then come back to buy a review. Nothing was charged.");
  await enforceCheckoutLimit(userId);
  const priceId = process.env[kind === "application_review" ? "STRIPE_PRICE_ADDON_APPLICATION_REVIEW" : "STRIPE_PRICE_ADDON_SCRIPT_REVIEW"];
  if (!priceId) throw new Error("add-on price not configured");
  await verifyPrice(priceId);
  const session = await stripe().checkout.sessions.create({
    mode: "payment",
    payment_method_types: ["card"],
    customer_email: email,
    client_reference_id: userId,
    line_items: [{ price: priceId, quantity: 1 }],
    automatic_tax: { enabled: true },
    metadata: { user_id: userId, price_id: priceId, kind },
    // Back to Reviews, where the next step is: sending the material to be reviewed.
    success_url: `${origin}/reviews?bought=${kind}`,
    cancel_url: `${origin}/reviews`,
  });
  return { url: String(session.url) };
}

// `only` opens one task of the portal instead of all of it. Used while a plan is paused (P1-H1): Stripe voids every
// invoice raised during a pause, so a change to six or twelve months made then would never be charged. A paused member can
// still cancel or update the card, and can change the period after resuming.
export type PortalTask = { task: "cancel"; subscriptionId: string } | { task: "card" };
export async function createPortalSession(stripeCustomerId: string, origin: string, only?: PortalTask) {
  const s = await stripe().billingPortal.sessions.create({ customer: stripeCustomerId, return_url: `${origin}/me/plan`,
    ...(only ? { flow_data: only.task === "cancel" ? { type: "subscription_cancel" as const, subscription_cancel: { subscription: only.subscriptionId } } : { type: "payment_method_update" as const } } : {}) });
  return s.url;
}
