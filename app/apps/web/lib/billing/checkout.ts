import { supabaseAdmin } from "@/lib/supabase/admin";
import { priceIdFor, stripe } from "./deps";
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
// The work is a pure function over injected dependencies so every rule is unit-tested without Stripe or a database.

export class CheckoutError extends Error {
  constructor(public code: "ALREADY_MEMBER" | "FOUNDING_SEATS_HELD" | "RATE_LIMITED" | "CHECKOUT_IN_PROGRESS" | "CHECKOUT_UNCONFIRMED", message: string) { super(message); }
}

// A claim with no Stripe session after this long belongs to a request that died. The same limit is in claim_plan_checkout.
export const PENDING_CLAIM_STALE_MS = 2 * 60_000;

// Stripe requires 30 minutes from its receipt of the request. This leaves room for clock skew
// and request latency. The reservation records the returned expiry before exposing the URL.
export const PLAN_CHECKOUT_LIFETIME_SECONDS = 35 * 60;

export interface CheckoutDeps {
  hasPaidPlan(userId: string): Promise<boolean>;
  hasFoundingGrace(userId: string): Promise<boolean>;
  // The member's one unresolved reservation. pending: claimed, but no Stripe session recorded yet.
  openReservation(userId: string): Promise<{ id: string; pending: boolean; ageMs: number } | null>;
  // Must throw when Stripe cannot give a definite answer. A failed lookup is never "probably closed".
  sessionStatus(sessionId: string): Promise<"open" | "complete" | "expired">;
  expireSession(sessionId: string): Promise<void>;
  // Atomically resolves `replace` (if given and still open) and claims the member's single open
  // reservation. Returns the claim token, or null when another checkout of this member is unresolved.
  claimCheckout(userId: string, replace: string | null): Promise<string | null>;
  // Gives back a claim that has no session. True when the claim was still this request's.
  abandonCheckout(userId: string, token: string): Promise<boolean>;
  claimSeat(userId: string): Promise<Tier>;                                 // throws an Error starting FOUNDING_SEATS_HELD
  releaseHold(userId: string): Promise<void>;
  priceIdFor(tier: Tier, period: Period): string;
  createSession(args: { userId: string; email: string; priceId: string; tier: Tier; period: Period; origin: string; idempotencyKey: string }): Promise<{ id: string; url: string; expiresAt: number }>;
  // Swaps the session id into the claim. False when the claim is gone.
  recordReservation(token: string, sessionId: string, userId: string, tier: Tier, seatHeld: boolean, expiresAt: number): Promise<boolean>;
}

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
  if (status === "complete") throw new CheckoutError("ALREADY_MEMBER", "Your payment is being confirmed. Your plan will show under Me, Plan in a moment.");
  if (status !== "expired") throw unconfirmed();
}

export async function createPlanCheckoutWith(d: CheckoutDeps, userId: string, email: string, period: Period, origin: string) {
  if (await d.hasPaidPlan(userId)) throw new CheckoutError("ALREADY_MEMBER", "You already have a plan. Change or cancel it under Me, Plan.");
  const foundingGrace = await d.hasFoundingGrace(userId);

  // Close this member's earlier checkout and claim the single open reservation, so an old tab can neither
  // be paid twice nor free the new hold when it expires, and a second request cannot run beside this one.
  // A request that loses the claim to another one stops; it never retries against the winner's new session.
  const open = await d.openReservation(userId);
  if (open?.pending && open.ageMs < PENDING_CLAIM_STALE_MS) throw inProgress();
  if (open && !open.pending) await closeEarlierCheckout(d, open.id);
  const token = await d.claimCheckout(userId, open?.id ?? null);
  if (!token) throw inProgress();
  const claim = token;

  // Gives the claim back. The hold goes back with it only while the claim is still ours: if another
  // request has taken the claim over, the hold now belongs to that request's checkout.
  const giveBack = async (seatHeld: boolean) => {
    const stillOurs = await d.abandonCheckout(userId, claim).catch(() => false);
    if (stillOurs && seatHeld) await d.releaseHold(userId).catch(() => {});
  };

  let tier: Tier;
  try { tier = foundingGrace ? "founding" : await d.claimSeat(userId); }
  catch (e) {
    await giveBack(false);
    if (String((e as Error)?.message ?? e).includes("FOUNDING_SEATS_HELD"))
      throw new CheckoutError("FOUNDING_SEATS_HELD", "Every remaining founding seat is in someone's checkout right now. Try again in about 30 minutes. You will not be charged the regular price while a founding seat may still open.");
    throw e;
  }
  const seatHeld = tier === "founding" && !foundingGrace;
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
    throw recordError ?? inProgress();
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
      if (error) throw new Error(`Could not claim checkout: ${error.message}`);
      return (data as string | null) ?? null;
    },
    async abandonCheckout(userId, token) {
      const { data, error } = await db.rpc("abandon_plan_checkout", { p_user: userId, p_token: token });
      if (error) throw new Error(`Could not give back checkout claim: ${error.message}`);
      return !!data;
    },
    async claimSeat(userId) {
      const { data, error } = await db.rpc("claim_founding_seat", { p_user: userId });
      if (error) throw new Error(error.message);
      return ((data as Tier) ?? "regular");
    },
    async releaseHold(userId) { await db.rpc("release_founding_hold", { p_user: userId, p_session: null }); },
    priceIdFor,
    async createSession({ userId, email, priceId, tier, period, origin, idempotencyKey }) {
      // Bounded well under PENDING_CLAIM_STALE_MS, so a claim is not taken over while this call is still running.
      const session = await stripe().checkout.sessions.create({
        mode: "subscription",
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
  };
}

export function createPlanCheckout(userId: string, email: string, period: Period, origin: string) {
  return createPlanCheckoutWith(realCheckoutDeps(), userId, email, period, origin);
}

export async function createAddonCheckout(userId: string, email: string, kind: "application_review" | "script_review", origin: string) {
  const priceId = process.env[kind === "application_review" ? "STRIPE_PRICE_ADDON_APPLICATION_REVIEW" : "STRIPE_PRICE_ADDON_SCRIPT_REVIEW"];
  if (!priceId) throw new Error("add-on price not configured");
  const session = await stripe().checkout.sessions.create({
    mode: "payment",
    customer_email: email,
    client_reference_id: userId,
    line_items: [{ price: priceId, quantity: 1 }],
    automatic_tax: { enabled: true },
    metadata: { user_id: userId, price_id: priceId, kind },
    success_url: `${origin}/me/plan?addon=1`,
    cancel_url: `${origin}/me/plan`,
  });
  return { url: String(session.url) };
}

export async function createPortalSession(stripeCustomerId: string, origin: string) {
  const s = await stripe().billingPortal.sessions.create({ customer: stripeCustomerId, return_url: `${origin}/me/plan` });
  return s.url;
}
