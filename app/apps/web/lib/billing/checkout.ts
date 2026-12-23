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
// The work is a pure function over injected dependencies so every rule is unit-tested without Stripe or a database.

export class CheckoutError extends Error {
  constructor(public code: "ALREADY_MEMBER" | "FOUNDING_SEATS_HELD" | "RATE_LIMITED", message: string) { super(message); }
}

export interface CheckoutDeps {
  hasPaidPlan(userId: string): Promise<boolean>;
  hasFoundingGrace(userId: string): Promise<boolean>;
  openReservations(userId: string): Promise<string[]>;                      // checkout session ids still unresolved
  sessionStatus(sessionId: string): Promise<"open" | "complete" | "expired" | "unknown">;
  expireSession(sessionId: string): Promise<void>;
  markReservationReleased(sessionId: string): Promise<void>;
  claimSeat(userId: string): Promise<Tier>;                                 // throws an Error starting FOUNDING_SEATS_HELD
  releaseHold(userId: string): Promise<void>;
  priceIdFor(tier: Tier, period: Period): string;
  createSession(args: { userId: string; email: string; priceId: string; tier: Tier; period: Period; origin: string }): Promise<{ id: string; url: string }>;
  recordReservation(sessionId: string, userId: string, tier: Tier, seatHeld: boolean): Promise<void>;
}

export async function createPlanCheckoutWith(d: CheckoutDeps, userId: string, email: string, period: Period, origin: string) {
  if (await d.hasPaidPlan(userId)) throw new CheckoutError("ALREADY_MEMBER", "You already have a plan. Change or cancel it under Me, Plan.");
  const foundingGrace = await d.hasFoundingGrace(userId);

  // Close this member's earlier checkouts first, so an old tab can neither be paid twice nor free the new hold when it expires.
  for (const sessionId of await d.openReservations(userId)) {
    const status = await d.sessionStatus(sessionId);
    if (status === "complete") throw new CheckoutError("ALREADY_MEMBER", "Your payment is being confirmed. Your plan will show under Me, Plan in a moment.");
    if (status === "open") { try { await d.expireSession(sessionId); } catch { /* it closed on its own in the meantime */ } }
    await d.markReservationReleased(sessionId);
  }

  let tier: Tier;
  try { tier = foundingGrace ? "founding" : await d.claimSeat(userId); }
  catch (e) {
    if (String((e as Error)?.message ?? e).includes("FOUNDING_SEATS_HELD"))
      throw new CheckoutError("FOUNDING_SEATS_HELD", "Every remaining founding seat is in someone's checkout right now. Try again in about 30 minutes. You will not be charged the regular price while a founding seat may still open.");
    throw e;
  }
  // Regular members only have a monthly price until the owner sets six- and twelve-month regular prices [NEEDS CONFIRMATION]
  const effectivePeriod: Period = tier === "regular" ? "monthly" : period;
  let session: { id: string; url: string };
  try {
    const priceId = d.priceIdFor(tier, effectivePeriod);
    session = await d.createSession({ userId, email, priceId, tier, period: effectivePeriod, origin });
  } catch (e) {
    if (tier === "founding" && !foundingGrace) await d.releaseHold(userId).catch(() => {});
    throw e;
  }
  try { await d.recordReservation(session.id, userId, tier, tier === "founding" && !foundingGrace); }
  catch (e) { if (tier === "founding" && !foundingGrace) await d.releaseHold(userId).catch(() => {}); throw e; }
  return { url: session.url, tier, period: effectivePeriod };
}

export function realCheckoutDeps(): CheckoutDeps {
  const db = supabaseAdmin();
  return {
    async hasPaidPlan(userId) {
      const { data } = await db.from("memberships").select("plan, plan_ends_at").eq("user_id", userId).maybeSingle();
      return !!data && (data.plan === "founding" || data.plan === "regular") && (!data.plan_ends_at || new Date(data.plan_ends_at) > new Date());
    },
    async hasFoundingGrace(userId) {
      const { data } = await db.from("memberships").select("founding_price, plan_ends_at").eq("user_id", userId).maybeSingle();
      if (!data?.founding_price || !data.plan_ends_at) return false;
      const elapsed = Date.now() - new Date(data.plan_ends_at).getTime();
      return elapsed >= 0 && elapsed <= 30 * 86400000;
    },
    async openReservations(userId) {
      const { data } = await db.from("founding_seat_reservations").select("checkout_session_id").eq("user_id", userId).is("resolution", null);
      return (data ?? []).map((r) => r.checkout_session_id as string);
    },
    async sessionStatus(sessionId) {
      try { const s = await stripe().checkout.sessions.retrieve(sessionId); return (s.status as "open" | "complete" | "expired" | null) ?? "unknown"; }
      catch { return "unknown"; }
    },
    async expireSession(sessionId) { await stripe().checkout.sessions.expire(sessionId); },
    async markReservationReleased(sessionId) {
      await db.from("founding_seat_reservations").update({ resolution: "released", resolved_at: new Date().toISOString() }).eq("checkout_session_id", sessionId).is("resolution", null);
    },
    async claimSeat(userId) {
      const { data, error } = await db.rpc("claim_founding_seat", { p_user: userId });
      if (error) throw new Error(error.message);
      return ((data as Tier) ?? "regular");
    },
    async releaseHold(userId) { await db.rpc("release_founding_hold", { p_user: userId, p_session: null }); },
    priceIdFor,
    async createSession({ userId, email, priceId, tier, period, origin }) {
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
        expires_at: Math.floor(Date.now() / 1000) + 30 * 60,
      });
      return { id: session.id, url: String(session.url) };
    },
    async recordReservation(sessionId, userId, tier, seatHeld) {
      const { error } = await db.from("founding_seat_reservations").insert({ checkout_session_id: sessionId, user_id: userId, claimed_tier: tier, seat_held: seatHeld });
      if (error) {
        await stripe().checkout.sessions.expire(sessionId).catch(() => null);
        throw new Error(`Could not record checkout reservation: ${error.message}`);
      }
      if (tier === "founding") await db.from("founding_seat_holds").update({ checkout_session_id: sessionId }).eq("user_id", userId);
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
