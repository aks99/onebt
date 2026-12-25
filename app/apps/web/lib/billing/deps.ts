import { track } from "@/lib/analytics/server";
import Stripe from "stripe";
import { supabaseAdmin } from "@/lib/supabase/admin";
import { notifyMember } from "@/lib/email/notify";
import { reportError } from "@/lib/errors/report";
import { idOf, businessDaysFrom, pausedUntilOf, isHeldSubscriptionStatus, HELD_SUBSCRIPTION_STATUSES, OVERLAP_REFUND_PENDING, OVERLAP_REFUNDED, type BillingDeps, type DuplicateRefundLookup, type DuplicateRefundRecord, type OverlappingSubscription, type RefundOutcome, type RefundPart, type SubscriptionMirror, type RefreshedSubscription, type Period, type Tier } from "./webhook";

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

// A price that was replaced still belongs to the members who bought it, and Stripe keeps sending its id with every renewal.
// STRIPE_PRICE_<NAME>_PREVIOUS lists the old ids, separated by commas. An id whose amount was different carries it in
// cents: "price_old:1900". Old prices are recognised here and never sold.
export function priceToPlan(priceId: string): ReturnType<BillingDeps["priceToPlan"]> {
  if (!priceId) return null;
  const describe = (meta: (typeof PRICE_ENV)[string], amountCents: number) => meta.addon ? { addon: meta.addon, amountCents } : { tier: meta.tier!, period: meta.period!, amountCents };
  for (const [envKey, meta] of Object.entries(PRICE_ENV)) if (process.env[envKey] === priceId) return describe(meta, meta.amountCents);
  for (const [envKey, meta] of Object.entries(PRICE_ENV)) {
    for (const entry of (process.env[`${envKey}_PREVIOUS`] ?? "").split(",")) {
      const [id, amount] = entry.trim().split(":");
      if (id === priceId) return describe(meta, /^\d+$/.test(amount ?? "") ? Number(amount) : meta.amountCents);
    }
  }
  return null;
}

// What is wrong with a Stripe price compared with what the site says it sells. Null when it matches.
export function priceProblem(price: Pick<Stripe.Price, "active" | "currency" | "unit_amount" | "recurring">, meta: (typeof PRICE_ENV)[string]): string | null {
  if (!price.active) return "is archived in Stripe";
  if (price.currency !== "usd") return `is in ${price.currency.toUpperCase()}, not USD`;
  if (price.unit_amount !== meta.amountCents) return `charges ${price.unit_amount ?? "no fixed amount"} cents, not ${meta.amountCents}`;
  const months = meta.addon ? 0 : { monthly: 1, six_month: 6, twelve_month: 12 }[meta.period!];
  const r = price.recurring;
  const actual = !r ? 0 : r.interval === "month" ? r.interval_count : r.interval === "year" ? r.interval_count * 12 : -1;
  if (actual !== months) return months ? `does not renew every ${months === 1 ? "month" : `${months} months`}` : "is a subscription, not a single payment";
  return null;
}

// Prices already found right by this server, so the check costs one call to Stripe and not one per checkout.
const verified = new Set<string>();

// Stops a checkout whose price is not the one the page promised (a wrong id pasted into the settings). Only a clear
// answer stops it: when Stripe cannot be asked, creating the session fails on its own or is right.
export async function verifyPrice(priceId: string): Promise<void> {
  if (verified.has(priceId)) return;
  const meta = Object.entries(PRICE_ENV).find(([envKey]) => process.env[envKey] === priceId);
  if (!meta) return;
  let price: Stripe.Price;
  try { price = await stripe().prices.retrieve(priceId, {}, { timeout: 8_000, maxNetworkRetries: 0 }); } catch { return; }
  const problem = priceProblem(price, meta[1]);
  if (problem) throw new Error(`${meta[0]} ${problem}`);
  verified.add(priceId);
}

// The same check over every price setting, for the admin billing page.
export async function priceSettingProblems(): Promise<{ name: string; problem: string }[]> {
  const found = await Promise.all(Object.entries(PRICE_ENV).map(async ([name, meta]) => {
    const id = process.env[name];
    if (!id) return { name, problem: "is not set" };
    try { const problem = priceProblem(await stripe().prices.retrieve(id, {}, { timeout: 8_000, maxNetworkRetries: 0 }), meta); return problem ? { name, problem } : null; }
    catch (e) { return { name, problem: (e as { code?: string })?.code === "resource_missing" ? "is not a price in this Stripe account" : "could not be checked with Stripe just now" }; }
  }));
  return found.filter((p) => p !== null);
}

export function priceIdFor(tier: Tier, period: Period): string {
  const key = tier === "regular" ? "STRIPE_PRICE_REGULAR_MONTHLY" : `STRIPE_PRICE_FOUNDING_${period.toUpperCase()}`;
  const id = process.env[key];
  if (!id) throw new Error(`Missing ${key}`);
  return id;
}

// A subscription as Stripe reports it, in the shape the database stores. observedAt is when the reading began.
// Null when its price is not one of the plans.
export function mirrorOf(sub: Stripe.Subscription, userId: string, founding: boolean | null, observedAt: string): SubscriptionMirror | null {
  const item = sub.items?.data?.[0];
  const info = item?.price?.id ? priceToPlan(item.price.id) : null;
  if (!info || "addon" in info) return null;
  const end = item?.current_period_end ?? (sub as { current_period_end?: number }).current_period_end;
  const isFounding = founding ?? info.tier === "founding";
  const iso = (seconds: number | null | undefined) => seconds ? new Date(seconds * 1000).toISOString() : null;
  return {
    id: sub.id, user_id: userId, stripe_customer_id: idOf(sub.customer)!, status: sub.status,
    plan: isFounding ? "founding" : "regular", billing_period: info.period, founding_price: isFounding,
    price_id: item.price.id, amount_cents: info.amountCents, current_period_end: iso(end),
    cancel_at: iso(sub.cancel_at), canceled_at: iso(sub.canceled_at), last_event_created: null, observed_at: observedAt,
    paused_until: pausedUntilOf(sub.pause_collection),
  };
}
// The stored identity of a subscription with Stripe's present state on it, for a price that is not in the price map.
function stripeStateOnto(event: SubscriptionMirror, sub: Stripe.Subscription, observedAt: string): SubscriptionMirror {
  const end = sub.items?.data?.[0]?.current_period_end ?? (sub as { current_period_end?: number }).current_period_end;
  const iso = (seconds: number | null | undefined) => seconds ? new Date(seconds * 1000).toISOString() : null;
  return { ...event, status: sub.status, current_period_end: iso(end) ?? event.current_period_end, cancel_at: iso(sub.cancel_at), canceled_at: iso(sub.canceled_at),
    paused_until: pausedUntilOf(sub.pause_collection), observed_at: observedAt };
}
export async function readStripeSubscription(id: string, userId: string, founding: boolean | null): Promise<SubscriptionMirror | null> {
  const observedAt = new Date().toISOString();
  const sub = await stripe().subscriptions.retrieve(id);
  const mirror = mirrorOf(sub, userId, founding, observedAt);
  return mirror && { ...mirror, id };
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
// Loop 3, Medium 7. The list is read before the database lock is taken, so two readings of one payment can reach the
// database in either order. Each carries the moment its reading began, and the database drops one that is older than
// the reading it has already booked.
async function successfulChargeRefunds(chargeId: string): Promise<{ listedAt: string; refunds: DatedRefund[] }> {
  const listedAt = new Date().toISOString();
  const refunds: Stripe.Refund[] = [];
  for await (const refund of stripe().refunds.list({ charge: chargeId, limit: 100 })) refunds.push(refund);
  return { listedAt, refunds: datedRefunds(refunds) };
}

// Finding 2. Asks Stripe for the refund of a retired payment and reports how far it has got. Stripe's own list of
// refunds is read first, because a repeated request is answered with the reply given the first time.
// Loop 3, High 3. "Returned" is a sum, not one refund: for every payment that paid for the duplicate (an invoice can
// have several), the succeeded refunds must add up to what that payment took. Per payment:
//   * the succeeded refunds cover it: done;
//   * one is on its way: no second refund is asked for, whatever its size. When it succeeds the sum is taken again;
//   * earlier attempts failed: a new refund is asked for under a new key, at most MAX_REFUND_ATTEMPTS in all.
//     After that the payment has failed and a person takes over;
//   * otherwise a refund is asked for. Without an amount Stripe refunds all that is left of the payment, so the
//     request is the same whether or not a part has gone back already. Its own amount is then added to the sum.
// Over all payments: "failed" if any failed, else "pending" if any is on its way or still short, else "succeeded".
// The refund named in the answer is the one that decides it (newest first), with the time Stripe created it.
// Each refund carries the session it is for, so its later events find the reservation again.
// Loop 3b, Medium 4. When more than one payment paid, the answer also says where each payment stands (`parts`), by
// the same three states and naming that payment's own deciding refund. The refunds of one payment are attempts made
// one after another; those of two payments are not, so the database keeps and orders them payment by payment. The
// last failed attempt on one payment is then never taken for old news because another payment's refund is newer.
export const MAX_REFUND_ATTEMPTS = 3;
export interface RefundRow { id: string; status: string | null; amount: number; created?: number | null }
export interface RefundApi {
  list(paymentId: string): Promise<RefundRow[]>;
  create(paymentId: string, idempotencyKey: string, metadata: Record<string, string>): Promise<RefundRow>;
}
// A payment that paid for the duplicate (a payment intent, or a charge) and what it took. amountPaid null: not
// known, and then only Stripe saying that nothing is left to refund counts as covered.
export interface PaidPayment { id: string; amountPaid: number | null }
const failedRefund = (status: string | null) => status === "failed" || status === "canceled";
const waitingRefund = (status: string | null) => status === "pending" || status === "requires_action";
const newestFirst = (a: RefundRow, b: RefundRow) => (b.created ?? 0) - (a.created ?? 0);
export async function settleDuplicateRefund(api: RefundApi, c: { sessionId: string; payments: readonly PaidPayment[] }): Promise<RefundOutcome> {
  const succeeded: RefundRow[] = []; const waiting: RefundRow[] = []; const failed: RefundRow[] = [];
  const parts: RefundPart[] = [];
  let short = false;
  // The newest of the rows decides, for the whole and for one payment alike.
  const named = (rows: readonly RefundRow[]) => {
    const row = [...rows].sort(newestFirst)[0];
    return { refundId: row?.id ?? null, ...(row?.created ? { refundCreated: new Date(row.created * 1000) } : {}) };
  };
  for (const payment of c.payments) {
    const part = (status: RefundPart["status"], rows: readonly RefundRow[]) => { parts.push({ paymentId: payment.id, status, ...named(rows) }); };
    let refunds = await api.list(payment.id);
    const done = () => refunds.filter((r) => r.status === "succeeded");
    const returned = () => done().reduce((sum, r) => sum + r.amount, 0);
    const covered = () => payment.amountPaid !== null && returned() >= payment.amountPaid;
    const pending = refunds.filter((r) => waitingRefund(r.status));
    const attempts = refunds.filter((r) => failedRefund(r.status));
    if (!covered() && !pending.length) {
      if (attempts.length >= MAX_REFUND_ATTEMPTS) { failed.push(...attempts); part("failed", attempts); continue; }
      const key = `duplicate-checkout-refund:${c.sessionId}${c.payments.length > 1 ? `:${payment.id}` : ""}${attempts.length ? `:retry-${attempts.length}` : ""}`;
      try {
        const made = await api.create(payment.id, key, { refund_for: c.sessionId });
        // A repeated request is answered with the first reply: the list read just now is the newer word on it.
        if (!refunds.some((r) => r.id === made.id)) refunds = [made, ...refunds];
        const now = refunds.find((r) => r.id === made.id)!;
        if (failedRefund(now.status)) { failed.push(now); part("failed", [now]); continue; }
        if (now.status !== "succeeded") { waiting.push(now); part("pending", [now]); continue; }
      } catch (e) {
        if ((e as { code?: string })?.code !== "charge_already_refunded") throw e;
        // Nothing is left to refund: Stripe says the whole payment has already gone back.
        refunds = await api.list(payment.id);
        succeeded.push(...done());
        part("succeeded", done());
        continue;
      }
    }
    succeeded.push(...done());
    waiting.push(...pending);
    // Still short with nothing on its way: the refund just made was smaller than what the payment took.
    const stillShort = !pending.length && payment.amountPaid !== null && !covered();
    if (stillShort) short = true;
    part(pending.length || stillShort ? "pending" : "succeeded", pending.length ? pending : done());
  }
  const answer = (status: RefundOutcome["status"], rows: RefundRow[]): RefundOutcome =>
    ({ status, ...named(rows), ...(c.payments.length > 1 ? { parts } : {}) });
  if (failed.length) return answer("failed", failed);
  if (waiting.length) return answer("pending", waiting);
  return answer(short ? "pending" : "succeeded", succeeded);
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
  // Every subscription of the member that carries a duplicate mark, on whichever reservation row it is.
  async function retiredSubscriptions(userId: string) {
    const duplicates = await checked(db.from("founding_seat_reservations").select("subscription_id").eq("user_id", userId).eq("resolution", "duplicate").not("subscription_id", "is", null));
    return new Set((duplicates ?? []).map((r) => r.subscription_id as string));
  }
  // The member's stored subscriptions that still hold a plan, newest period first, leaving out `except` and
  // every subscription retired as a duplicate.
  async function otherHeldSubscriptions(userId: string, except: string, retired?: Set<string>) {
    const skip = new Set([except, ...(retired ?? await retiredSubscriptions(userId))]);
    const mirrors = await checked(db.from("subscriptions").select("id, founding_price").eq("user_id", userId).in("status", [...HELD_SUBSCRIPTION_STATUSES]).order("current_period_end", { ascending: false }));
    return (mirrors ?? []).filter((m) => !skip.has(m.id as string));
  }
  // Loop 3, High 3. Everything that was paid for a duplicate: every paid payment of its invoice with what it took.
  // The invoice is the one given, or the one the given payment intent paid. Without an invoice the payment intent
  // stands alone, for the amount the checkout charged.
  async function paymentsOfDuplicate(c: { sessionId: string; invoiceId: string | null; paymentIntentId: string | null; amountTotal: number }): Promise<PaidPayment[]> {
    const invoiceId = c.invoiceId ?? (c.paymentIntentId
      ? (await loadInvoicePayments({ payment: { type: "payment_intent", payment_intent: c.paymentIntentId } }))[0]?.invoice_id ?? null : null);
    const paid = invoiceId ? await loadInvoicePayments({ invoice: invoiceId }) : [];
    if (!paid.length) return c.paymentIntentId ? [{ id: c.paymentIntentId, amountPaid: c.amountTotal > 0 ? c.amountTotal : null }] : [];
    const found = paid.reduce((sum, p) => sum + p.amount_paid_cents, 0);
    // Part of what was charged is not among the invoice's paid payments (yet). Refunding the part that is would
    // be reported as the whole, so nothing is done and the event is retried.
    if (found < c.amountTotal) throw new Error(`Duplicate checkout ${c.sessionId}: payments found cover ${found} of ${c.amountTotal}; not refunding yet`);
    return paid.map((p) => ({ id: p.payment_id, amountPaid: p.amount_paid_cents }));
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
      const sub = c.subscriptionId ? await s.subscriptions.retrieve(c.subscriptionId) : null;
      const running = !!sub && sub.status !== "canceled" && sub.status !== "incomplete_expired";
      // Loop 3, High 2. The money first: what was paid is looked up and its refund settled before anything is
      // canceled. No payment found throws, and a refund that is pending or failed leaves the subscription running.
      const payments = await paymentsOfDuplicate(c);
      if (!payments.length && c.amountTotal > 0) throw new Error(`Duplicate checkout ${c.sessionId}: no payment found to refund yet`);
      // Loop 3b, Medium 2. The subscription is marked at Stripe only now, when its payments are known and the
      // refund or the cancellation is about to be asked for. Marked before that, a lookup that threw left the mark
      // on a subscription nothing had been done about; if its retirement was then taken back, every later event of
      // the member's one running subscription was ignored. The database knows the subscription as a duplicate from
      // the moment it is retired, so its events are recognised without the mark in the meantime. The mark takes
      // nothing from the member, and comes before the refund so the events that follow it carry it.
      if (running && sub.metadata?.duplicate_checkout !== "1") await s.subscriptions.update(c.subscriptionId!, { metadata: { duplicate_checkout: "1" } });
      let outcome: RefundOutcome;
      if (!payments.length) {
        outcome = { status: "none", refundId: null };
      } else {
        const refundOf = (paymentId: string) => paymentId.startsWith("pi_") ? { payment_intent: paymentId } : { charge: paymentId };
        outcome = await settleDuplicateRefund({
          async list(paymentId) {
            const found: Stripe.Refund[] = [];
            for await (const refund of s.refunds.list({ ...refundOf(paymentId), limit: 100 })) found.push(refund);
            return found;
          },
          create: (paymentId, idempotencyKey, metadata) => s.refunds.create({ ...refundOf(paymentId), reason: "duplicate", metadata }, { idempotencyKey }),
        }, { sessionId: c.sessionId, payments });
      }
      // Only now, with the payment verified as returned in full (or nothing charged). Already canceled: nothing to do.
      if (running && (outcome.status === "succeeded" || outcome.status === "none")) await s.subscriptions.cancel(c.subscriptionId!, { invoice_now: false, prorate: false });
      return outcome;
    },
    async recordDuplicateRefund(c) {
      // Loop 3b, Medium 4. Each piece of news names the payment its refund is of. A settlement that read several
      // payments sends one piece per payment, and the database records them in one step.
      const news = c.parts?.length
        ? c.parts.map((p) => ({ refund: p.refundId, status: p.status, created: p.refundCreated?.toISOString() ?? null, payment: p.paymentId }))
        : [{ refund: c.refundId, status: c.status, created: c.refundCreated?.toISOString() ?? null, payment: c.paymentId ?? null }];
      const row = await checked(db.rpc("note_duplicate_refund", { p_session: c.sessionId, p_news: news, p_claim: c.claim ?? null })) as
        { session?: string; user_id?: string; subscription_id?: string | null; refund_reason?: string | null; refund_status?: DuplicateRefundRecord["refundStatus"]; announce?: boolean; reopened?: boolean } | null;
      if (!row?.user_id || !row.session) return null;
      const record: DuplicateRefundRecord = { sessionId: row.session, userId: row.user_id, subscriptionId: row.subscription_id ?? null, reason: row.refund_reason ?? null,
        announce: !!row.announce, reopened: !!row.reopened, refundStatus: row.refund_status ?? null };
      return record;
    },
    async findDuplicateRefund({ sessionId, refundId }) {
      // The same row record_duplicate_refund would find: by its session, else by the refund on record.
      if (!sessionId && !refundId) return null;
      const base = db.from("founding_seat_reservations").select("checkout_session_id, user_id, subscription_id, refund_reason, refund_status, refund_told_at").eq("resolution", "duplicate");
      const rows = await checked((sessionId ? base.eq("checkout_session_id", sessionId) : base.eq("refund_id", refundId!))
        .order("resolved_at", { ascending: false, nullsFirst: false }).order("checkout_session_id", { ascending: true }).limit(1));
      const row = rows?.[0];
      if (!row) return null;
      const found: DuplicateRefundLookup = { sessionId: row.checkout_session_id as string, userId: row.user_id as string, subscriptionId: (row.subscription_id as string | null) ?? null, reason: (row.refund_reason as string | null) ?? null,
        settled: row.refund_status === "succeeded" && (!!row.refund_told_at || row.refund_reason === OVERLAP_REFUNDED) };
      return found;
    },
    async confirmRefundAnnounced(sessionId) { await checked(db.rpc("confirm_duplicate_refund_told", { p_session: sessionId })); },
    async isDuplicateSubscription(subscriptionId) {
      const rows = await checked(db.from("founding_seat_reservations").select("checkout_session_id").eq("subscription_id", subscriptionId).eq("resolution", "duplicate").limit(1));
      return !!rows?.length;
    },
    async getPlanSubscription(userId, duplicateSubscriptionId) {
      // The kept checkout is the member's latest paid one. Rows paid before 0024 carry no subscription id;
      // then the stored copy of the member's other active subscription names it.
      // Loop 3, Medium 1. A paid checkout whose subscription has since been retired on another row (an overlap mark)
      // is not the kept one: it is passed over, so a later paid checkout, or the fallback below, can name the
      // subscription that really is kept.
      const retired = await retiredSubscriptions(userId);
      const paid = await checked(db.from("founding_seat_reservations").select("subscription_id, claimed_tier").eq("user_id", userId).eq("resolution", "paid")
        .not("subscription_id", "is", null).neq("subscription_id", duplicateSubscriptionId).order("created_at", { ascending: false }).order("checkout_session_id", { ascending: false }));
      const latest = (paid ?? []).find((r) => !retired.has(r.subscription_id as string));
      let id = (latest?.subscription_id as string | undefined) ?? null;
      let founding: boolean | null = latest ? latest.claimed_tier === "founding" : null;
      if (!id) {
        const mirror = (await otherHeldSubscriptions(userId, duplicateSubscriptionId, retired))[0];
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
      // Retired on an earlier delivery of an event, with the refund still to confirm. Loop 3, High 5: one written
      // down as refunded whose refund is pending or failed is owed all the same.
      const owed = await checked(db.from("founding_seat_reservations").select("subscription_id").eq("user_id", userId)
        .eq("resolution", "duplicate").not("subscription_id", "is", null)
        .or(`refund_reason.eq.${OVERLAP_REFUND_PENDING},and(refund_reason.eq.${OVERLAP_REFUNDED},refund_status.in.(pending,failed))`));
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
          ended: sub.status === "canceled" || sub.status === "incomplete_expired",
        });
      }
      return found;
    },
    async markSubscriptionDuplicate(userId, subscriptionId, reason) {
      return !!await checked(db.rpc("mark_subscription_duplicate", { p_user: userId, p_subscription: subscriptionId, p_reason: reason }));
    },
    async releaseSubscriptionDuplicate(userId, subscriptionId, kept) {
      const s = stripe();
      const observedAt = new Date().toISOString();
      const sub = await s.subscriptions.retrieve(subscriptionId);
      // Loop 3b, Medium 2. The mark at Stripe goes first. If the step after it fails, the event is delivered again
      // and finds the subscription still retired here, so this runs again; the other order could leave the mark on
      // a subscription that is no longer retired, with nothing left to bring the event back to it. A subscription
      // that turns out to stay retired (a refund is on record) is still known as a duplicate by the database, and
      // is marked again when its refund is next settled. One that Stripe has ended in the meantime sends no more
      // events that could be ignored, and is left alone.
      const ended = sub.status === "canceled" || sub.status === "incomplete_expired";
      if (!ended && sub.metadata?.duplicate_checkout) await s.subscriptions.update(subscriptionId, { metadata: { duplicate_checkout: "" } });
      // Loop 3b, Medium 1. The subscription as Stripe reports it now goes with the request, and the kept one that
      // has ended: the database stores both, takes the mark back and puts the member's plan back in one step.
      const stored = await checked(db.from("subscriptions").select("founding_price").eq("id", subscriptionId).eq("user_id", userId).maybeSingle());
      const current = mirrorOf(sub, userId, stored ? !!stored.founding_price : null, observedAt);
      const row = await checked(db.rpc("release_subscription_duplicate", {
        p_user: userId, p_subscription: subscriptionId, p_current: current && { ...current, id: subscriptionId }, p_kept: kept ?? null,
      })) as { released?: boolean; restored?: boolean } | null;
      return { released: !!row?.released, planRestored: !!row?.restored };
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
      // A1-H1. A six- or twelve-month plan also brings its latest invoice, so a void nobody reported is seen.
      const observedAt = new Date().toISOString();
      const withInvoice = event.billing_period !== "monthly";
      const sub = withInvoice ? await stripe().subscriptions.retrieve(event.id, { expand: ["latest_invoice"] }) : await stripe().subscriptions.retrieve(event.id);
      // A1-H3. A subscription whose price is not known keeps the plan it was stored with and takes Stripe's state.
      const read = mirrorOf(sub, event.user_id, event.founding_price, observedAt)
        ?? (event.price_id && !priceToPlan(event.price_id) ? stripeStateOnto(event, sub, observedAt) : null);
      if (!read) throw new Error(`Could not read subscription ${event.id}`);
      const invoice = withInvoice && sub.latest_invoice && typeof sub.latest_invoice === "object" ? sub.latest_invoice as unknown as Record<string, any> : null;
      const current: RefreshedSubscription = { ...read, id: event.id, last_event_created: event.last_event_created };
      if (invoice) current.latest_invoice = invoice;
      return current;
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
    async noteUnmatchedCheckout(c) {
      const news = !!await checked(db.rpc("note_unmatched_checkout", { p_checkout: {
        id: c.id, kind: c.kind, user_id: c.userId, event_id: c.eventId, price_id: c.priceId, amount_cents: c.amountCents,
        subscription_id: c.subscriptionId, payment_intent_id: c.paymentIntentId } }));
      if (news) reportError(new Error("A paid checkout has a price the app does not know"), "billing", { action: "unmatched_checkout", kind: c.kind, id: c.id });
      return news;
    },
    async resolveUnmatchedCheckout(id) { await checked(db.rpc("resolve_unmatched_checkout", { p_id: id })); },
    async recordRefund(charge) {
      if (charge.chargeId) {
        // Each refund with its own date (finding 13): the charge's whole list replaces what was booked for it,
        // unless a newer reading of the list is booked already (Loop 3, Medium 7).
        const listed = await successfulChargeRefunds(charge.chargeId);
        await checked(db.rpc("record_payment_refunds", {
          p_invoice: charge.invoiceId, p_payment_intent: charge.paymentIntentId ?? charge.chargeId,
          p_refunds: listed.refunds, p_listed_at: listed.listedAt,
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
      const listed = dispute.state === "restored" && dispute.chargeId ? await successfulChargeRefunds(dispute.chargeId) : null;
      const refunds = listed?.refunds ?? null;
      await checked(db.rpc("record_payment_dispute", {
        p_id: dispute.id, p_invoice: dispute.invoiceId, p_payment: dispute.paymentIntentId ?? dispute.chargeId,
        p_amount: dispute.amount, p_state: dispute.state, p_created: dispute.created.toISOString(),
        p_successful_refunds: refunds ? refunds.reduce((sum, r) => sum + r.amount, 0) : null,
      }));
      // The dispute step books any refund it finds on the day of the dispute. The list puts each on its own day.
      if (listed) await checked(db.rpc("record_payment_refunds", { p_invoice: dispute.invoiceId, p_payment_intent: dispute.paymentIntentId ?? dispute.chargeId, p_refunds: listed.refunds, p_listed_at: listed.listedAt }));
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
