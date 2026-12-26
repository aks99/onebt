// Stripe webhook handling as a pure function over an injected data layer, so it is unit-tested
// without Stripe or a database. Blueprint v1.7 Sections 10.2, 10.6, 10.10, 12.10.
//
// Rules enforced here:
//  * every event is applied once (stripe_events), a duplicate delivery changes nothing;
//  * an older event never overrides a newer subscription state;
//  * the 31st founding checkout is charged regular (the seat was decided at checkout creation);
//  * a paid founding checkout turns the member's hold into a sold seat, once;
//  * an expired or abandoned checkout gives back only its own hold, never a newer checkout's;
//  * a member pays for one plan: if a second checkout of the same member is paid while the first
//    existed, its subscription is canceled and its payment refunded, and it changes nothing else.
//    Its subscription events can arrive before the checkout is known to be a duplicate; whatever they
//    wrote is then undone and the plan is put back to what the member's paid subscription says;
//  * a lapse of more than 30 days loses the founding price (10.10);
//  * a subscription that ends lapses the plan and emails the member once, however many events repeat it;
//  * an add-on purchase books a review. Its five business days run from the day the member submits what
//    is to be read, so the purchase email names no date (ASTRA-29, decision D3);
//  * a founding payment that arrives after its seat was sold to someone else is not applied: the
//    subscription is canceled, the payment refunded and the member told (ASTRA-4, decision D2);
//  * a member Stripe is charging for two plans at once, however that came about, keeps one: a second
//    subscription that is new is canceled and refunded, an old one is reported for a person to look at (ASTRA-3);
//  * invoice tax is the sum of every tax amount on the invoice (ASTRA-28);
//  * which of two running subscriptions is retired is decided in the database under the member's lock, so two
//    handlers can never retire one each (Codex audit, finding 1);
//  * a refund counts as made only when Stripe reports it succeeded. While it is pending nothing is announced and
//    the refund stays on record as owed; one that fails later is reopened and reported (finding 2).
//
// Loop 3 (Codex recheck of the above):
//  * an overlapping subscription is canceled only while Stripe, asked again after the mark, still reports the
//    kept subscription as running. Otherwise the retirement is taken back and nothing is canceled (High 1);
//  * a duplicate subscription is canceled after its payment is verified as returned, not before (High 2);
//  * "returned" means the succeeded refunds add up to everything that was paid, over every payment of the
//    invoice. The event of one refund succeeding only makes Stripe be asked for the whole picture (High 3);
//  * "the member was told" is stored after the audit entry and the notice, so a delivery that fails in between
//    announces again when it is repeated (Medium 2).
//
// Loop 3b (recheck of Loop 3):
//  * taking a retirement back also puts the member's plan back from the subscription that goes on, in the same
//    database step: the plan may have lapsed while that subscription was marked (Medium 1);
//  * the mark Stripe carries on a duplicate subscription is removed when its retirement is taken back, so its later
//    events are not ignored (Medium 2);
//  * the state of a refund is kept per payment. An invoice paid by several payments is refunded payment by payment,
//    and a refund that failed for good on one of them is recorded whatever the others are doing (Medium 4).
//
// Fable 5.2 audit (migration 0037):
//  * a delayed payment that fails after its checkout completed is settled like an expired checkout: the seat hold goes
//    back and the member can start again (M6);
//  * a pause on the subscription (pause_collection) is mirrored, so member access follows it, and no other event of
//    the subscription ends it here (M5).

export type Period = "monthly" | "six_month" | "twelve_month";
export type Tier = "founding" | "regular";

export interface SubscriptionMirror {
  id: string; user_id: string; stripe_customer_id: string; status: string; plan: Tier; billing_period: Period;
  founding_price: boolean; price_id: string; amount_cents: number; current_period_end: string | null;
  cancel_at: string | null; canceled_at: string | null; last_event_created: string | null; observed_at?: string;
  paused_until?: string | null;          // when the pause Stripe reports ends; null when it is not paused
}

// A refreshed reading of a subscription. For a six- or twelve-month plan it also carries the subscription's latest
// invoice, so a void that was never reported can still be recorded. The webhook strips it before the mirror is stored.
export type RefreshedSubscription = SubscriptionMirror & { latest_invoice?: Record<string, any> | null };

// A1-H1, A1-H2. The period an invoice pays for is the one on its subscription line. The invoice's own period_start
// and period_end look back (they are the window the usage was billed for), so they are never used.
export function invoiceCoverage(invoice: { lines?: { data?: unknown } | null }): { period_start: string | null; period_end: string | null } {
  const lines = Array.isArray(invoice?.lines?.data) ? invoice.lines!.data as Record<string, any>[] : [];
  const subscriptionLines = lines.filter((l) => l && (l.parent?.type === "subscription_item_details" || l.type === "subscription") && Number(l.period?.end) > 0);
  const isProration = (l: Record<string, any>) => !!(l.parent?.subscription_item_details?.proration ?? l.proration);
  const regular = subscriptionLines.filter((l) => !isProration(l));
  const pool = regular.length ? regular : subscriptionLines;
  if (!pool.length) return { period_start: null, period_end: null };
  const last = pool.reduce((a, b) => (Number(b.period.end) > Number(a.period.end) ? b : a));
  const iso = (s: unknown) => Number(s) > 0 ? new Date(Number(s) * 1000).toISOString() : null;
  return { period_start: iso(last.period.start), period_end: iso(last.period.end) };
}

// M5. The end of a subscription's pause as Stripe reports it. A pause set without an end (only a person in the Stripe
// dashboard can do that) lasts until it is taken off, which the database holds as a date far away.
export const PAUSED_WITHOUT_END = "9999-12-31T00:00:00.000Z";
export function pausedUntilOf(pause: { resumes_at?: number | null } | null | undefined): string | null {
  if (!pause || typeof pause !== "object") return null;
  return pause.resumes_at ? new Date(pause.resumes_at * 1000).toISOString() : PAUSED_WITHOUT_END;
}

export interface BillingDeps {
  // idempotency
  claimEvent(id: string, type: string, created: Date): Promise<boolean>;
  eventState?(id: string): Promise<"processing" | "done" | null>;
  releaseEvent(id: string): Promise<void>;
  completeEvent(id: string): Promise<void>;
  // lookups
  priceToPlan(priceId: string): { tier: Tier; period: Period; amountCents: number } | { addon: "application_review" | "script_review"; amountCents: number } | null;
  findReservation(checkoutSessionId: string): Promise<{ user_id: string; claimed_tier: Tier; resolution: string | null } | null>;
  resolveReservation(checkoutSessionId: string, resolution: "expired"): Promise<void>;
  // Decides, atomically per member, whether a paid plan checkout is the member's plan ("paid") or a second
  // payment beside another paid checkout ("duplicate"), or a founding payment whose seat was sold to someone
  // else before it arrived ("over_capacity"). The same session always gets the same answer.
  settlePlanCheckout(c: { userId: string; sessionId: string; sessionCreated: Date; tier: Tier; subscriptionId: string | null }): Promise<CheckoutVerdict>;
  // Asks Stripe to refund everything that was paid for the duplicate, and cancels its subscription once that is
  // verified (High 2): the subscription is canceled only on "succeeded" (the succeeded refunds cover all that was
  // paid) or "none" (nothing was charged). While the refund is pending or failed, or when no payment is found
  // (which throws, so the event is retried), the subscription is left running. Safe to repeat.
  refundDuplicateCheckout(c: { sessionId: string; subscriptionId: string | null; invoiceId: string | null; paymentIntentId: string | null; amountTotal: number }): Promise<RefundOutcome>;
  // Keeps the state of that refund on the reservation it belongs to (found by its session, or by the refund's id).
  // Null when the refund is not one of these.
  // refundCreated (when Stripe created the refund) orders the attempts; claim names the event being handled, which
  // is the one event allowed to announce until confirmRefundAnnounced is called.
  // paymentId is the payment the refund is of: attempts are ordered within one payment only (Loop 3b, Medium 4).
  // parts, when given, is the whole picture read from Stripe, one entry per payment, and is what gets recorded.
  recordDuplicateRefund?(c: { sessionId: string | null; refundId: string | null; status: "pending" | "succeeded" | "failed"; refundCreated?: Date | null; claim?: string | null;
    paymentId?: string | null; parts?: readonly RefundPart[] }): Promise<DuplicateRefundRecord | null>;
  // The reservation a refund belongs to, without recording anything. Null when the refund is not one of these.
  findDuplicateRefund?(c: { sessionId: string | null; refundId: string | null }): Promise<DuplicateRefundLookup | null>;
  // Stores that the refund was announced. Called after the audit entry and the member's notice (Medium 2).
  confirmRefundAnnounced?(sessionId: string): Promise<void>;
  isDuplicateSubscription(subscriptionId: string): Promise<boolean>;
  // The kept checkout's subscription, as Stripe currently reports it.
  getPlanSubscription(userId: string, duplicateSubscriptionId: string): Promise<SubscriptionMirror | null>;
  restoreDuplicatePlan(userId: string, duplicateSubscriptionId: string, kept: SubscriptionMirror | null, now: Date): Promise<boolean | null>;
  // For the refunded subscription of an over-capacity founding payment: ends the plan that only it granted.
  // True when a plan was ended, false when there was none to end (or another subscription of the member
  // holds it), null when the subscription is not such a refund.
  endRefundedPlan?(userId: string, refundedSubscriptionId: string, now: Date): Promise<boolean | null>;
  // The member's running subscriptions beyond the one that carries their plan, as Stripe reports them, and
  // any already retired here whose refund is not confirmed yet.
  overlappingSubscriptions?(userId: string): Promise<OverlappingSubscription[]>;
  // Records a subscription as a duplicate to refund, with the reason. The database decides under the member's lock:
  // false when it is not this member's, or when it is no longer a subscription beyond the one that carries the plan
  // (another handler has settled the pair in the meantime).
  // Marking it as refunded is also refused (false) while the refund on record is pending or failed (High 5).
  markSubscriptionDuplicate?(userId: string, subscriptionId: string, reason: OverlapReason): Promise<boolean>;
  // Takes back a retirement nothing has been done about yet (no refund asked for). released is false when it cannot
  // be. Loop 3b: `kept` is the subscription that was to be kept, as just read from Stripe (ended, or null when there
  // is none). In the same database step the member's plan is put back from the released subscription when that one
  // still holds a plan and no other subscription carries it (Medium 1). The mark Stripe carries on the subscription
  // is removed first, so its later events count again (Medium 2).
  releaseSubscriptionDuplicate?(userId: string, subscriptionId: string, kept: SubscriptionMirror | null): Promise<OverlapRelease>;
  closeOtherCheckouts?(userId: string, paidSessionId: string): Promise<void>;
  foundingSeatPaid(userId: string, checkoutSessionId: string): Promise<void>;
  releaseFoundingHold(userId: string, checkoutSessionId: string): Promise<void>;
  getSubscription(id: string): Promise<SubscriptionMirror | null>;
  getCheckoutSubscription(id: string, userId: string, founding: boolean): Promise<SubscriptionMirror | null>;
  refreshSubscription(event: SubscriptionMirror): Promise<RefreshedSubscription>;
  projectSubscription(subscription: SubscriptionMirror): Promise<{ accepted: boolean; lapsed?: boolean; keepFounding?: boolean; anotherActive?: boolean }>;
  applyCheckoutPlan(userId: string, sessionId: string, subscription: SubscriptionMirror): Promise<string | null>;
  // stripe_subscription_id is always the id Stripe names (subscription_id only when the subscription is stored and is not a
  // duplicate). period_start and period_end are the subscription line's period (invoiceCoverage).
  upsertInvoice(inv: { id: string; user_id: string; subscription_id: string | null; stripe_subscription_id: string | null; period_start: string | null; period_end: string | null; payment_intent_id: string | null; amount_paid_cents: number; tax_cents: number; status: string; hosted_invoice_url: string | null; paid_at: Date | null; event_created: Date }): Promise<boolean>;
  // A1-H3. A paid checkout or subscription of ours whose price is not known is written down for the team (true when it is
  // news), and the event is then failed so Stripe sends it again. resolveUnmatchedCheckout is called once it is matched.
  noteUnmatchedCheckout?(c: { id: string; kind: "checkout" | "subscription"; userId: string | null; eventId: string; priceId: string | null; amountCents: number | null; subscriptionId: string | null; paymentIntentId: string | null }): Promise<boolean>;
  resolveUnmatchedCheckout?(id: string): Promise<void>;
  recordRefund(charge: { chargeId?: string; invoiceId: string | null; paymentIntentId: string | null; amountRefunded: number; refundedAt: Date }): Promise<void>;
  recordDispute(dispute: { id: string; chargeId: string | null; invoiceId: string | null; paymentIntentId: string | null;
    amount: number; state: "opened" | "withdrawn" | "lost" | "restored"; created: Date }): Promise<void>;
  getCharge(id: string): Promise<{ invoiceId: string | null; paymentIntentId: string | null; amount: number } | null>;
  recordAddon(userId: string, kind: "application_review" | "script_review", paymentIntentId: string, amountCents: number, dueOn: Date): Promise<boolean>;
  businessDaysFrom(start: Date, n: number): Date;
  // Tells the member by email what happened (plan bought, payment failed, plan ended, review booked). Never throws.
  notify(userId: string, notice: BillingNotice): Promise<void>;
  log(action: string, details: Record<string, unknown>): Promise<void>;
}

export type CheckoutVerdict = "paid" | "duplicate" | "over_capacity";

// How far Stripe has got with a refund. "none": there was no payment to refund.
export type RefundStatus = "succeeded" | "pending" | "failed" | "none";
// One payment's share of a refund: the refund that decides it, and how far that has got.
export interface RefundPart { paymentId: string; status: "succeeded" | "pending" | "failed"; refundId: string | null; refundCreated?: Date | null }
// status, refundId and refundCreated speak for the whole. parts is given when more than one payment paid.
export interface RefundOutcome { status: RefundStatus; refundId: string | null; refundCreated?: Date | null; parts?: readonly RefundPart[] }
// What became of taking a retirement back. planRestored: the member's plan was written from the released subscription.
export interface OverlapRelease { released: boolean; planRestored: boolean }
export interface DuplicateRefundRecord {
  sessionId: string; userId: string; subscriptionId: string | null;
  reason: string | null;       // founding_over_capacity, overlapping_plan, overlapping_plan_refunded, or null for a plain duplicate
  announce: boolean;           // this event is the one to announce a succeeded refund; it confirms once it has
  reopened: boolean;           // true when a refund that was pending or made is now recorded as failed
  refundStatus?: "pending" | "succeeded" | "failed" | null;   // the state on record after this call (it can be ahead of the news)
}
export interface DuplicateRefundLookup {
  sessionId: string; userId: string; subscriptionId: string | null; reason: string | null;
  settled: boolean;            // the refund is on record as succeeded and has been announced: nothing is left to do
}

export interface OverlappingSubscription {
  id: string;
  created: Date | null;                  // when Stripe created it
  metadataUserId: string | null;         // the member our checkout wrote on it; null when it was not made by our checkout
  latestInvoiceId: string | null;
  amountPaidCents: number;               // what that invoice took
  refundPending: boolean;                // already retired here, refund not confirmed
  ended?: boolean;                       // Stripe has already ended it, so there is nothing left to cancel
}

// Stored on the reservation row that retires the subscription. A refund that failed is found again by the first.
export const OVERLAP_REFUND_PENDING = "overlapping_plan";
export const OVERLAP_REFUNDED = "overlapping_plan_refunded";
export type OverlapReason = typeof OVERLAP_REFUND_PENDING | typeof OVERLAP_REFUNDED;

// A second subscription is given back automatically only while it is this new. An older one has been paid
// for knowingly or not for some time, so a person decides.
export const OVERLAP_AUTO_REFUND_MS = 24 * 3600_000;

export type BillingNotice =
  | { kind: "plan_purchased"; founding: boolean; period: Period; periodEnd: string }
  | { kind: "payment_failed" }
  | { kind: "plan_ended"; wasFounding: boolean; keepsFoundingPrice: boolean }
  | { kind: "addon_purchased"; addon: "application_review" | "script_review" }
  | { kind: "founding_seat_unavailable" };

// A minimal shape of the Stripe events we read. Kept narrow on purpose.
export interface StripeEventLike {
  id: string;
  type: string;
  created: number;                       // unix seconds
  data: { object: Record<string, any> };
}

export const idOf = (v: string | { id?: string } | null | undefined): string | null => typeof v === "string" ? v : v?.id ?? null;

// ASTRA-28. An invoice can carry several tax amounts (state, county, city). All of them count. The single
// `tax` field of older API versions is used only when the list is absent or empty.
export function invoiceTaxCents(invoice: { total_taxes?: unknown; tax?: unknown }): number {
  const cents = (v: unknown) => { const n = Number(v ?? 0); return Number.isFinite(n) ? n : 0; };
  const taxes = invoice.total_taxes;
  if (Array.isArray(taxes) && taxes.length) return taxes.reduce((sum: number, t) => sum + cents((t as { amount?: unknown } | null)?.amount), 0);
  return cents(invoice.tax);
}

export async function handleStripeEvent(ev: StripeEventLike, d: BillingDeps): Promise<{ handled: boolean; note: string }> {
  if (!(await d.claimEvent(ev.id, ev.type, new Date(ev.created * 1000)))) {
    const state = await d.eventState?.(ev.id);
    return { handled: false, note: state === "processing" ? "event is already processing" : "duplicate event ignored" };
  }
  try {
    const result = await processClaimedEvent(ev, d);
    await d.completeEvent(ev.id);
    return result;
  } catch (error) {
    await d.releaseEvent(ev.id);
    throw error;
  }
}

async function processClaimedEvent(ev: StripeEventLike, d: BillingDeps): Promise<{ handled: boolean; note: string }> {
  const created = new Date(ev.created * 1000);
  const o = ev.data.object;
  let note = "ignored";

  switch (ev.type) {
    case "checkout.session.completed":
    case "checkout.session.async_payment_succeeded": {
      if (o.payment_status === "unpaid") { note = "checkout payment is not settled"; break; }
      const userId: string | undefined = o.metadata?.user_id ?? o.client_reference_id;
      if (!userId) { note = "no user on session"; break; }
      if (o.mode === "payment") {
        // Add-on purchase ($497 review). The review is due 5 business days after the member submits their
        // material (the submit route sets that date and emails it). The date stored here only fills the
        // column until then, and is not told to the member.
        const priceId: string | undefined = o.metadata?.price_id;
        const info = priceId ? d.priceToPlan(priceId) : null;
        if (info && "addon" in info) {
          const dueOn = d.businessDaysFrom(created, 5);
          const paymentIntentId = idOf(o.payment_intent);
          if (!paymentIntentId) throw new Error(`Add-on checkout ${o.id} has no payment intent`);
          const booked = await d.recordAddon(userId, info.addon, paymentIntentId, Number(o.amount_total ?? info.amountCents), dueOn);
          if (booked) await d.notify(userId, { kind: "addon_purchased", addon: info.addon });
          await resolvedUnmatched(d, o.id);
          note = `addon ${info.addon} recorded`;
        } else {
          // A1-H3. A payment our checkout made, for a price we do not know as an add-on, is failed and not marked done.
          if (priceId || await d.findReservation(o.id)) await failUnmatched(d, { id: o.id, kind: "checkout", userId, eventId: ev.id, priceId: priceId ?? null,
            amountCents: o.amount_total == null ? null : Number(o.amount_total), subscriptionId: idOf(o.subscription), paymentIntentId: idOf(o.payment_intent) });
          note = "payment without a known add-on price";
        }
        break;
      }
      // Subscription checkout: the tier was decided when the seat was claimed at checkout creation.
      const res = await d.findReservation(o.id);
      const priceId: string | undefined = o.metadata?.price_id;
      const info = priceId ? d.priceToPlan(priceId) : null;
      if (!info || "addon" in info) {
        if (priceId || res) await failUnmatched(d, { id: o.id, kind: "checkout", userId, eventId: ev.id, priceId: priceId ?? null,
          amountCents: o.amount_total == null ? null : Number(o.amount_total), subscriptionId: idOf(o.subscription), paymentIntentId: idOf(o.payment_intent) });
        note = "subscription checkout without a known price"; break;
      }
      const tier: Tier = res?.claimed_tier ?? info.tier;
      const founding = tier === "founding";
      const subscriptionId = idOf(o.subscription);
      const verdict = await d.settlePlanCheckout({ userId, sessionId: o.id, sessionCreated: new Date(Number(o.created ?? ev.created) * 1000), tier, subscriptionId });
      await resolvedUnmatched(d, o.id);
      if (verdict === "duplicate" || verdict === "over_capacity") {
        // duplicate: a second checkout was paid for the same member. over_capacity: a founding payment
        // arrived after its seat hold was gone and the last seat was sold to someone else. Either way
        // nothing is applied and no seat is counted; the subscription is canceled and the money goes back.
        // The plan is put right first, so it does not wait on the refund.
        if (subscriptionId) await restorePlanAfterDuplicate(d, userId, subscriptionId, created);
        const refund = await d.refundDuplicateCheckout({ sessionId: o.id, subscriptionId, invoiceId: idOf(o.invoice), paymentIntentId: idOf(o.payment_intent), amountTotal: Number(o.amount_total ?? 0) });
        const money = await noteDuplicateRefund(d, o.id, refund, ev.id);
        if (verdict === "over_capacity") await d.log("founding_seat_over_capacity", { userId, sessionId: o.id, subscriptionId, period: info.period });
        if (!money.confirmed) {
          // Stripe has not returned the money yet, or the refund failed. Nothing is announced as refunded and the
          // subscription is not canceled yet (High 2). The refund's own event finishes this when it succeeds, and a
          // failure is reported for a person.
          await d.log(money.status === "failed" ? "duplicate_refund_failed" : "duplicate_refund_pending", { userId, sessionId: o.id, subscriptionId, refundId: refund.refundId, verdict });
          note = `${verdict === "over_capacity" ? "founding seat no longer available" : "duplicate checkout"}: refund ${money.status === "failed" ? "failed" : "not confirmed yet"}; the subscription is canceled once the payment is returned`;
          break;
        }
        // Last, so the member is told about the refund only once Stripe has confirmed it. "Told" is stored after
        // the telling (Medium 2): if either step throws, the event is delivered again and announces again.
        if (money.announce) {
          if (verdict === "over_capacity") await d.notify(userId, { kind: "founding_seat_unavailable" });
          else await d.log("duplicate_checkout_refunded", { userId, sessionId: o.id, subscriptionId, tier, period: info.period });
          if (money.recorded) await d.confirmRefundAnnounced?.(o.id);
        }
        note = `${verdict === "over_capacity" ? "founding seat no longer available" : "duplicate checkout"}: subscription canceled and payment refunded`;
        break;
      }
      if (!subscriptionId) throw new Error(`Plan checkout ${o.id} has no subscription`);
      const subscription = await d.getCheckoutSubscription(subscriptionId, userId, founding);
      if (!subscription) throw new Error(`Could not read subscription ${subscriptionId} for checkout ${o.id}`);
      if (isHeldSubscriptionStatus(subscription.status) && !subscription.current_period_end) {
        throw new Error(`Subscription ${subscriptionId} has no current period end`);
      }
      const periodEnd = await d.applyCheckoutPlan(userId, o.id, subscription);
      // The seat was counted when the checkout was settled (migration 0033). This is kept for a checkout
      // settled before that, and changes nothing once the seat is counted.
      if (founding && res) await d.foundingSeatPaid(userId, o.id);
      await d.closeOtherCheckouts?.(userId, o.id).catch(() => {});
      await d.log("plan_purchased", { userId, tier, period: info.period, founding });
      if (periodEnd) await d.notify(userId, { kind: "plan_purchased", founding, period: subscription.billing_period, periodEnd });
      note = periodEnd ? `plan applied: ${tier} ${subscription.billing_period}` : "checkout settled without changing the current plan";
      break;
    }
    // M6. The checkout completed with a delayed payment (a bank debit) that has now failed. Stripe reports the session as
    // complete for good, so without this the member's next checkout was refused as "being confirmed" and the founding
    // seat stayed held. Nothing was paid: it ends like a checkout that was never paid.
    case "checkout.session.async_payment_failed":
    case "checkout.session.expired": {
      const res = await d.findReservation(o.id);
      if (res && (!res.resolution || res.resolution === "superseded")) {
        if (res.claimed_tier === "founding") await d.releaseFoundingHold(res.user_id, o.id);
        await d.resolveReservation(o.id, "expired");
        note = ev.type === "checkout.session.expired" ? "reservation expired; hold released" : "delayed payment failed; reservation closed and hold released";
      } else note = "no open reservation";
      break;
    }
    case "customer.subscription.created":
    case "customer.subscription.updated":
    case "customer.subscription.deleted": {
      // The subscription of a refunded duplicate checkout must never grant, extend or end the member's plan.
      if (o.metadata?.duplicate_checkout === "1" || await d.isDuplicateSubscription(o.id)) {
        note = "duplicate checkout subscription ignored";
        // A subscription retired as an overlap whose refund failed reaches this point when Stripe sends its
        // event again. The refund is finished here.
        const owner: string | undefined = o.metadata?.user_id ?? (d.overlappingSubscriptions ? (await d.getSubscription(o.id))?.user_id : undefined);
        if (owner) await resolveOverlappingSubscriptions(d, owner, created, ev.id);
        break;
      }
      const existing = await d.getSubscription(o.id);
      if (existing?.last_event_created && new Date(existing.last_event_created) > created) { note = "older event ignored"; break; }
      const incomingStatus = ev.type === "customer.subscription.deleted" ? "canceled" : String(o.status);
      const item = o.items?.data?.[0];
      let priceId: string = item?.price?.id ?? existing?.price_id ?? "";
      let info = d.priceToPlan(priceId);
      if (!info || "addon" in info) {
        if (ev.type === "customer.subscription.deleted" && existing) {
          // A1-H3. The end of a stored subscription never waits on the price map: the stored plan, period and amount decide.
          priceId = existing.price_id;
          info = { tier: existing.plan, period: existing.billing_period, amountCents: existing.amount_cents };
        } else {
          // Ours when our checkout wrote the member on it or it is stored. Not ours stays an ignored note.
          if (o.metadata?.user_id || existing) await failUnmatched(d, { id: o.id, kind: "subscription", userId: o.metadata?.user_id ?? existing?.user_id ?? null, eventId: ev.id,
            priceId: priceId || null, amountCents: null, subscriptionId: o.id, paymentIntentId: null });
          note = "subscription with unknown price"; break;
        }
      }
      const userId: string = o.metadata?.user_id ?? existing?.user_id;
      if (!userId) { note = "subscription without user"; break; }
      const founding = existing?.founding_price ?? info.tier === "founding";
      const mirror: SubscriptionMirror = {
        id: o.id, user_id: userId, stripe_customer_id: idOf(o.customer) ?? existing?.stripe_customer_id ?? "", status: incomingStatus, plan: founding ? "founding" : "regular",
        billing_period: info.period, founding_price: founding, price_id: priceId, amount_cents: info.amountCents,
        current_period_end: item?.current_period_end ? new Date(item.current_period_end * 1000).toISOString() : o.current_period_end ? new Date(o.current_period_end * 1000).toISOString() : existing?.current_period_end ?? null,
        cancel_at: o.cancel_at ? new Date(o.cancel_at * 1000).toISOString() : null,
        canceled_at: o.canceled_at ? new Date(o.canceled_at * 1000).toISOString() : null,
        paused_until: pausedUntilOf(o.pause_collection),
        last_event_created: created.toISOString(),
      };
      const { latest_invoice: latestInvoice, ...current } = await d.refreshSubscription(mirror);
      // A1-H1. The pause that began and ended unseen leaves its mark on the latest invoice. Without a void event, this
      // reading brings it, and it is recorded before the subscription is projected so the renewal is not handed out.
      if (latestInvoice && current.billing_period !== "monthly" && (latestInvoice.status === "void" || latestInvoice.status === "uncollectible"))
        await recordInvoice(d, latestInvoice, { userId: current.user_id, subscriptionId: current.id, status: latestInvoice.status, paidAt: null, created: new Date(current.observed_at ?? created) });
      const projection = await d.projectSubscription(current);
      await resolvedUnmatched(d, o.id);   // its price is known again
      if (projection.lapsed) await d.notify(userId, {
        kind: "plan_ended", wasFounding: current.founding_price,
        keepsFoundingPrice: current.founding_price && !!projection.keepFounding,
      });
      note = !projection.accepted ? "subscription event ignored; a newer state is already stored"
        : projection.lapsed ? "subscription lapsed"
        : projection.anotherActive ? "ended subscription ignored; another subscription still holds the plan"
        : `subscription ${current.status} mirrored`;
      // Checked again after the writes: the checkout of this subscription may have been settled as a
      // duplicate while this event was being applied. Whichever of the two finishes last puts the plan right.
      if (await d.isDuplicateSubscription(o.id)) {
        await restorePlanAfterDuplicate(d, userId, o.id, created);
        note = "duplicate checkout subscription undone";
      }
      // ASTRA-3: whatever let two subscriptions run for one member, it is caught here, where both are on record.
      const overlap = await resolveOverlappingSubscriptions(d, userId, created, ev.id);
      if (overlap.refunded.includes(o.id)) note = "overlapping subscription canceled and refunded";
      else if (overlap.owed.includes(o.id)) note = "overlapping subscription retired; it is canceled once its refund is confirmed";
      break;
    }
    case "invoice.paid":
    case "invoice.payment_failed":
    // A1-H1. A voided or uncollectible renewal is recorded as it is: nothing paid, no email.
    case "invoice.voided":
    case "invoice.marked_uncollectible": {
      const terminal = ev.type === "invoice.voided" ? "void" : ev.type === "invoice.marked_uncollectible" ? "uncollectible" : null;
      const result = await recordInvoice(d, o, { status: terminal ?? String(o.status ?? (ev.type === "invoice.paid" ? "paid" : "open")), paidAt: ev.type === "invoice.paid" ? created : null, created, terminal: !!terminal });
      if (!result) { note = "invoice without user"; break; }
      if (result.failed && !terminal) await d.notify(result.userId, { kind: "payment_failed" });
      note = terminal ? `invoice ${terminal} recorded` : ev.type === "invoice.paid" ? "invoice recorded" : "payment failed recorded";
      break;
    }
    case "charge.refunded": {
      await d.recordRefund({ ...(o.id ? { chargeId: String(o.id) } : {}), invoiceId: typeof o.invoice === "string" ? o.invoice : o.invoice?.id ?? null, paymentIntentId: typeof o.payment_intent === "string" ? o.payment_intent : o.payment_intent?.id ?? null, amountRefunded: Number(o.amount_refunded ?? 0), refundedAt: created });
      note = "refund recorded";
      break;
    }
    case "refund.created":
    case "refund.updated":
    case "refund.failed":
    case "charge.refund.updated": {
      const state = refundState(o.status);
      const chargeId = idOf(o.charge);
      // A refund that failed after it had been counted must stop counting, so a failure is recorded as well.
      const charge = chargeId && (state === "succeeded" || state === "failed") ? await d.getCharge(chargeId) : null;
      if (chargeId && (state === "succeeded" || state === "failed")) {
        await d.recordRefund({ chargeId, invoiceId: charge?.invoiceId ?? null,
          paymentIntentId: charge?.paymentIntentId ?? idOf(o.payment_intent), amountRefunded: state === "succeeded" ? Number(o.amount ?? 0) : 0,
          refundedAt: o.created ? new Date(Number(o.created) * 1000) : created });
      }
      note = "refund status recorded";
      if (!state || !d.recordDuplicateRefund) break;
      // Finding 2: the refund of a retired payment. Its state decides whether the money counts as returned.
      const ref = { sessionId: typeof o.metadata?.refund_for === "string" && o.metadata.refund_for ? o.metadata.refund_for as string : null, refundId: o.id ? String(o.id) : null };
      if (state === "succeeded") {
        // High 3. One refund succeeding does not say the whole payment is back: it can be a part, one of several
        // payments of the invoice, or old news about a refund that has failed since (High 4). So the event records
        // nothing itself. Stripe is asked for every refund of everything that was paid, and what it reports now is
        // what goes on record. The subscription is canceled in the same step, once the money is verified (High 2).
        const ours = await d.findDuplicateRefund?.(ref) ?? null;
        if (!ours) break;
        note = "refund of a retired payment confirmed";
        if (ours.settled) break;
        if (ours.reason === OVERLAP_REFUND_PENDING || ours.reason === OVERLAP_REFUNDED) {
          const overlap = await resolveOverlappingSubscriptions(d, ours.userId, created, ev.id);
          if (!ours.subscriptionId || !overlap.refunded.includes(ours.subscriptionId)) note = "refund of a retired payment is not complete yet";
          break;
        }
        const refund = await d.refundDuplicateCheckout({ sessionId: ours.sessionId, subscriptionId: ours.subscriptionId, invoiceId: charge?.invoiceId ?? null,
          paymentIntentId: charge?.paymentIntentId ?? idOf(o.payment_intent), amountTotal: Number(charge?.amount ?? o.amount ?? 0) });
        const money = await noteDuplicateRefund(d, ours.sessionId, refund, ev.id);
        const facts = { userId: ours.userId, sessionId: ours.sessionId, subscriptionId: ours.subscriptionId, refundId: refund.refundId };
        if (!money.confirmed) {
          if (money.reopened) await d.log("duplicate_refund_failed", facts);
          note = money.status === "failed" ? "refund of a retired payment failed; it is owed again" : "refund of a retired payment is not complete yet";
          break;
        }
        if (money.announce) {
          await d.log("duplicate_checkout_refunded", facts);
          if (ours.reason === "founding_over_capacity") await d.notify(ours.userId, { kind: "founding_seat_unavailable" });
          // Medium 2: stored last. If the audit entry or the notice throws, the event comes again and announces again.
          if (money.recorded) await d.confirmRefundAnnounced?.(ours.sessionId);
        }
        break;
      }
      // The payment this refund is of, named the way the settlement names it: the payment intent, else the charge.
      const paymentId = charge?.paymentIntentId ?? idOf(o.payment_intent) ?? chargeId ?? null;
      const ours = await d.recordDuplicateRefund({ ...ref, status: state, refundCreated: o.created ? new Date(Number(o.created) * 1000) : null, claim: ev.id, paymentId });
      if (!ours) break;
      if (state === "failed") {
        // The refund is owed again. A person looks at it: a failed refund usually needs another way to pay it out.
        if (ours.reopened) await d.log("duplicate_refund_failed", { userId: ours.userId, sessionId: ours.sessionId, subscriptionId: ours.subscriptionId, refundId: o.id ?? null });
        note = "refund of a retired payment failed; it is owed again";
      } else note = "refund of a retired payment is pending";
      break;
    }
    case "charge.dispute.created":
    case "charge.dispute.closed":
    case "charge.dispute.funds_withdrawn":
    case "charge.dispute.funds_reinstated": {
      const chargeId = idOf(o.charge);
      const charge = o.charge && typeof o.charge === "object" ? {
        invoiceId: idOf(o.charge.invoice), paymentIntentId: idOf(o.charge.payment_intent), amount: Number(o.charge.amount ?? 0),
      } : chargeId ? await d.getCharge(chargeId) : null;
      const state = ev.type === "charge.dispute.funds_reinstated" || o.status === "won" || o.status === "warning_closed" ? "restored"
        : o.status === "lost" ? "lost" : ev.type === "charge.dispute.funds_withdrawn" ? "withdrawn" : "opened";
      await d.recordDispute({ id: o.id, chargeId, invoiceId: charge?.invoiceId ?? null,
        paymentIntentId: idOf(o.payment_intent) ?? charge?.paymentIntentId ?? null,
        amount: Number(o.amount ?? charge?.amount ?? 0), state, created });
      note = `dispute ${state}`;
      break;
    }
    default:
      note = `unhandled type ${ev.type}`;
  }
  return { handled: note !== "ignored", note };
}

// Records an invoice of a subscription. `fallback` names the user and subscription when the invoice does not.
// Returns null when no member can be found for it.
async function recordInvoice(d: BillingDeps, o: Record<string, any>, how: { status: string; paidAt: Date | null; created: Date; terminal?: boolean; userId?: string; subscriptionId?: string }):
  Promise<{ failed: boolean; userId: string } | null> {
  const metaUser: string | undefined = o.metadata?.user_id ?? o.subscription_details?.metadata?.user_id ?? o.parent?.subscription_details?.metadata?.user_id;
  const subId = idOf(o.subscription) ?? idOf(o.parent?.subscription_details?.subscription) ?? how.subscriptionId ?? null;
  const userId = how.userId ?? metaUser ?? (subId ? (await d.getSubscription(subId))?.user_id : undefined);
  if (!userId) return null;
  // Invoice delivery can precede subscription.created, and refunded duplicate checkouts are
  // intentionally never mirrored. Keep the invoice while leaving its optional FK unset.
  const storedSubscriptionId = subId && !(await d.isDuplicateSubscription(subId)) && await d.getSubscription(subId) ? subId : null;
  const coverage = invoiceCoverage(o);
  const failed = await d.upsertInvoice({
    id: o.id, user_id: userId, subscription_id: storedSubscriptionId, stripe_subscription_id: subId, ...coverage,
    payment_intent_id: idOf(o.payment_intent), amount_paid_cents: how.terminal ? 0 : Number(o.amount_paid ?? 0), tax_cents: invoiceTaxCents(o),
    status: how.status, hosted_invoice_url: o.hosted_invoice_url ?? null, paid_at: how.paidAt, event_created: how.created,
  });
  return { failed, userId };
}

// A1-H3. A paid checkout or subscription of ours that no product matches is never marked done. It is written down for
// the team, who are told once, and the event fails so Stripe sends it again once the price is known.
async function failUnmatched(d: BillingDeps, c: Parameters<NonNullable<BillingDeps["noteUnmatchedCheckout"]>>[0]): Promise<never> {
  await d.noteUnmatchedCheckout?.(c);
  throw new Error(`${c.kind === "subscription" ? "Subscription" : "Paid checkout"} ${c.id} has a price that is not known (${c.priceId ?? "none"}); it is not marked done`);
}

// Once matched, the row on the team's list is closed. Never fails the event.
async function resolvedUnmatched(d: BillingDeps, id: string): Promise<void> {
  try { await d.resolveUnmatchedCheckout?.(id); } catch { /* the list is a courtesy; the purchase is already applied */ }
}

// Subscription statuses under which the member still holds their plan. Past due counts: the plan stays
// while payment is retried (the dunning banner shows), and it only ends when the subscription does.
// Every check of "does another subscription still hold the plan" must use this list (Codex re-audit 4, B3).
export const HELD_SUBSCRIPTION_STATUSES = ["active", "trialing", "past_due"] as const;
export function isHeldSubscriptionStatus(status: string | null | undefined): boolean {
  return (HELD_SUBSCRIPTION_STATUSES as readonly string[]).includes(String(status));
}

// Stripe's refund states as the three this module acts on. Anything else (an unknown state) is left alone.
function refundState(status: unknown): "pending" | "succeeded" | "failed" | null {
  if (status === "succeeded") return "succeeded";
  if (status === "failed" || status === "canceled") return "failed";
  if (status === "pending" || status === "requires_action") return "pending";
  return null;
}

// Finding 2. Records how far the refund of a retired payment has got, as Stripe reports it now.
//   confirmed: the money is back (or there was none to return), and the record agrees. The record can be ahead of
//     what was just read: a failure booked in the meantime is not undone by an older "succeeded" (High 4).
//   announce: this event is the one to tell about it. It tells, then confirms (Medium 2).
//   recorded: there is a refund on record to confirm ("none" records nothing).
// Loop 3b, Medium 4. When several payments paid, every payment's share is recorded in the one step, each measured
// against its own payment's earlier refunds. The status that comes back is the state of the whole: failed as soon as
// one payment's refund has failed, however new the refund of another payment is.
async function noteDuplicateRefund(d: BillingDeps, sessionId: string, refund: RefundOutcome, claim: string):
  Promise<{ confirmed: boolean; announce: boolean; recorded: boolean; reopened: boolean; status: RefundStatus }> {
  const recorded = refund.status === "none" ? null
    : await d.recordDuplicateRefund?.({ sessionId, refundId: refund.refundId, status: refund.status, refundCreated: refund.refundCreated ?? null, claim,
      ...(refund.parts?.length ? { parts: refund.parts } : {}) }) ?? null;
  const status: RefundStatus = recorded?.refundStatus ?? refund.status;
  const confirmed = (refund.status === "succeeded" || refund.status === "none") && (status === "succeeded" || status === "none");
  return { confirmed, announce: confirmed && (recorded ? recorded.announce : true), recorded: !!recorded, reopened: !!recorded?.reopened, status };
}

// The database retires the duplicate and restores the kept subscription under the same plan lock. `seen` is the kept
// subscription when the caller has just read it from Stripe.
async function restorePlanAfterDuplicate(d: BillingDeps, userId: string, duplicateSubscriptionId: string, now: Date, seen?: SubscriptionMirror | null): Promise<void> {
  const kept = seen !== undefined ? seen : await d.getPlanSubscription(userId, duplicateSubscriptionId);
  const restored = await d.restoreDuplicatePlan(userId, duplicateSubscriptionId, kept, now);
  if (restored === null) return;   // the refunded subscription was never stored, so it never granted anything
  // An over-capacity founding payment has no other subscription to go back to. If its own events granted
  // a plan before the checkout was settled, that plan ends with the refund.
  const ended = !restored && !kept ? await d.endRefundedPlan?.(userId, duplicateSubscriptionId, now) ?? null : null;
  if (ended !== null) {
    if (ended) await d.log("refunded_checkout_plan_ended", { userId, duplicateSubscriptionId });
    return;
  }
  await d.log(restored ? "duplicate_checkout_plan_restored" : "duplicate_checkout_plan_unreconciled",
    { userId, duplicateSubscriptionId, subscriptionId: kept?.id ?? null, status: kept?.status ?? null });
}

// ASTRA-3. Independent of checkout timestamps: if the member has more than one running subscription, the ones
// beyond the plan's own are dealt with here.
//  * New (created within a day of this event), made by our checkout for this member, and beside a kept
//    subscription that Stripe itself reports as running: retired, the plan put back to the kept
//    subscription, the subscription canceled and its latest invoice refunded.
//  * Anything else: written to the audit log and reported, and left for a person. Nothing is canceled.
// The subscription is marked before the refund so its own events stop counting at once. If the refund then
// fails the event is retried, and the mark's reason says the refund is still owed.
// The list this starts from is read outside the member's lock, so it can be out of date by the time a subscription
// is marked: another handler may have retired the other subscription of the pair in the meantime. The mark itself
// is therefore decided in the database, under the lock (finding 1). When it says no, nothing is canceled or refunded.
// A refund that Stripe has not confirmed yet leaves the subscription marked as owed (finding 2): it is finished by
// the refund's own event, or the next time this runs for the member.
// High 1. The kept subscription can end between the first look and the cancellation. So Stripe is asked again after
// the mark, and that answer gates everything that cannot be undone: while the extra subscription is still running,
// it is refunded and canceled only if the kept one is running too. If it is not (or there is none), the extra one
// is the member's last running subscription: nothing is canceled or refunded. The retirement is taken back where
// nothing has been done about it yet (and with it the member's plan is put back from that subscription, Loop 3b);
// where a refund is already on its way it is reported for a person. If Stripe cannot be read, that throws and the
// event is retried.
async function resolveOverlappingSubscriptions(d: BillingDeps, userId: string, now: Date, claim: string): Promise<{ refunded: string[]; reported: string[]; owed: string[] }> {
  const refunded: string[] = []; const reported: string[] = []; const owed: string[] = [];
  if (!d.overlappingSubscriptions || !d.markSubscriptionDuplicate) return { refunded, reported, owed };
  for (const extra of await d.overlappingSubscriptions(userId)) {
    if (!extra.refundPending) {
      const isNew = !!extra.created && now.getTime() - extra.created.getTime() <= OVERLAP_AUTO_REFUND_MS;
      // The stored copy of the kept subscription can be behind Stripe. A payment is only given back when Stripe
      // confirms the member really has another running plan, so a member is never left with none.
      const kept = isNew && extra.metadataUserId === userId ? await d.getPlanSubscription(userId, extra.id) : null;
      if (!isHeldSubscriptionStatus(kept?.status)) { reported.push(extra.id); continue; }
      if (!(await d.markSubscriptionDuplicate(userId, extra.id, OVERLAP_REFUND_PENDING))) {
        await d.log("overlapping_subscription_kept", { userId, subscriptionId: extra.id });
        continue;
      }
    }
    let kept: SubscriptionMirror | null | undefined;
    if (!extra.ended) {
      kept = await d.getPlanSubscription(userId, extra.id);
      if (!isHeldSubscriptionStatus(kept?.status)) {
        // Loop 3b. Taking the mark back is not enough: while the subscription was marked, the kept one's end may
        // have lapsed the member's plan (Medium 1), and Stripe may still carry the mark that makes every later
        // event of this subscription be ignored (Medium 2). The data layer removes that mark, then takes the
        // retirement back and puts the plan back from this subscription in one database step.
        const release = await d.releaseSubscriptionDuplicate?.(userId, extra.id, kept ?? null) ?? { released: false, planRestored: false };
        await d.log("overlapping_subscription_keeper_ended", { userId, subscriptionId: extra.id, keptSubscriptionId: kept?.id ?? null, keptStatus: kept?.status ?? null, released: release.released });
        if (release.planRestored) await d.log("overlapping_subscription_plan_restored", { userId, subscriptionId: extra.id, keptSubscriptionId: kept?.id ?? null });
        // Taken back: the member has one running subscription again. Not taken back: a refund is already on its way.
        if (!release.released) reported.push(extra.id);
        continue;
      }
    }
    await restorePlanAfterDuplicate(d, userId, extra.id, now, kept);
    // Throws while no payment is found to refund, so the event is delivered again. The subscription is canceled
    // inside this step, and only once the refund is verified (High 2).
    const refund = await d.refundDuplicateCheckout({ sessionId: `sub:${extra.id}`, subscriptionId: extra.id, invoiceId: extra.latestInvoiceId, paymentIntentId: null, amountTotal: extra.amountPaidCents });
    const money = await noteDuplicateRefund(d, `sub:${extra.id}`, refund, claim);
    if (!money.confirmed) {
      await d.log(money.status === "failed" ? "duplicate_refund_failed" : "duplicate_refund_pending", { userId, subscriptionId: extra.id, invoiceId: extra.latestInvoiceId, refundId: refund.refundId });
      owed.push(extra.id);
      continue;
    }
    // High 5: the database refuses this while the refund on record is pending or failed (a failure can arrive
    // between the two steps). The subscription then stays owed.
    if (!(await d.markSubscriptionDuplicate(userId, extra.id, OVERLAP_REFUNDED))) { owed.push(extra.id); continue; }
    await d.log("overlapping_subscription_refunded", { userId, subscriptionId: extra.id, invoiceId: extra.latestInvoiceId });
    if (money.recorded) await d.confirmRefundAnnounced?.(`sub:${extra.id}`);
    refunded.push(extra.id);
  }
  if (reported.length) await d.log("overlapping_subscriptions_detected", { userId, subscriptionIds: reported });
  return { refunded, reported, owed };
}

// Business days helper shared with the SQL function business_days_from (0006).
export function businessDaysFrom(start: Date, n: number): Date {
  const d = new Date(start); let added = 0;
  while (added < n) { d.setUTCDate(d.getUTCDate() + 1); const dow = d.getUTCDay(); if (dow !== 0 && dow !== 6) added++; }
  return d;
}
