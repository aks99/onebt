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
//  * an add-on purchase creates a review with a due date 5 business days out.

export type Period = "monthly" | "six_month" | "twelve_month";
export type Tier = "founding" | "regular";

export interface SubscriptionMirror {
  id: string; user_id: string; stripe_customer_id: string; status: string; plan: Tier; billing_period: Period;
  founding_price: boolean; price_id: string; amount_cents: number; current_period_end: string | null;
  cancel_at: string | null; canceled_at: string | null; last_event_created: string | null;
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
  // payment beside another paid checkout ("duplicate"). The same session always gets the same answer.
  settlePlanCheckout(c: { userId: string; sessionId: string; sessionCreated: Date; tier: Tier; subscriptionId: string | null }): Promise<"paid" | "duplicate">;
  // Cancels the duplicate subscription and refunds its payment. Must throw if either is not confirmed, so the event is retried.
  refundDuplicateCheckout(c: { sessionId: string; subscriptionId: string | null; invoiceId: string | null; paymentIntentId: string | null; amountTotal: number }): Promise<void>;
  isDuplicateSubscription(subscriptionId: string): Promise<boolean>;
  // Marks the stored copy of a duplicate subscription as canceled, so it never counts as an active one.
  // True when a copy existed, which means its events were applied before the checkout was settled.
  retireDuplicateSubscription(subscriptionId: string): Promise<boolean>;
  // The subscription of the member's paid checkout (never the duplicate), as the payment provider has it now.
  getPlanSubscription(userId: string, duplicateSubscriptionId: string): Promise<PlanSubscription | null>;
  // Best effort: closes any other checkout the member still has open once a plan is paid.
  closeOtherCheckouts?(userId: string, paidSessionId: string): Promise<void>;
  foundingSeatPaid(userId: string, checkoutSessionId: string): Promise<void>;
  releaseFoundingHold(userId: string, checkoutSessionId: string): Promise<void>;
  getSubscription(id: string): Promise<SubscriptionMirror | null>;
  // True when the member has another subscription that still holds their plan (HELD_SUBSCRIPTION_STATUSES).
  hasOtherActiveSubscription?(userId: string, exceptId: string): Promise<boolean>;
  // Writes the stored copy unless a newer state is already stored: an older event, or an incomplete event
  // that is not strictly newer than a held copy. Checked together with the write. True when written.
  upsertSubscription(s: SubscriptionMirror): Promise<boolean>;
  getMembership(userId: string): Promise<{ plan: string; founding_price: boolean; plan_ends_at: string | null } | null>;
  applyPaidPlan(userId: string, tier: Tier, period: Period, founding: boolean, periodEnd: Date): Promise<void>;
  // Ends the plan because this subscription ended, once per end of the subscription. False when that end was
  // already applied (repeated events on a subscription that stays unpaid or canceled) or no paid plan is left to end.
  lapsePlan(userId: string, keepFounding: boolean, subscriptionId: string): Promise<boolean>;
  // Ends the plan as of a known moment and sets the founding price flag outright (not relative to what is stored).
  endPlanAsOf(userId: string, founding: boolean, endedAt: Date): Promise<void>;
  upsertInvoice(inv: { id: string; user_id: string; subscription_id: string | null; payment_intent_id: string | null; amount_paid_cents: number; tax_cents: number; status: string; hosted_invoice_url: string | null; paid_at: Date | null }): Promise<void>;
  recordRefund(charge: { invoiceId: string | null; paymentIntentId: string | null; amountRefunded: number; refundedAt: Date }): Promise<void>;
  recordDispute(charge: { invoiceId: string | null; paymentIntentId: string | null; status: string }): Promise<void>;
  getCharge(id: string): Promise<{ invoiceId: string | null; paymentIntentId: string | null; amount: number } | null>;
  recordAddon(userId: string, kind: "application_review" | "script_review", paymentIntentId: string, amountCents: number, dueOn: Date): Promise<void>;
  businessDaysFrom(start: Date, n: number): Date;
  // Tells the member by email what happened (plan bought, payment failed, plan ended, review booked). Never throws.
  notify(userId: string, notice: BillingNotice): Promise<void>;
  log(action: string, details: Record<string, unknown>): Promise<void>;
}

export interface PlanSubscription { id: string; status: string; tier: Tier; period: Period; founding: boolean; periodEnd: Date | null }

export type BillingNotice =
  | { kind: "plan_purchased"; founding: boolean; period: Period; periodEnd: string }
  | { kind: "payment_failed" }
  | { kind: "plan_ended"; wasFounding: boolean; keepsFoundingPrice: boolean }
  | { kind: "addon_purchased"; addon: "application_review" | "script_review"; dueOn: string };

// A minimal shape of the Stripe events we read. Kept narrow on purpose.
export interface StripeEventLike {
  id: string;
  type: string;
  created: number;                       // unix seconds
  data: { object: Record<string, any> };
}

export const periodMonths: Record<Period, number> = { monthly: 1, six_month: 6, twelve_month: 12 };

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
        // Add-on purchase ($497 review). Due in 5 business days (owner decision 1 Nov 2026).
        const priceId: string | undefined = o.metadata?.price_id;
        const info = priceId ? d.priceToPlan(priceId) : null;
        if (info && "addon" in info) {
          const dueOn = d.businessDaysFrom(created, 5);
          await d.recordAddon(userId, info.addon, String(o.payment_intent), info.amountCents, dueOn);
          await d.notify(userId, { kind: "addon_purchased", addon: info.addon, dueOn: dueOn.toISOString() });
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
      const months = periodMonths[info.period];
      const periodEnd = new Date(created); periodEnd.setUTCMonth(periodEnd.getUTCMonth() + months);
      const idOf = (v: any): string | null => (typeof v === "string" ? v : v?.id ?? null);
      const subscriptionId = idOf(o.subscription);
      const verdict = await d.settlePlanCheckout({ userId, sessionId: o.id, sessionCreated: new Date(Number(o.created ?? ev.created) * 1000), tier, subscriptionId });
      if (verdict === "duplicate") {
        // A second checkout was paid for the same member. Nothing is applied and no seat is counted;
        // the second subscription is canceled and the money goes back. The plan is put right first, so
        // it does not wait on the refund.
        if (subscriptionId) await restorePlanAfterDuplicate(d, userId, subscriptionId, created);
        await d.refundDuplicateCheckout({ sessionId: o.id, subscriptionId, invoiceId: idOf(o.invoice), paymentIntentId: idOf(o.payment_intent), amountTotal: Number(o.amount_total ?? 0) });
        await d.log("duplicate_checkout_refunded", { userId, sessionId: o.id, subscriptionId, tier, period: info.period });
        note = "duplicate checkout: subscription canceled and payment refunded";
        break;
      }
      await d.applyPaidPlan(userId, tier, info.period, founding, periodEnd);
      if (founding && res) await d.foundingSeatPaid(userId, o.id);
      await d.closeOtherCheckouts?.(userId, o.id).catch(() => {});
      await d.log("plan_purchased", { userId, tier, period: info.period, founding });
      await d.notify(userId, { kind: "plan_purchased", founding, period: info.period, periodEnd: periodEnd.toISOString() });
      note = `plan applied: ${tier} ${info.period}`;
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
      if (o.metadata?.duplicate_checkout === "1" || await d.isDuplicateSubscription(o.id)) { note = "duplicate checkout subscription ignored"; break; }
      const existing = await d.getSubscription(o.id);
      if (existing?.last_event_created && new Date(existing.last_event_created) > created) { note = "older event ignored"; break; }
      // A late created event (incomplete) carrying the same second as the stored held copy must not replace it.
      // The write below repeats both ordering checks under the row lock, for events handled at the same time.
      const incomingStatus = String(o.status);
      const isIncomplete = incomingStatus === "incomplete" || incomingStatus === "incomplete_expired";
      if (isIncomplete && isHeldSubscriptionStatus(existing?.status) && existing?.last_event_created && new Date(existing.last_event_created) >= created) { note = "incomplete event cannot replace a held subscription"; break; }
      const item = o.items?.data?.[0];
      const priceId: string = item?.price?.id ?? existing?.price_id ?? "";
      const info = d.priceToPlan(priceId);
      if (!info || "addon" in info) { note = "subscription with unknown price"; break; }
      const userId: string = o.metadata?.user_id ?? existing?.user_id;
      if (!userId) { note = "subscription without user"; break; }
      const founding = existing?.founding_price ?? info.tier === "founding";
      const mirror: SubscriptionMirror = {
        id: o.id, user_id: userId, stripe_customer_id: String(o.customer), status: incomingStatus, plan: founding ? "founding" : "regular",
        billing_period: info.period, founding_price: founding, price_id: priceId, amount_cents: info.amountCents,
        current_period_end: item?.current_period_end ? new Date(item.current_period_end * 1000).toISOString() : o.current_period_end ? new Date(o.current_period_end * 1000).toISOString() : existing?.current_period_end ?? null,
        cancel_at: o.cancel_at ? new Date(o.cancel_at * 1000).toISOString() : null,
        canceled_at: o.canceled_at ? new Date(o.canceled_at * 1000).toISOString() : null,
        last_event_created: created.toISOString(),
      };
      if (!(await d.upsertSubscription(mirror))) { note = "subscription event ignored; a newer state is already stored"; break; }
      if (ev.type === "customer.subscription.deleted" || o.status === "canceled" || o.status === "unpaid") {
        // Founding price survives a lapse of 30 days or less (10.10). The grace is judged from the period end.
        const end = mirror.current_period_end ? new Date(mirror.current_period_end) : created;
        const daysLapsed = Math.max(0, (created.getTime() - end.getTime()) / 86400000);
        const anotherActive = await d.hasOtherActiveSubscription?.(userId, o.id) ?? false;
        // One lapse and one email per end of a subscription: later events on a subscription that stays
        // unpaid, and its final deletion, must not end the plan again or restart the 30-day grace.
        const lapsed = !anotherActive && await d.lapsePlan(userId, daysLapsed <= 30, o.id);
        if (lapsed) await d.notify(userId, { kind: "plan_ended", wasFounding: founding, keepsFoundingPrice: founding && daysLapsed <= 30 });
        note = anotherActive ? "ended subscription ignored; another subscription still holds the plan" : !lapsed ? "subscription end already applied" : `lapsed; founding ${daysLapsed <= 30 ? "kept for 30 days" : "lost"}`;
      } else if (o.status === "active" || o.status === "trialing") {
        // Active subscriptions must never be granted only until the webhook event timestamp.
        if (!mirror.current_period_end) throw new Error(`Active subscription ${o.id} has no current period end`);
        await d.applyPaidPlan(userId, mirror.plan, info.period, founding, new Date(mirror.current_period_end));
        note = `subscription ${o.status} mirrored`;
      } else {
        note = `subscription ${o.status} mirrored (dunning banner shows while past_due)`;
      }
      // Checked again after the writes: the checkout of this subscription may have been settled as a
      // duplicate while this event was being applied. Whichever of the two finishes last puts the plan right.
      if (await d.isDuplicateSubscription(o.id)) {
        await restorePlanAfterDuplicate(d, userId, o.id, created);
        note = "duplicate checkout subscription undone";
      }
      break;
    }
    case "invoice.paid":
    case "invoice.payment_failed": {
      const userId: string | undefined = o.metadata?.user_id ?? o.subscription_details?.metadata?.user_id ?? o.parent?.subscription_details?.metadata?.user_id;
      const subId: string | null = typeof o.subscription === "string" ? o.subscription : o.parent?.subscription_details?.subscription ?? null;
      const resolvedUser = userId ?? (subId ? (await d.getSubscription(subId))?.user_id : undefined);
      if (!resolvedUser) { note = "invoice without user"; break; }
      // Invoice delivery can precede subscription.created, and refunded duplicate checkouts are
      // intentionally never mirrored. Keep the invoice while leaving its optional FK unset.
      const storedSubscriptionId = subId && !(await d.isDuplicateSubscription(subId)) && await d.getSubscription(subId) ? subId : null;
      await d.upsertInvoice({
        id: o.id, user_id: resolvedUser, subscription_id: storedSubscriptionId, payment_intent_id: typeof o.payment_intent === "string" ? o.payment_intent : o.payments?.data?.[0]?.payment?.payment_intent ?? null, amount_paid_cents: Number(o.amount_paid ?? 0), tax_cents: Number(o.total_taxes?.[0]?.amount ?? o.tax ?? 0),
        status: String(o.status ?? (ev.type === "invoice.paid" ? "paid" : "open")), hosted_invoice_url: o.hosted_invoice_url ?? null,
        paid_at: ev.type === "invoice.paid" ? created : null,
      });
      if (ev.type === "invoice.payment_failed") await d.notify(resolvedUser, { kind: "payment_failed" });
      note = ev.type === "invoice.paid" ? "invoice recorded" : "payment failed recorded";
      break;
    }
    case "charge.refunded": {
      await d.recordRefund({ invoiceId: typeof o.invoice === "string" ? o.invoice : o.invoice?.id ?? null, paymentIntentId: typeof o.payment_intent === "string" ? o.payment_intent : o.payment_intent?.id ?? null, amountRefunded: Number(o.amount_refunded ?? 0), refundedAt: created });
      note = "refund recorded";
      break;
    }
    case "charge.dispute.created":
    case "charge.dispute.closed":
    case "charge.dispute.funds_withdrawn": {
      const charge = typeof o.charge === "object" ? { invoiceId: typeof o.charge.invoice === "string" ? o.charge.invoice : o.charge.invoice?.id ?? null, paymentIntentId: typeof o.charge.payment_intent === "string" ? o.charge.payment_intent : o.charge.payment_intent?.id ?? null, amount: Number(o.charge.amount ?? 0) } : typeof o.charge === "string" ? await d.getCharge(o.charge) : null;
      const status = ev.type === "charge.dispute.created" ? "disputed" : String(o.status ?? ev.type);
      await d.recordDispute({ invoiceId: charge?.invoiceId ?? null, paymentIntentId: charge?.paymentIntentId ?? null, status });
      if (status === "lost" || ev.type === "charge.dispute.funds_withdrawn") await d.recordRefund({ invoiceId: charge?.invoiceId ?? null, paymentIntentId: charge?.paymentIntentId ?? null, amountRefunded: Number(o.amount ?? charge?.amount ?? 0), refundedAt: created });
      note = `dispute ${status}`;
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

// A duplicate subscription's events may have been applied before its checkout was settled as a duplicate.
// This takes them back: the stored copy stops counting as active, and the member's plan (tier, period,
// founding price, end date) is set again from the subscription of the checkout that was kept.
//  * kept subscription active, trialing or past_due: its plan values are applied. Past due is still a
//    plan the member holds; the dunning banner reads the kept subscription's own stored status, which
//    is not touched here.
//  * kept subscription ended: the plan ends as of that subscription's period end, and the founding price
//    survives only if that is 30 days ago or less (10.10), the same rule as a normal subscription end.
// Safe to run more than once. Does nothing when the duplicate never wrote anything.
async function restorePlanAfterDuplicate(d: BillingDeps, userId: string, duplicateSubscriptionId: string, now: Date): Promise<void> {
  if (!(await d.retireDuplicateSubscription(duplicateSubscriptionId))) return;
  const kept = await d.getPlanSubscription(userId, duplicateSubscriptionId);
  const details = { userId, duplicateSubscriptionId, subscriptionId: kept?.id ?? null, status: kept?.status ?? null };
  if (kept && isHeldSubscriptionStatus(kept.status) && kept.periodEnd) {
    await d.applyPaidPlan(userId, kept.tier, kept.period, kept.founding, kept.periodEnd);
    await d.log("duplicate_checkout_plan_restored", { ...details, periodEnd: kept.periodEnd.toISOString() });
  } else if (kept && ["canceled", "unpaid", "incomplete_expired"].includes(kept.status)) {
    // The kept subscription has ended in the meantime, so the duplicate must not leave a paid plan behind.
    if (await d.hasOtherActiveSubscription?.(userId, duplicateSubscriptionId) ?? false) {
      await d.log("duplicate_checkout_plan_restored", { ...details, lapsed: false, anotherActive: true });
      return;
    }
    const endedAt = kept.periodEnd && kept.periodEnd < now ? kept.periodEnd : now;
    const daysLapsed = (now.getTime() - endedAt.getTime()) / 86400000;
    const keepsFounding = kept.founding && daysLapsed <= 30;
    await d.endPlanAsOf(userId, keepsFounding, endedAt);
    await d.log("duplicate_checkout_plan_restored", { ...details, lapsed: true, endedAt: endedAt.toISOString(), keepsFounding });
  } else {
    // Nothing reliable to restore from: the kept subscription was not found, has no period end, or is in a
    // state that is neither held nor ended (incomplete, paused). Left for an admin to look at.
    await d.log("duplicate_checkout_plan_unreconciled", details);
  }
}

// Business days helper shared with the SQL function business_days_from (0006).
export function businessDaysFrom(start: Date, n: number): Date {
  const d = new Date(start); let added = 0;
  while (added < n) { d.setUTCDate(d.getUTCDate() + 1); const dow = d.getUTCDay(); if (dow !== 0 && dow !== 6) added++; }
  return d;
}
