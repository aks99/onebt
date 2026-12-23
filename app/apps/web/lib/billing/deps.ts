import { track } from "@/lib/analytics/server";
import Stripe from "stripe";
import { supabaseAdmin } from "@/lib/supabase/admin";
import { notifyMember } from "@/lib/email/notify";
import { businessDaysFrom, type BillingDeps, type Period, type Tier } from "./webhook";

// Real implementations of BillingDeps against Supabase (service role) and the Stripe price map in env.

export function stripe() {
  return new Stripe(process.env.STRIPE_SECRET_KEY!, { apiVersion: "2025-08-27.basil" as Stripe.LatestApiVersion });
}

export const PRICE_ENV: Record<string, { tier?: Tier; period?: Period; addon?: "application_review" | "script_review"; amountCents: number }> = {
  STRIPE_PRICE_FOUNDING_MONTHLY: { tier: "founding", period: "monthly", amountCents: 1700 },
  STRIPE_PRICE_FOUNDING_SIX_MONTH: { tier: "founding", period: "six_month", amountCents: 7700 },
  STRIPE_PRICE_FOUNDING_TWELVE_MONTH: { tier: "founding", period: "twelve_month", amountCents: 14700 },
  STRIPE_PRICE_REGULAR_MONTHLY: { tier: "regular", period: "monthly", amountCents: 9700 },
  STRIPE_PRICE_ADDON_APPLICATION_REVIEW: { addon: "application_review", amountCents: 49700 },
  STRIPE_PRICE_ADDON_SCRIPT_REVIEW: { addon: "script_review", amountCents: 49700 },
};

export function priceToPlan(priceId: string): ReturnType<BillingDeps["priceToPlan"]> {
  for (const [envKey, meta] of Object.entries(PRICE_ENV)) {
    if (process.env[envKey] && process.env[envKey] === priceId) {
      if (meta.addon) return { addon: meta.addon, amountCents: meta.amountCents };
      return { tier: meta.tier!, period: meta.period!, amountCents: meta.amountCents };
    }
  }
  return null;
}

export function priceIdFor(tier: Tier, period: Period): string {
  const key = tier === "regular" ? "STRIPE_PRICE_REGULAR_MONTHLY" : `STRIPE_PRICE_FOUNDING_${period.toUpperCase()}`;
  const id = process.env[key];
  if (!id) throw new Error(`Missing ${key}`);
  return id;
}

export function realDeps(): BillingDeps {
  const db = supabaseAdmin();
  const checked = async <T>(query: PromiseLike<{ data: T; error: { message: string } | null }>) => {
    const result = await query;
    if (result.error) throw new Error(`Billing database error: ${result.error.message}`);
    return result.data;
  };
  return {
    async claimEvent(id, type, created) {
      return !!await checked(db.rpc("claim_stripe_event", { p_id: id, p_type: type, p_created: created.toISOString() }));
    },
    async eventState(id) { return await checked(db.from("stripe_events").select("status").eq("id", id).maybeSingle()).then((r: any) => r?.status ?? null); },
    async releaseEvent(id) { await checked(db.from("stripe_events").update({ processing_at: new Date(Date.now() - 6 * 60_000).toISOString() }).eq("id", id).eq("status", "processing")); },
    async completeEvent(id) { await checked(db.from("stripe_events").update({ status: "done", processed_at: new Date().toISOString() }).eq("id", id)); },
    priceToPlan,
    async findReservation(id) { return await checked(db.from("founding_seat_reservations").select("user_id, claimed_tier, resolution").eq("checkout_session_id", id).maybeSingle()) as any; },
    async resolveReservation(id, resolution) { await checked(db.from("founding_seat_reservations").update({ resolution, resolved_at: new Date().toISOString() }).eq("checkout_session_id", id)); },
    async foundingSeatPaid(userId, checkoutSessionId) { await checked(db.rpc("founding_seat_paid", { p_user: userId, p_session: checkoutSessionId })); },
    async releaseFoundingHold(userId, checkoutSessionId) { await checked(db.rpc("release_founding_hold", { p_user: userId, p_session: checkoutSessionId })); },
    async getSubscription(id) { return await checked(db.from("subscriptions").select("*").eq("id", id).maybeSingle()) as any; },
    async hasOtherActiveSubscription(userId, exceptId) {
      const rows = await checked(db.from("subscriptions").select("id").eq("user_id", userId).neq("id", exceptId).in("status", ["active", "trialing"]).limit(1));
      return !!rows?.length;
    },
    async upsertSubscription(s) { await checked(db.from("subscriptions").upsert(s, { onConflict: "id" })); },
    async getMembership(userId) { return await checked(db.from("memberships").select("plan, founding_price, plan_ends_at").eq("user_id", userId).maybeSingle()) as any; },
    async applyPaidPlan(userId, tier, period, founding, periodEnd) {
      await checked(db.rpc("apply_paid_plan", { p_user: userId, p_plan: tier, p_period: period, p_founding: founding, p_period_end: periodEnd.toISOString() }));
    },
    async lapsePlan(userId, keepFounding) { await checked(db.rpc("lapse_plan", { p_user: userId, p_keep_founding: keepFounding })); },
    async upsertInvoice(inv) { const { payment_intent_id, ...row } = inv; await checked(db.from("invoices").upsert({ ...row, stripe_payment_intent_id: payment_intent_id, paid_at: inv.paid_at?.toISOString() ?? null }, { onConflict: "id" })); },
    async recordRefund(charge) {
      const invoiceQuery = db.from("invoices").select("id, amount_paid_cents");
      let invoiceId = charge.invoiceId;
      if (!invoiceId && charge.paymentIntentId) {
        const payments = await stripe().invoicePayments.list({ payment: { type: "payment_intent", payment_intent: charge.paymentIntentId }, limit: 1 });
        const invoice = payments.data[0]?.invoice;
        invoiceId = typeof invoice === "string" ? invoice : invoice?.id ?? null;
      }
      const inv = invoiceId ? await checked(invoiceQuery.eq("id", invoiceId).maybeSingle()) : charge.paymentIntentId ? await checked(invoiceQuery.eq("stripe_payment_intent_id", charge.paymentIntentId).maybeSingle()) : null;
      if (inv) await checked(db.from("invoices").update({ refunded_cents: charge.amountRefunded, status: charge.amountRefunded >= inv.amount_paid_cents ? "refunded" : "paid" }).eq("id", inv.id));
      if (charge.paymentIntentId) {
        const purchase = await checked(db.from("addon_purchases").update({ refunded_at: charge.refundedAt.toISOString() }).eq("stripe_payment_intent_id", charge.paymentIntentId).select("id").maybeSingle());
        const addon = purchase ? await checked(db.from("addon_purchases").select("amount_cents").eq("id", purchase.id).single()) : null;
        if (purchase && addon && charge.amountRefunded >= addon.amount_cents) await checked(db.from("reviews").update({ status: "refunded" }).eq("purchase_id", purchase.id).neq("status", "returned"));
      }
    },
    async recordDispute(charge) {
      if (charge.status === "lost" || charge.status === "won") {
        const invoiceQuery = db.from("invoices").select("id");
        const inv = charge.invoiceId ? await checked(invoiceQuery.eq("id", charge.invoiceId).maybeSingle()) : charge.paymentIntentId ? await checked(invoiceQuery.eq("stripe_payment_intent_id", charge.paymentIntentId).maybeSingle()) : null;
        if (inv) await checked(db.from("invoices").update({ status: charge.status === "lost" ? "refunded" : "paid" }).eq("id", inv.id));
      }
    },
    async getCharge(id) {
      const charge = await stripe().charges.retrieve(id);
      const shape = charge as any;
      return { invoiceId: typeof shape.invoice === "string" ? shape.invoice : shape.invoice?.id ?? null, paymentIntentId: typeof shape.payment_intent === "string" ? shape.payment_intent : shape.payment_intent?.id ?? null, amount: charge.amount };
    },
    async recordAddon(userId, kind, paymentIntentId, amountCents, dueOn) {
      const purchase = await checked(db.from("addon_purchases").upsert({ user_id: userId, kind, amount_cents: amountCents, stripe_payment_intent_id: paymentIntentId }, { onConflict: "stripe_payment_intent_id" }).select("id").single());
      if (purchase) await checked(db.from("reviews").upsert({ user_id: userId, purchase_id: purchase.id, kind, due_at: dueOn.toISOString().slice(0, 10) }, { onConflict: "purchase_id" }));
    },
    businessDaysFrom,
    async notify(userId, notice) {
      await notifyMember(db, userId, notice);
      if (notice.kind === "plan_ended") await track("plan_ended", userId, { was_founding: notice.wasFounding });
      if (notice.kind === "addon_purchased") await track("addon_purchased", userId, { addon: notice.addon });
    },
    async log(action, details) {
      await checked(db.from("audit_log").insert({ action, resource_type: "billing", details }));
      if (action === "plan_purchased") await track("plan_upgraded", String(details.userId ?? "") || null, { tier: details.tier, period: details.period, founding: details.founding });
    },
  };
}
