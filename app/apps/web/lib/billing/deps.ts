import { track } from "@/lib/analytics/server";
import Stripe from "stripe";
import { supabaseAdmin } from "@/lib/supabase/admin";
import { notifyMember } from "@/lib/email/notify";
import { reportError } from "@/lib/errors/report";
import { idOf, businessDaysFrom, isHeldSubscriptionStatus, HELD_SUBSCRIPTION_STATUSES, OVERLAP_REFUND_PENDING, type BillingDeps, type DuplicateRefundRecord, type OverlappingSubscription, type RefundOutcome, type SubscriptionMirror, type Period, type Tier } from "./webhook";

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

async function readStripeSubscription(id: string, userId: string, founding: boolean | null): Promise<SubscriptionMirror | null> {
  const observedAt = new Date().toISOString();
  const sub = await stripe().subscriptions.retrieve(id);
  const item = sub.items.data[0];
  const info = item?.price?.id ? priceToPlan(item.price.id) : null;
  if (!info || "addon" in info) return null;
  const end = item?.current_period_end ?? (sub as { current_period_end?: number }).current_period_end;
  const isFounding = founding ?? info.tier === "founding";
  const iso = (seconds: number | null | undefined) => seconds ? new Date(seconds * 1000).toISOString() : null;
  return {
    id, user_id: userId, stripe_customer_id: idOf(sub.customer)!, status: sub.status,
    plan: isFounding ? "founding" : "regular", billing_period: info.period, founding_price: isFounding,
    price_id: item.price.id, amount_cents: info.amountCents, current_period_end: iso(end),
    cancel_at: iso(sub.cancel_at), canceled_at: iso(sub.canceled_at), last_event_created: null, observed_at: observedAt,
  };
}

export function invoicePaymentAllocations(payments: readonly Stripe.InvoicePayment[]) {
  const allocations = new Map<string, { invoice_id: string; payment_id: string; amount_paid_cents: number }>();
  for (const payment of payments) {
    const invoiceId = idOf(payment.invoice);
    const paymentId = idOf(payment.payment.payment_intent) ?? idOf(payment.payment.charge);
    if (!invoiceId || !paymentId || payment.status !== "paid" || !payment.amount_paid) continue;
    const key = `${invoiceId}:${paymentId}`;
    const current = allocations.get(key)?.amount_paid_cents ?? 0;
    allocations.set(key, { invoice_id: invoiceId, payment_id: paymentId, amount_paid_cents: current + payment.amount_paid });
  }
  return Array.from(allocations.values());
}

// Finding 13. Every succeeded refund of a charge with its own id, amount and the moment Stripe made it. The
// database books each one on that day, so the event that happens to deliver the news does not decide the month.
export interface DatedRefund { id: string; amount: number; refunded_at: string }
export function datedRefunds(refunds: readonly { id: string; status: string | null; amount: number; created: number }[]): DatedRefund[] {
  return refunds.filter((r) => r.status === "succeeded" && r.amount > 0)
    .map((r) => ({ id: r.id, amount: r.amount, refunded_at: new Date(r.created * 1000).toISOString() }));
}
async function successfulChargeRefunds(chargeId: string): Promise<DatedRefund[]> {
  const refunds: Stripe.Refund[] = [];
  for await (const refund of stripe().refunds.list({ charge: chargeId, limit: 100 })) refunds.push(refund);
  return datedRefunds(refunds);
}

// Finding 2. Asks Stripe for the refund of a retired payment and reports how far it has got. Stripe's own list of
// refunds is read first, because a repeated request is answered with the reply given the first time:
//   * one is on its way: "pending", and no second refund is asked for;
//   * the payment is already returned in full: "succeeded";
//   * earlier attempts failed: a new refund is asked for under a new key, at most MAX_REFUND_ATTEMPTS in all.
//     After that the answer is "failed" and a person takes over.
// The refund carries the session it is for, so its later events find the reservation again.
export const MAX_REFUND_ATTEMPTS = 3;
export interface RefundApi {
  list(paymentIntentId: string): Promise<{ id: string; status: string | null; amount: number }[]>;
  create(paymentIntentId: string, idempotencyKey: string, metadata: Record<string, string>): Promise<{ id: string; status: string | null }>;
}
const failedRefund = (status: string | null) => status === "failed" || status === "canceled";
export async function settleDuplicateRefund(api: RefundApi, c: { sessionId: string; paymentIntentId: string; amountTotal: number }): Promise<RefundOutcome> {
  const refunds = await api.list(c.paymentIntentId);
  const waiting = refunds.find((r) => r.status === "pending" || r.status === "requires_action");
  if (waiting) return { status: "pending", refundId: waiting.id };
  const done = refunds.filter((r) => r.status === "succeeded");
  if (done.length && done.reduce((sum, r) => sum + r.amount, 0) >= c.amountTotal) return { status: "succeeded", refundId: done[0].id };
  const failed = refunds.filter((r) => failedRefund(r.status));
  if (failed.length >= MAX_REFUND_ATTEMPTS) return { status: "failed", refundId: failed[0].id };
  let made: { id: string; status: string | null };
  try {
    made = await api.create(c.paymentIntentId, `duplicate-checkout-refund:${c.sessionId}${failed.length ? `:retry-${failed.length}` : ""}`, { refund_for: c.sessionId });
  } catch (e) {
    // Nothing is left to refund: the whole payment has already gone back.
    if ((e as { code?: string })?.code === "charge_already_refunded") return { status: "succeeded", refundId: done[0]?.id ?? null };
    throw e;
  }
  const current = refunds.find((r) => r.id === made.id) ?? made;
  return { status: current.status === "succeeded" ? "succeeded" : failedRefund(current.status) ? "failed" : "pending", refundId: made.id };
}

export function realDeps(): BillingDeps {
  const db = supabaseAdmin();
  const checked = async <T>(query: PromiseLike<{ data: T; error: { message: string } | null }>) => {
    const result = await query;
    if (result.error) throw new Error(`Billing database error: ${result.error.message}`);
    return result.data;
  };
  async function loadInvoicePayments(params: Stripe.InvoicePaymentListParams) {
    const payments: Stripe.InvoicePayment[] = [];
    for await (const payment of stripe().invoicePayments.list({ ...params, status: "paid", limit: 100 })) payments.push(payment);
    return invoicePaymentAllocations(payments);
  }

  async function linkPayment(invoiceId: string | null, paymentIntentId: string | null) {
    const params = invoiceId ? { invoice: invoiceId }
      : paymentIntentId ? { payment: { type: "payment_intent" as const, payment_intent: paymentIntentId } } : null;
    if (params) await checked(db.rpc("record_invoice_payment_links", { p_links: await loadInvoicePayments(params) }));
  }
  // The member's stored subscriptions that still hold a plan, newest period first, leaving out `except` and
  // every subscription retired as a duplicate.
  async function otherHeldSubscriptions(userId: string, except: string) {
    const duplicates = await checked(db.from("founding_seat_reservations").select("subscription_id").eq("user_id", userId).eq("resolution", "duplicate").not("subscription_id", "is", null));
    const skip = new Set([except, ...(duplicates ?? []).map((r) => r.subscription_id as string)]);
    const mirrors = await checked(db.from("subscriptions").select("id, founding_price").eq("user_id", userId).in("status", [...HELD_SUBSCRIPTION_STATUSES]).order("current_period_end", { ascending: false }));
    return (mirrors ?? []).filter((m) => !skip.has(m.id as string));
  }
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
    async settlePlanCheckout(c) {
      const verdict = await checked(db.rpc("settle_plan_checkout", { p_user: c.userId, p_session: c.sessionId, p_created: c.sessionCreated.toISOString(), p_tier: c.tier, p_subscription: c.subscriptionId }));
      if (verdict !== "paid" && verdict !== "duplicate" && verdict !== "over_capacity") throw new Error(`Billing database error: unexpected checkout verdict for ${c.sessionId}`);
      return verdict;
    },
    async refundDuplicateCheckout(c) {
      const s = stripe();
      if (c.subscriptionId) {
        const sub = await s.subscriptions.retrieve(c.subscriptionId);
        if (sub.status !== "canceled") {
          // Marked first, so the subscription events that follow are recognised whatever order they arrive in.
          await s.subscriptions.update(c.subscriptionId, { metadata: { duplicate_checkout: "1" } });
          await s.subscriptions.cancel(c.subscriptionId, { invoice_now: false, prorate: false });
        }
      }
      let paymentIntentId = c.paymentIntentId;
      if (!paymentIntentId && c.invoiceId) {
        const payments = await s.invoicePayments.list({ invoice: c.invoiceId, limit: 10 });
        const paid = payments.data.find((p) => p.payment?.type === "payment_intent" && p.payment.payment_intent);
        const pi = paid?.payment?.payment_intent;
        paymentIntentId = typeof pi === "string" ? pi : pi?.id ?? null;
      }
      if (!paymentIntentId) {
        if (c.amountTotal > 0) throw new Error(`Duplicate checkout ${c.sessionId}: no payment found to refund yet`);
        return { status: "none", refundId: null };
      }
      return settleDuplicateRefund({
        async list(paymentIntent) {
          const found: Stripe.Refund[] = [];
          for await (const refund of s.refunds.list({ payment_intent: paymentIntent, limit: 100 })) found.push(refund);
          return found;
        },
        create: (paymentIntent, idempotencyKey, metadata) => s.refunds.create({ payment_intent: paymentIntent, reason: "duplicate", metadata }, { idempotencyKey }),
      }, { sessionId: c.sessionId, paymentIntentId, amountTotal: c.amountTotal });
    },
    async recordDuplicateRefund(c) {
      const row = await checked(db.rpc("record_duplicate_refund", { p_session: c.sessionId, p_refund: c.refundId, p_status: c.status })) as
        { session?: string; user_id?: string; subscription_id?: string | null; refund_reason?: string | null; announce?: boolean; reopened?: boolean } | null;
      if (!row?.user_id || !row.session) return null;
      const record: DuplicateRefundRecord = { sessionId: row.session, userId: row.user_id, subscriptionId: row.subscription_id ?? null, reason: row.refund_reason ?? null, announce: !!row.announce, reopened: !!row.reopened };
      return record;
    },
    async isDuplicateSubscription(subscriptionId) {
      const rows = await checked(db.from("founding_seat_reservations").select("checkout_session_id").eq("subscription_id", subscriptionId).eq("resolution", "duplicate").limit(1));
      return !!rows?.length;
    },
    async getPlanSubscription(userId, duplicateSubscriptionId) {
      // The kept checkout is the member's latest paid one. Rows paid before 0024 carry no subscription id;
      // then the stored copy of the member's other active subscription names it.
      const paid = await checked(db.from("founding_seat_reservations").select("subscription_id, claimed_tier").eq("user_id", userId).eq("resolution", "paid")
        .not("subscription_id", "is", null).neq("subscription_id", duplicateSubscriptionId).order("created_at", { ascending: false }).order("checkout_session_id", { ascending: false }).limit(1));
      let id = (paid?.[0]?.subscription_id as string | undefined) ?? null;
      let founding: boolean | null = paid?.[0] ? paid[0].claimed_tier === "founding" : null;
      if (!id) {
        const mirror = (await otherHeldSubscriptions(userId, duplicateSubscriptionId))[0];
        if (!mirror) return null;
        id = mirror.id as string; founding = !!mirror.founding_price;
      }
      const kept = await readStripeSubscription(id, userId, founding);
      if (!kept) throw new Error(`Could not read kept subscription ${id}`);
      return kept;
    },
    async endRefundedPlan(userId, refundedSubscriptionId, now) {
      // Only for a founding payment refunded because its seat was gone. A duplicate always has a kept plan.
      const refunded = await checked(db.from("founding_seat_reservations").select("checkout_session_id").eq("user_id", userId)
        .eq("subscription_id", refundedSubscriptionId).eq("resolution", "duplicate").eq("refund_reason", "founding_over_capacity").limit(1));
      if (!refunded?.length) return null;
      const membership = await checked(db.from("memberships").select("plan").eq("user_id", userId).maybeSingle());
      if (membership?.plan !== "founding" && membership?.plan !== "regular") return false;
      // Another running subscription of the member holds the plan: it stays.
      if ((await otherHeldSubscriptions(userId, refundedSubscriptionId)).length) return false;
      // The seat was never theirs, so the founding price does not stay with the account.
      await checked(db.rpc("end_plan_as_of", { p_user: userId, p_founding: false, p_ended_at: now.toISOString() }));
      return true;
    },
    async overlappingSubscriptions(userId) {
      const rows = await checked(db.rpc("overlapping_plan_subscriptions", { p_user: userId })) as unknown;
      const running = (Array.isArray(rows) ? rows : []).map((r) => typeof r === "string" ? r : String((r as { overlapping_plan_subscriptions?: unknown })?.overlapping_plan_subscriptions ?? ""))
        .filter(Boolean);
      // Retired on an earlier delivery of an event, with the refund still to confirm.
      const owed = await checked(db.from("founding_seat_reservations").select("subscription_id").eq("user_id", userId)
        .eq("resolution", "duplicate").eq("refund_reason", OVERLAP_REFUND_PENDING).not("subscription_id", "is", null));
      const pending = new Set((owed ?? []).map((r) => r.subscription_id as string));
      const found: OverlappingSubscription[] = [];
      for (const id of new Set([...pending, ...running])) {
        const sub = await stripe().subscriptions.retrieve(id, { expand: ["latest_invoice"] });
        const refundPending = pending.has(id);
        // The stored copy can be behind Stripe. One that Stripe has already ended is not being charged.
        if (!refundPending && !isHeldSubscriptionStatus(sub.status)) continue;
        const invoice = sub.latest_invoice;
        found.push({
          id, created: sub.created ? new Date(sub.created * 1000) : null, metadataUserId: sub.metadata?.user_id ?? null,
          latestInvoiceId: idOf(invoice), amountPaidCents: invoice && typeof invoice === "object" ? Number(invoice.amount_paid ?? 0) : 0, refundPending,
        });
      }
      return found;
    },
    async markSubscriptionDuplicate(userId, subscriptionId, reason) {
      return !!await checked(db.rpc("mark_subscription_duplicate", { p_user: userId, p_subscription: subscriptionId, p_reason: reason }));
    },
    async closeOtherCheckouts(userId, paidSessionId) {
      const rows = await checked(db.from("founding_seat_reservations").select("checkout_session_id").eq("user_id", userId).is("resolution", null).neq("checkout_session_id", paidSessionId));
      for (const row of rows ?? []) {
        const id = row.checkout_session_id as string;
        if (id.startsWith("pending:")) continue;   // its request is still running; a payment on it would be settled as a duplicate
        await stripe().checkout.sessions.expire(id);   // throws unless Stripe closed it; then it stays on record as open
        await checked(db.from("founding_seat_reservations").update({ resolution: "released", resolved_at: new Date().toISOString() }).eq("checkout_session_id", id).is("resolution", null));
      }
    },
    async foundingSeatPaid(userId, checkoutSessionId) { await checked(db.rpc("founding_seat_paid", { p_user: userId, p_session: checkoutSessionId })); },
    async releaseFoundingHold(userId, checkoutSessionId) { await checked(db.rpc("release_founding_hold", { p_user: userId, p_session: checkoutSessionId })); },
    async getSubscription(id) { return await checked(db.from("subscriptions").select("*").eq("id", id).maybeSingle()) as any; },
    getCheckoutSubscription: readStripeSubscription,
    async refreshSubscription(event) {
      const current = await readStripeSubscription(event.id, event.user_id, event.founding_price);
      if (!current) throw new Error(`Could not read subscription ${event.id}`);
      return { ...current, last_event_created: event.last_event_created };
    },
    async projectSubscription(subscription) {
      return await checked(db.rpc("project_subscription_snapshot", { p_subscription: subscription }));
    },
    async applyCheckoutPlan(userId, sessionId, subscription) {
      return await checked(db.rpc("apply_checkout_snapshot", { p_user: userId, p_session: sessionId, p_subscription: subscription })) as string | null;
    },
    async restoreDuplicatePlan(userId, duplicateSubscriptionId, kept) {
      return await checked(db.rpc("restore_duplicate_checkout_plan", {
        p_user: userId, p_duplicate: duplicateSubscriptionId, p_subscription: kept,
      })) as boolean | null;
    },
    async upsertInvoice(inv) {
      const { payment_intent_id, event_created, ...row } = inv;
      return !!await checked(db.rpc("record_invoice_event", {
        p_invoice: { ...row, stripe_payment_intent_id: payment_intent_id, paid_at: inv.paid_at?.toISOString() ?? null, last_event_created: event_created.toISOString(),
          payment_links: await loadInvoicePayments({ invoice: inv.id }) },
      }));
    },
    async recordRefund(charge) {
      if (charge.chargeId) {
        // Each refund with its own date (finding 13): the charge's whole list replaces what was booked for it.
        await checked(db.rpc("record_payment_refunds", {
          p_invoice: charge.invoiceId, p_payment_intent: charge.paymentIntentId ?? charge.chargeId,
          p_refunds: await successfulChargeRefunds(charge.chargeId),
        }));
      } else {
        // Without the charge there is no list to read: the amount and the time of the event are all there is.
        await checked(db.rpc("record_payment_refund", {
          p_invoice: charge.invoiceId, p_payment_intent: charge.paymentIntentId ?? null,
          p_amount: charge.amountRefunded, p_refunded_at: charge.refundedAt.toISOString(),
        }));
      }
      await linkPayment(charge.invoiceId, charge.paymentIntentId);
    },
    async recordDispute(dispute) {
      const refunds = dispute.state === "restored" && dispute.chargeId ? await successfulChargeRefunds(dispute.chargeId) : null;
      await checked(db.rpc("record_payment_dispute", {
        p_id: dispute.id, p_invoice: dispute.invoiceId, p_payment: dispute.paymentIntentId ?? dispute.chargeId,
        p_amount: dispute.amount, p_state: dispute.state, p_created: dispute.created.toISOString(),
        p_successful_refunds: refunds ? refunds.reduce((sum, r) => sum + r.amount, 0) : null,
      }));
      // The dispute step books any refund it finds on the day of the dispute. The list puts each on its own day.
      if (refunds) await checked(db.rpc("record_payment_refunds", { p_invoice: dispute.invoiceId, p_payment_intent: dispute.paymentIntentId ?? dispute.chargeId, p_refunds: refunds }));
      await linkPayment(dispute.invoiceId, dispute.paymentIntentId);
    },
    async getCharge(id) {
      const charge = await stripe().charges.retrieve(id);
      const shape = charge as any;
      return { invoiceId: typeof shape.invoice === "string" ? shape.invoice : shape.invoice?.id ?? null, paymentIntentId: typeof shape.payment_intent === "string" ? shape.payment_intent : shape.payment_intent?.id ?? null, amount: charge.amount };
    },
    async recordAddon(userId, kind, paymentIntentId, amountCents, dueOn) {
      return !!await checked(db.rpc("record_review_purchase", {
        p_user: userId, p_kind: kind, p_payment_intent: paymentIntentId, p_amount: amountCents, p_due: dueOn.toISOString().slice(0, 10),
      }));
    },
    businessDaysFrom,
    async notify(userId, notice) {
      await notifyMember(db, userId, notice);
      if (notice.kind === "plan_ended") await track("plan_ended", userId, { was_founding: notice.wasFounding });
      if (notice.kind === "addon_purchased") await track("addon_purchased", userId, { addon: notice.addon });
    },
    async log(action, details) {
      await checked(db.from("audit_log").insert({ action, resource_type: "billing", details }));
      // Money that needs a person: a member charged for two plans, where refunding one automatically was not safe.
      if (action === "overlapping_subscriptions_detected")
        reportError(new Error("A member has more than one running subscription"), "billing", { action, userId: String(details.userId ?? "") });
      // And a refund we promised that Stripe could not pay out (finding 2).
      if (action === "duplicate_refund_failed")
        reportError(new Error("The refund of a canceled duplicate payment failed"), "billing", { action, userId: String(details.userId ?? "") });
      if (action === "plan_purchased") await track("plan_upgraded", String(details.userId ?? "") || null, { tier: details.tier, period: details.period, founding: details.founding });
    },
  };
}
