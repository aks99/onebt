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

export type Period = "monthly" | "six_month" | "twelve_month";
export type Tier = "founding" | "regular";

export interface SubscriptionMirror {
  id: string; user_id: string; stripe_customer_id: string; status: string; plan: Tier; billing_period: Period;
  founding_price: boolean; price_id: string; amount_cents: number; current_period_end: string | null;
  cancel_at: string | null; canceled_at: string | null; last_event_created: string | null; observed_at?: string;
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
  // Cancels the duplicate subscription and asks Stripe to refund its payment. Throws when the cancellation or the
  // refund request is not confirmed, so the event is retried. The answer says how far the refund itself has got:
  // only "succeeded" (or "none", when nothing was charged) means the money is back.
  refundDuplicateCheckout(c: { sessionId: string; subscriptionId: string | null; invoiceId: string | null; paymentIntentId: string | null; amountTotal: number }): Promise<RefundOutcome>;
  // Keeps the state of that refund on the reservation it belongs to (found by its session, or by the refund's id).
  // Null when the refund is not one of these.
  recordDuplicateRefund?(c: { sessionId: string | null; refundId: string | null; status: "pending" | "succeeded" | "failed" }): Promise<DuplicateRefundRecord | null>;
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
  markSubscriptionDuplicate?(userId: string, subscriptionId: string, reason: OverlapReason): Promise<boolean>;
  closeOtherCheckouts?(userId: string, paidSessionId: string): Promise<void>;
  foundingSeatPaid(userId: string, checkoutSessionId: string): Promise<void>;
  releaseFoundingHold(userId: string, checkoutSessionId: string): Promise<void>;
  getSubscription(id: string): Promise<SubscriptionMirror | null>;
  getCheckoutSubscription(id: string, userId: string, founding: boolean): Promise<SubscriptionMirror | null>;
  refreshSubscription(event: SubscriptionMirror): Promise<SubscriptionMirror>;
  projectSubscription(subscription: SubscriptionMirror): Promise<{ accepted: boolean; lapsed?: boolean; keepFounding?: boolean; anotherActive?: boolean }>;
  applyCheckoutPlan(userId: string, sessionId: string, subscription: SubscriptionMirror): Promise<string | null>;
  upsertInvoice(inv: { id: string; user_id: string; subscription_id: string | null; payment_intent_id: string | null; amount_paid_cents: number; tax_cents: number; status: string; hosted_invoice_url: string | null; paid_at: Date | null; event_created: Date }): Promise<boolean>;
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
export interface RefundOutcome { status: RefundStatus; refundId: string | null }
export interface DuplicateRefundRecord {
  sessionId: string; userId: string; subscriptionId: string | null;
  reason: string | null;       // founding_over_capacity, overlapping_plan, overlapping_plan_refunded, or null for a plain duplicate
  announce: boolean;           // true once: the first time the refund is recorded as succeeded
  reopened: boolean;           // true when a refund that was pending or made is now recorded as failed
}

export interface OverlappingSubscription {
  id: string;
  created: Date | null;                  // when Stripe created it
  metadataUserId: string | null;         // the member our checkout wrote on it; null when it was not made by our checkout
  latestInvoiceId: string | null;
  amountPaidCents: number;               // what that invoice took
  refundPending: boolean;                // already retired here, refund not confirmed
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
          note = `addon ${info.addon} recorded`;
        } else note = "payment without a known add-on price";
        break;
      }
      // Subscription checkout: the tier was decided when the seat was claimed at checkout creation.
      const res = await d.findReservation(o.id);
      const priceId: string | undefined = o.metadata?.price_id;
      const info = priceId ? d.priceToPlan(priceId) : null;
      if (!info || "addon" in info) { note = "subscription checkout without a known price"; break; }
      const tier: Tier = res?.claimed_tier ?? info.tier;
      const founding = tier === "founding";
      const subscriptionId = idOf(o.subscription);
      const verdict = await d.settlePlanCheckout({ userId, sessionId: o.id, sessionCreated: new Date(Number(o.created ?? ev.created) * 1000), tier, subscriptionId });
      if (verdict === "duplicate" || verdict === "over_capacity") {
        // duplicate: a second checkout was paid for the same member. over_capacity: a founding payment
        // arrived after its seat hold was gone and the last seat was sold to someone else. Either way
        // nothing is applied and no seat is counted; the subscription is canceled and the money goes back.
        // The plan is put right first, so it does not wait on the refund.
        if (subscriptionId) await restorePlanAfterDuplicate(d, userId, subscriptionId, created);
        const refund = await d.refundDuplicateCheckout({ sessionId: o.id, subscriptionId, invoiceId: idOf(o.invoice), paymentIntentId: idOf(o.payment_intent), amountTotal: Number(o.amount_total ?? 0) });
        const money = await noteDuplicateRefund(d, o.id, refund);
        if (verdict === "over_capacity") await d.log("founding_seat_over_capacity", { userId, sessionId: o.id, subscriptionId, period: info.period });
        if (!money.confirmed) {
          // Stripe has not returned the money yet, or the refund failed. Nothing is announced as refunded. The
          // refund's own event finishes this when it succeeds, and a failure is reported for a person.
          await d.log(refund.status === "failed" ? "duplicate_refund_failed" : "duplicate_refund_pending", { userId, sessionId: o.id, subscriptionId, refundId: refund.refundId, verdict });
          note = `${verdict === "over_capacity" ? "founding seat no longer available" : "duplicate checkout"}: subscription canceled, refund ${refund.status === "failed" ? "failed" : "not confirmed yet"}`;
          break;
        }
        if (verdict === "over_capacity") {
          // Last, so the member is told about the refund only once Stripe has confirmed it, and only once.
          if (money.announce) await d.notify(userId, { kind: "founding_seat_unavailable" });
          note = "founding seat no longer available: subscription canceled and payment refunded";
          break;
        }
        await d.log("duplicate_checkout_refunded", { userId, sessionId: o.id, subscriptionId, tier, period: info.period });
        note = "duplicate checkout: subscription canceled and payment refunded";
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
    case "checkout.session.expired": {
      const res = await d.findReservation(o.id);
      if (res && (!res.resolution || res.resolution === "superseded")) {
        if (res.claimed_tier === "founding") await d.releaseFoundingHold(res.user_id, o.id);
        await d.resolveReservation(o.id, "expired");
        note = "reservation expired; hold released";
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
        if (owner) await resolveOverlappingSubscriptions(d, owner, created);
        break;
      }
      const existing = await d.getSubscription(o.id);
      if (existing?.last_event_created && new Date(existing.last_event_created) > created) { note = "older event ignored"; break; }
      const incomingStatus = ev.type === "customer.subscription.deleted" ? "canceled" : String(o.status);
      const item = o.items?.data?.[0];
      const priceId: string = item?.price?.id ?? existing?.price_id ?? "";
      const info = d.priceToPlan(priceId);
      if (!info || "addon" in info) { note = "subscription with unknown price"; break; }
      const userId: string = o.metadata?.user_id ?? existing?.user_id;
      if (!userId) { note = "subscription without user"; break; }
      const founding = existing?.founding_price ?? info.tier === "founding";
      const mirror: SubscriptionMirror = {
        id: o.id, user_id: userId, stripe_customer_id: idOf(o.customer) ?? existing?.stripe_customer_id ?? "", status: incomingStatus, plan: founding ? "founding" : "regular",
        billing_period: info.period, founding_price: founding, price_id: priceId, amount_cents: info.amountCents,
        current_period_end: item?.current_period_end ? new Date(item.current_period_end * 1000).toISOString() : o.current_period_end ? new Date(o.current_period_end * 1000).toISOString() : existing?.current_period_end ?? null,
        cancel_at: o.cancel_at ? new Date(o.cancel_at * 1000).toISOString() : null,
        canceled_at: o.canceled_at ? new Date(o.canceled_at * 1000).toISOString() : null,
        last_event_created: created.toISOString(),
      };
      const current = await d.refreshSubscription(mirror);
      const projection = await d.projectSubscription(current);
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
      const overlap = await resolveOverlappingSubscriptions(d, userId, created);
      if (overlap.refunded.includes(o.id)) note = "overlapping subscription canceled and refunded";
      else if (overlap.owed.includes(o.id)) note = "overlapping subscription canceled; its refund is not confirmed yet";
      break;
    }
    case "invoice.paid":
    case "invoice.payment_failed": {
      const userId: string | undefined = o.metadata?.user_id ?? o.subscription_details?.metadata?.user_id ?? o.parent?.subscription_details?.metadata?.user_id;
      const subId = idOf(o.subscription) ?? idOf(o.parent?.subscription_details?.subscription);
      const resolvedUser = userId ?? (subId ? (await d.getSubscription(subId))?.user_id : undefined);
      if (!resolvedUser) { note = "invoice without user"; break; }
      // Invoice delivery can precede subscription.created, and refunded duplicate checkouts are
      // intentionally never mirrored. Keep the invoice while leaving its optional FK unset.
      const storedSubscriptionId = subId && !(await d.isDuplicateSubscription(subId)) && await d.getSubscription(subId) ? subId : null;
      const failed = await d.upsertInvoice({
        id: o.id, user_id: resolvedUser, subscription_id: storedSubscriptionId, payment_intent_id: idOf(o.payment_intent), amount_paid_cents: Number(o.amount_paid ?? 0), tax_cents: invoiceTaxCents(o),
        status: String(o.status ?? (ev.type === "invoice.paid" ? "paid" : "open")), hosted_invoice_url: o.hosted_invoice_url ?? null,
        paid_at: ev.type === "invoice.paid" ? created : null, event_created: created,
      });
      if (failed) await d.notify(resolvedUser, { kind: "payment_failed" });
      note = ev.type === "invoice.paid" ? "invoice recorded" : "payment failed recorded";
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
      if (chargeId && (state === "succeeded" || state === "failed")) {
        const charge = await d.getCharge(chargeId);
        await d.recordRefund({ chargeId, invoiceId: charge?.invoiceId ?? null,
          paymentIntentId: charge?.paymentIntentId ?? idOf(o.payment_intent), amountRefunded: state === "succeeded" ? Number(o.amount ?? 0) : 0,
          refundedAt: o.created ? new Date(Number(o.created) * 1000) : created });
      }
      note = "refund status recorded";
      // Finding 2: the refund of a retired payment. Its state decides whether the money counts as returned.
      const ours = state && d.recordDuplicateRefund
        ? await d.recordDuplicateRefund({ sessionId: typeof o.metadata?.refund_for === "string" && o.metadata.refund_for ? o.metadata.refund_for : null, refundId: o.id ? String(o.id) : null, status: state })
        : null;
      if (!ours) break;
      const facts = { userId: ours.userId, sessionId: ours.sessionId, subscriptionId: ours.subscriptionId, refundId: o.id ?? null };
      if (state === "succeeded") {
        // An overlapping subscription whose refund was still owed is finished here, now that Stripe has confirmed it.
        if (ours.reason === OVERLAP_REFUND_PENDING) await resolveOverlappingSubscriptions(d, ours.userId, created);
        else if (ours.announce) {
          await d.log("duplicate_checkout_refunded", facts);
          if (ours.reason === "founding_over_capacity") await d.notify(ours.userId, { kind: "founding_seat_unavailable" });
        }
        note = "refund of a retired payment confirmed";
      } else if (state === "failed") {
        // The refund is owed again. A person looks at it: a failed refund usually needs another way to pay it out.
        if (ours.reopened) await d.log("duplicate_refund_failed", facts);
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

// Finding 2. Records how far the refund of a retired payment has got. `confirmed` is true only when the money is
// back (or there was none to return); `announce` is true only the first time that is recorded.
async function noteDuplicateRefund(d: BillingDeps, sessionId: string, refund: RefundOutcome): Promise<{ confirmed: boolean; announce: boolean }> {
  const confirmed = refund.status === "succeeded" || refund.status === "none";
  const recorded = refund.status === "none" ? null : await d.recordDuplicateRefund?.({ sessionId, refundId: refund.refundId, status: refund.status }) ?? null;
  return { confirmed, announce: confirmed && (recorded ? recorded.announce : true) };
}

// The database retires the duplicate and restores the kept subscription under the same plan lock.
async function restorePlanAfterDuplicate(d: BillingDeps, userId: string, duplicateSubscriptionId: string, now: Date): Promise<void> {
  const kept = await d.getPlanSubscription(userId, duplicateSubscriptionId);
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
async function resolveOverlappingSubscriptions(d: BillingDeps, userId: string, now: Date): Promise<{ refunded: string[]; reported: string[]; owed: string[] }> {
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
    await restorePlanAfterDuplicate(d, userId, extra.id, now);
    // Throws until Stripe confirms the cancellation and accepts the refund, so the event is delivered again.
    const refund = await d.refundDuplicateCheckout({ sessionId: `sub:${extra.id}`, subscriptionId: extra.id, invoiceId: extra.latestInvoiceId, paymentIntentId: null, amountTotal: extra.amountPaidCents });
    const money = await noteDuplicateRefund(d, `sub:${extra.id}`, refund);
    if (!money.confirmed) {
      await d.log(refund.status === "failed" ? "duplicate_refund_failed" : "duplicate_refund_pending", { userId, subscriptionId: extra.id, invoiceId: extra.latestInvoiceId, refundId: refund.refundId });
      owed.push(extra.id);
      continue;
    }
    await d.markSubscriptionDuplicate(userId, extra.id, OVERLAP_REFUNDED);
    await d.log("overlapping_subscription_refunded", { userId, subscriptionId: extra.id, invoiceId: extra.latestInvoiceId });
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
