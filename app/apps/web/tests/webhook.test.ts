import { describe, it, expect } from "vitest";
import { readFileSync } from "node:fs";
import { handleStripeEvent, businessDaysFrom, HELD_SUBSCRIPTION_STATUSES, isHeldSubscriptionStatus, type BillingDeps, type StripeEventLike } from "@/lib/billing/webhook";

// A fake data layer that records everything the handler does.
function fakeDeps(seed: Partial<{ seatsRemaining: number; reservations: Record<string, any>; subs: Record<string, any> }> = {}) {
  const state = {
    processed: new Set<string>(),
    seatsRemaining: seed.seatsRemaining ?? 30,
    sold: [] as string[],
    holdsReleased: [] as { userId: string; sessionId: string }[],
    notices: [] as { userId: string; notice: any }[],
    reservations: seed.reservations ?? {} as Record<string, any>,
    subs: seed.subs ?? {} as Record<string, any>,
    plans: {} as Record<string, any>,
    lapses: [] as any[],
    endedAsOf: [] as any[],
    invoices: [] as any[],
    addons: [] as any[],
    refunds: [] as any[],
    disputes: [] as any[],
    logs: [] as any[],
    duplicateRefunds: [] as any[],
    stripeSubs: {} as Record<string, { status: string; period: "monthly" | "six_month" | "twelve_month"; periodEnd: Date | null }>,   // what the payment provider holds
    refundFails: false,
    lapsedSubs: new Set<string>(),
    clock: 1000,
  };
  const prices: Record<string, any> = {
    price_f_m: { tier: "founding", period: "monthly", amountCents: 1700 },
    price_f_6: { tier: "founding", period: "six_month", amountCents: 7700 },
    price_f_12: { tier: "founding", period: "twelve_month", amountCents: 14700 },
    price_r_m: { tier: "regular", period: "monthly", amountCents: 9700 },
    price_addon_app: { addon: "application_review", amountCents: 49700 },
  };
  const deps: BillingDeps = {
    claimEvent: async (id) => { if (state.processed.has(id)) return false; state.processed.add(id); return true; },
    releaseEvent: async (id) => { state.processed.delete(id); }, completeEvent: async () => {},
    priceToPlan: (id) => prices[id] ?? null,
    findReservation: async (id) => state.reservations[id] ?? null,
    resolveReservation: async (id, r) => { state.reservations[id].resolution = r; },
    // Mirrors settle_plan_checkout (migration 0024): duplicate when another checkout of the member was paid while this one existed.
    settlePlanCheckout: async ({ userId, sessionId, tier, subscriptionId }) => {
      const now = ++state.clock;
      let r = state.reservations[sessionId];
      if (r && (r.resolution === "paid" || r.resolution === "duplicate")) return r.resolution;
      if (!r) r = state.reservations[sessionId] = { user_id: userId, claimed_tier: tier, resolution: null, created: now };
      const since = r.created ?? 0;
      const dup = Object.entries(state.reservations).some(([id, o]: [string, any]) => id !== sessionId && o.user_id === userId && o.resolution === "paid" && (o.resolvedAt ?? 0) >= since);
      Object.assign(r, { resolution: dup ? "duplicate" : "paid", resolvedAt: now, subscription_id: subscriptionId });
      return r.resolution;
    },
    refundDuplicateCheckout: async (c) => { if (state.refundFails) throw new Error("stripe refund failed"); state.duplicateRefunds.push(c); },
    isDuplicateSubscription: async (id) => Object.values(state.reservations).some((r: any) => r.subscription_id === id && r.resolution === "duplicate"),
    // Mirrors the real layer: the stored copy stops counting as active; the kept subscription is read from the provider.
    retireDuplicateSubscription: async (id) => { if (!state.subs[id]) return false; state.subs[id].status = "canceled"; return true; },
    getPlanSubscription: async (userId, dupId) => {
      const kept: any = Object.values(state.reservations).filter((r: any) => r.user_id === userId && r.resolution === "paid" && r.subscription_id && r.subscription_id !== dupId).sort((a: any, b: any) => (b.resolvedAt ?? 0) - (a.resolvedAt ?? 0))[0];
      const live = kept ? state.stripeSubs[kept.subscription_id] : null;
      return live ? { id: kept.subscription_id, ...live, founding: kept.claimed_tier === "founding", tier: kept.claimed_tier } : null;
    },
    hasOtherActiveSubscription: async (userId, exceptId) => Object.values(state.subs).some((s: any) => s.user_id === userId && s.id !== exceptId && isHeldSubscriptionStatus(s.status)),
    foundingSeatPaid: async (userId) => { state.sold.push(userId); },
    releaseFoundingHold: async (userId, sessionId) => { state.holdsReleased.push({ userId, sessionId }); },
    getSubscription: async (id) => state.subs[id] ?? null,
    // Mirrors upsert_subscription_event (migration 0026): refuses an older event and an incomplete event that
    // is not strictly newer than a held copy; a return to a held status reopens the lapse claim.
    upsertSubscription: async (s) => {
      const old = state.subs[s.id];
      const oldAt = old?.last_event_created ? new Date(old.last_event_created).getTime() : null;
      const nextAt = s.last_event_created ? new Date(s.last_event_created).getTime() : null;
      if (oldAt !== null && nextAt !== null && nextAt < oldAt) return false;
      if ((s.status === "incomplete" || s.status === "incomplete_expired") && isHeldSubscriptionStatus(old?.status) && oldAt !== null && nextAt !== null && nextAt <= oldAt) return false;
      if (isHeldSubscriptionStatus(s.status)) state.lapsedSubs.delete(s.id);
      state.subs[s.id] = s; return true;
    },
    getMembership: async () => null,
    applyPaidPlan: async (u, tier, period, founding, end) => { state.plans[u] = { tier, period, founding, end }; },
    // Mirrors lapse_plan_once (migration 0026): one lapse per end of a subscription.
    lapsePlan: async (u, keep, subId) => { if (state.lapsedSubs.has(subId)) return false; state.lapsedSubs.add(subId); state.lapses.push({ u, keep }); return true; },
    endPlanAsOf: async (u, founding, endedAt) => { state.endedAsOf.push({ u, founding, endedAt }); delete state.plans[u]; },
    upsertInvoice: async (inv) => { state.invoices.push(inv); },
    recordRefund: async (refund) => { state.refunds.push(refund); },
    recordDispute: async (dispute) => { state.disputes.push(dispute); },
    getCharge: async () => ({ invoiceId: "in_dispute", paymentIntentId: "pi_dispute", amount: 49700 }),
    recordAddon: async (u, kind, pi, amt, due) => { state.addons.push({ u, kind, pi, amt, due }); },
    businessDaysFrom,
    notify: async (userId, notice) => { state.notices.push({ userId, notice }); },
    log: async (a, d) => { state.logs.push({ a, d }); },
  };
  return { deps, state };
}

const t0 = 1_767_225_600; // 2026-01-01T00:00:00Z
const ev = (id: string, type: string, object: any, created = t0): StripeEventLike => ({ id, type, created, data: { object } });

describe("Stripe webhook handler", () => {
  it("applies a founding six-month plan once and ignores the duplicate delivery", async () => {
    const { deps, state } = fakeDeps({ reservations: { cs_1: { user_id: "u1", claimed_tier: "founding", resolution: null } } });
    const e = ev("evt_1", "checkout.session.completed", { id: "cs_1", mode: "subscription", metadata: { user_id: "u1", price_id: "price_f_6" } });
    const r1 = await handleStripeEvent(e, deps);
    const r2 = await handleStripeEvent(e, deps);
    expect(r1.note).toBe("plan applied: founding six_month");
    expect(r2.note).toBe("duplicate event ignored");
    expect(state.plans.u1.founding).toBe(true);
    expect(state.plans.u1.end.toISOString().slice(0, 10)).toBe("2026-07-01");
    expect(state.reservations.cs_1.resolution).toBe("paid");
    expect(state.sold).toEqual(["u1"]);   // the seat is sold once, even though the event arrived twice
    expect(state.logs).toHaveLength(1);
  });

  it("charges the 31st buyer the regular price because the seat decision was made at checkout", async () => {
    const { deps, state } = fakeDeps({ reservations: { cs_31: { user_id: "u31", claimed_tier: "regular", resolution: null } } });
    await handleStripeEvent(ev("evt_31", "checkout.session.completed", { id: "cs_31", mode: "subscription", metadata: { user_id: "u31", price_id: "price_r_m" } }), deps);
    expect(state.plans.u31).toMatchObject({ tier: "regular", founding: false, period: "monthly" });
    expect(state.sold).toHaveLength(0);   // a regular purchase never uses a founding seat
  });

  it("gives back only this checkout's hold when it expires unpaid, and only once", async () => {
    const { deps, state } = fakeDeps({ reservations: { cs_x: { user_id: "u2", claimed_tier: "founding", resolution: null } } });
    const r = await handleStripeEvent(ev("evt_x", "checkout.session.expired", { id: "cs_x" }), deps);
    expect(r.note).toContain("hold released");
    expect(state.holdsReleased).toEqual([{ userId: "u2", sessionId: "cs_x" }]);
    const again = await handleStripeEvent(ev("evt_x2", "checkout.session.expired", { id: "cs_x" }), deps);
    expect(again.note).toBe("no open reservation");
    expect(state.holdsReleased).toHaveLength(1);
  });

  it("does not release anything when an earlier checkout the member replaced expires", async () => {
    const { deps, state } = fakeDeps({ reservations: { cs_old: { user_id: "u2", claimed_tier: "founding", resolution: "released" } } });
    const r = await handleStripeEvent(ev("evt_old", "checkout.session.expired", { id: "cs_old" }), deps);
    expect(r.note).toBe("no open reservation");
    expect(state.holdsReleased).toHaveLength(0);
  });

  // Codex audit C1: the safeguard behind the checkout rules. Two paid checkouts for one member end as one plan and one charge.
  it("cancels and refunds a second paid checkout of the same member, and counts one seat", async () => {
    const { deps, state } = fakeDeps({ reservations: {
      cs_a: { user_id: "u1", claimed_tier: "founding", resolution: "released", created: 1 },   // replaced, yet still paid
      cs_b: { user_id: "u1", claimed_tier: "founding", resolution: null, created: 2 },
    } });
    const paid = (id: string, sub: string) => ev(`evt_${id}`, "checkout.session.completed", { id, mode: "subscription", subscription: sub, invoice: `in_${id}`, amount_total: 1700, metadata: { user_id: "u1", price_id: "price_f_m" } });
    const first = await handleStripeEvent(paid("cs_a", "sub_a"), deps);
    const second = await handleStripeEvent(paid("cs_b", "sub_b"), deps);
    expect(first.note).toBe("plan applied: founding monthly");
    expect(second.note).toBe("duplicate checkout: subscription canceled and payment refunded");
    expect(state.duplicateRefunds).toEqual([{ sessionId: "cs_b", subscriptionId: "sub_b", invoiceId: "in_cs_b", paymentIntentId: null, amountTotal: 1700 }]);
    expect(state.sold).toEqual(["u1"]);
    expect(state.notices.filter((n) => n.notice.kind === "plan_purchased")).toHaveLength(1);
    expect(state.logs.map((l) => l.a)).toEqual(["plan_purchased", "duplicate_checkout_refunded"]);
    expect(state.reservations.cs_a.resolution).toBe("paid"); expect(state.reservations.cs_b.resolution).toBe("duplicate");
  });

  it("retries the duplicate refund until Stripe confirms it, with the same verdict", async () => {
    const { deps, state } = fakeDeps({ reservations: { cs_a: { user_id: "u1", claimed_tier: "regular", resolution: "paid", created: 1, resolvedAt: 5 }, cs_b: { user_id: "u1", claimed_tier: "regular", resolution: null, created: 2 } } });
    const e = ev("evt_b", "checkout.session.completed", { id: "cs_b", mode: "subscription", subscription: "sub_b", invoice: "in_b", amount_total: 9700, metadata: { user_id: "u1", price_id: "price_r_m" } });
    state.refundFails = true;
    await expect(handleStripeEvent(e, deps)).rejects.toThrow("stripe refund failed");
    expect(state.plans.u1).toBeUndefined();
    state.refundFails = false;
    const r = await handleStripeEvent(e, deps);
    expect(r.note).toContain("duplicate checkout"); expect(state.duplicateRefunds).toHaveLength(1); expect(state.plans.u1).toBeUndefined();
  });

  it("a paid checkout that was never recorded is still judged against the member's other checkout", async () => {
    const { deps, state } = fakeDeps();
    const paid = (id: string) => ev(`evt_${id}`, "checkout.session.completed", { id, mode: "subscription", subscription: `sub_${id}`, invoice: `in_${id}`, amount_total: 9700, metadata: { user_id: "u9", price_id: "price_r_m" } });
    await handleStripeEvent(paid("cs_orphan"), deps);
    expect(state.plans.u9).toMatchObject({ tier: "regular" });
    state.reservations.cs_next = { user_id: "u9", claimed_tier: "regular", resolution: null, created: 0 };   // existed before the first was paid
    const r = await handleStripeEvent(paid("cs_next"), deps);
    expect(r.note).toContain("duplicate checkout"); expect(state.duplicateRefunds.map((d) => d.sessionId)).toEqual(["cs_next"]);
  });

  it("a later purchase after the first plan ended is a normal purchase, not a duplicate", async () => {
    const { deps, state } = fakeDeps({ reservations: { cs_2025: { user_id: "u1", claimed_tier: "regular", resolution: "paid", created: 1, resolvedAt: 2 }, cs_2026: { user_id: "u1", claimed_tier: "regular", resolution: null, created: 500 } } });
    const r = await handleStripeEvent(ev("evt_2026", "checkout.session.completed", { id: "cs_2026", mode: "subscription", subscription: "sub_2026", metadata: { user_id: "u1", price_id: "price_r_m" } }), deps);
    expect(r.note).toBe("plan applied: regular monthly"); expect(state.duplicateRefunds).toHaveLength(0);
  });

  it("stores Stripe unpaid status and ends the plan", async () => {
    const { deps, state } = fakeDeps({ subs: { sub_unpaid: { id: "sub_unpaid", user_id: "u1", stripe_customer_id: "cus_1", status: "past_due", plan: "regular", billing_period: "monthly", founding_price: false, price_id: "price_r_m", amount_cents: 9700, current_period_end: new Date(t0 * 1000).toISOString(), cancel_at: null, canceled_at: null, last_event_created: null } } });
    const r = await handleStripeEvent(ev("evt_unpaid", "customer.subscription.updated", { id: "sub_unpaid", customer: "cus_1", status: "unpaid", metadata: { user_id: "u1" }, items: { data: [{ price: { id: "price_r_m" }, current_period_end: t0 }] } }), deps);
    expect(r.note).toContain("lapsed"); expect(state.subs.sub_unpaid.status).toBe("unpaid"); expect(state.lapses).toHaveLength(1);
  });

  it("lapses and emails only once when later events keep reporting an ended subscription", async () => {
    const { deps, state } = fakeDeps({ subs: { sub_unpaid: { id: "sub_unpaid", user_id: "u1", stripe_customer_id: "cus_1", status: "past_due", plan: "founding", billing_period: "monthly", founding_price: true, price_id: "price_f_m", amount_cents: 1700, current_period_end: new Date(t0 * 1000).toISOString(), cancel_at: null, canceled_at: null, last_event_created: null } } });
    const event = (id: string, status: string, created: number) => ev(id, "customer.subscription.updated", { id: "sub_unpaid", customer: "cus_1", status, metadata: { user_id: "u1" }, items: { data: [{ price: { id: "price_f_m" }, current_period_end: t0 }] } }, created);
    await handleStripeEvent(event("evt_unpaid_first", "unpaid", t0), deps);
    await handleStripeEvent(event("evt_unpaid_again", "unpaid", t0 + 86400), deps);
    await handleStripeEvent(event("evt_canceled_later", "canceled", t0 + 2 * 86400), deps);
    expect(state.lapses).toEqual([{ u: "u1", keep: true }]);
    expect(state.notices.filter((n) => n.notice.kind === "plan_ended")).toHaveLength(1);
  });

  it("lapses again when a subscription that recovered ends a second time", async () => {
    const { deps, state } = fakeDeps({ subs: { sub_unpaid: { id: "sub_unpaid", user_id: "u1", stripe_customer_id: "cus_1", status: "past_due", plan: "founding", billing_period: "monthly", founding_price: true, price_id: "price_f_m", amount_cents: 1700, current_period_end: new Date(t0 * 1000).toISOString(), cancel_at: null, canceled_at: null, last_event_created: null } } });
    const event = (id: string, status: string, created: number, periodEnd = t0) => ev(id, "customer.subscription.updated", { id: "sub_unpaid", customer: "cus_1", status, metadata: { user_id: "u1" }, items: { data: [{ price: { id: "price_f_m" }, current_period_end: periodEnd }] } }, created);
    await handleStripeEvent(event("evt_end_1", "unpaid", t0), deps);
    await handleStripeEvent(event("evt_paid_again", "active", t0 + 86400, t0 + 31 * 86400), deps);
    const again = await handleStripeEvent(event("evt_end_2", "unpaid", t0 + 40 * 86400, t0 + 31 * 86400), deps);
    expect(again.note).toContain("lapsed"); expect(state.lapses).toHaveLength(2);
    expect(state.notices.filter((n) => n.notice.kind === "plan_ended")).toHaveLength(2);
  });

  it("refuses an event older than the stored copy even when the write is what catches it", async () => {
    const { deps, state } = fakeDeps();
    const sub = (status: string) => ({ id: "sub_race", customer: "cus_1", status, metadata: { user_id: "u1" }, items: { data: [{ price: { id: "price_r_m" }, current_period_end: t0 + 86400 }] } });
    // Both events read the store before either writes, as two webhook deliveries handled at the same time do.
    const read = deps.getSubscription; let release!: () => void; const gate = new Promise<void>((r) => { release = r; });
    let reads = 0; deps.getSubscription = async (id) => { const v = await read(id); if (++reads === 1) await gate; return v; };
    const late = handleStripeEvent(ev("evt_created", "customer.subscription.created", sub("incomplete"), t0), deps);
    await handleStripeEvent(ev("evt_active", "customer.subscription.updated", sub("active"), t0 + 1), deps);
    release(); const r = await late;
    expect(r.note).toContain("newer state is already stored"); expect(state.subs.sub_race.status).toBe("active");
  });

  it("keeps a held status when an incomplete created event is late with the same timestamp", async () => {
    const heldAt = new Date(t0 * 1000).toISOString();
    const { deps, state } = fakeDeps({ subs: { sub_new: { id: "sub_new", user_id: "u1", stripe_customer_id: "cus_1", status: "active", plan: "regular", billing_period: "monthly", founding_price: false, price_id: "price_r_m", amount_cents: 9700, current_period_end: new Date((t0 + 86400) * 1000).toISOString(), cancel_at: null, canceled_at: null, last_event_created: heldAt } } });
    const r = await handleStripeEvent(ev("evt_incomplete_same_second", "customer.subscription.created", { id: "sub_new", customer: "cus_1", status: "incomplete", metadata: { user_id: "u1" }, items: { data: [{ price: { id: "price_r_m" }, current_period_end: t0 + 86400 }] } }), deps);
    expect(r.note).toContain("incomplete event cannot replace"); expect(state.subs.sub_new.status).toBe("active");
  });

  it("records invoices with no stored subscription without violating the invoice FK", async () => {
    const { deps, state } = fakeDeps();
    await handleStripeEvent(ev("evt_invoice_first", "invoice.paid", { id: "in_first", subscription: "sub_not_stored", metadata: { user_id: "u1" }, amount_paid: 9700 }), deps);
    expect(state.invoices).toHaveLength(1); expect(state.invoices[0]).toMatchObject({ user_id: "u1", subscription_id: null });
  });

  it("records duplicate subscription invoices without linking the retired duplicate", async () => {
    const { deps, state } = fakeDeps({ reservations: { cs_dup: { user_id: "u1", claimed_tier: "regular", resolution: "duplicate", subscription_id: "sub_dup" } } });
    await handleStripeEvent(ev("evt_invoice_dup", "invoice.paid", { id: "in_dup", subscription: "sub_dup", metadata: { user_id: "u1" }, amount_paid: 9700 }), deps);
    expect(state.invoices[0].subscription_id).toBeNull();
  });

  it("the subscription of a refunded duplicate never grants, extends or ends the member's plan", async () => {
    const { deps, state } = fakeDeps({ reservations: { cs_b: { user_id: "u1", claimed_tier: "founding", resolution: "duplicate", subscription_id: "sub_b" } } });
    const sub = (id: string, type: string, status: string, metadata: any) => ev(`evt_${type}_${id}`, type, { id, customer: "cus_1", status, metadata, items: { data: [{ price: { id: "price_f_12" }, current_period_end: t0 + 365 * 86400 }] } });
    const created = await handleStripeEvent(sub("sub_b", "customer.subscription.created", "active", { user_id: "u1" }), deps);
    const deleted = await handleStripeEvent(sub("sub_b", "customer.subscription.deleted", "canceled", { user_id: "u1" }), deps);
    const flagged = await handleStripeEvent(sub("sub_c", "customer.subscription.deleted", "canceled", { user_id: "u1", duplicate_checkout: "1" }), deps);
    for (const r of [created, deleted, flagged]) expect(r.note).toBe("duplicate checkout subscription ignored");
    expect(state.plans.u1).toBeUndefined(); expect(state.lapses).toHaveLength(0); expect(state.subs.sub_b).toBeUndefined(); expect(state.notices).toHaveLength(0);
  });

  // Codex re-audit B1: the duplicate's subscription event can be applied before its checkout is settled as a duplicate.
  describe("a duplicate subscription that was applied before its checkout was settled", () => {
    const day = 86400;
    const subEv = (id: string, type: string, status: string, price: string, end: number, created = t0) => ev(`evt_${type}_${id}_${created}`, type, { id, customer: "cus_1", status, metadata: { user_id: "u1" }, items: { data: [{ price: { id: price }, current_period_end: end }] } }, created);
    const paid = (id: string, sub: string, price: string) => ev(`evt_${id}`, "checkout.session.completed", { id, mode: "subscription", subscription: sub, invoice: `in_${id}`, amount_total: 1700, metadata: { user_id: "u1", price_id: price } });
    const seed = () => fakeDeps({ reservations: {
      cs_a: { user_id: "u1", claimed_tier: "founding", resolution: "released", created: 1 },
      cs_b: { user_id: "u1", claimed_tier: "regular", resolution: null, created: 2 },
    } });
    const endA = t0 + 30 * day, endB = t0 + 365 * day;

    it("puts the plan back to the kept subscription: tier, period, founding price and end date", async () => {
      const { deps, state } = seed();
      state.stripeSubs.sub_a = { status: "active", period: "monthly", periodEnd: new Date(endA * 1000) };
      await handleStripeEvent(paid("cs_a", "sub_a", "price_f_m"), deps);
      await handleStripeEvent(subEv("sub_a", "customer.subscription.created", "active", "price_f_m", endA), deps);
      // the duplicate's subscription event lands first and overwrites the plan
      await handleStripeEvent(subEv("sub_b", "customer.subscription.created", "active", "price_f_12", endB), deps);
      expect(state.plans.u1.end.toISOString()).toBe(new Date(endB * 1000).toISOString());
      const r = await handleStripeEvent(paid("cs_b", "sub_b", "price_f_12"), deps);
      expect(r.note).toBe("duplicate checkout: subscription canceled and payment refunded");
      expect(state.plans.u1).toEqual({ tier: "founding", period: "monthly", founding: true, end: new Date(endA * 1000) });
      expect(state.subs.sub_b.status).toBe("canceled"); expect(state.subs.sub_a.status).toBe("active");
      expect(state.duplicateRefunds).toHaveLength(1); expect(state.sold).toEqual(["u1"]);
      expect(state.logs.map((l) => l.a)).toEqual(["plan_purchased", "duplicate_checkout_plan_restored", "duplicate_checkout_refunded"]);
      // later events of the duplicate change nothing
      const late = await handleStripeEvent(subEv("sub_b", "customer.subscription.updated", "active", "price_f_12", endB, t0 + 5), deps);
      expect(late.note).toBe("duplicate checkout subscription ignored");
      expect(state.plans.u1.end).toEqual(new Date(endA * 1000));
    });

    it("works when the kept subscription's own event has not arrived yet", async () => {
      const { deps, state } = seed();
      state.stripeSubs.sub_a = { status: "active", period: "monthly", periodEnd: new Date(endA * 1000) };
      await handleStripeEvent(paid("cs_a", "sub_a", "price_f_m"), deps);
      await handleStripeEvent(subEv("sub_b", "customer.subscription.created", "active", "price_f_12", endB), deps);
      await handleStripeEvent(paid("cs_b", "sub_b", "price_f_12"), deps);
      expect(state.plans.u1).toEqual({ tier: "founding", period: "monthly", founding: true, end: new Date(endA * 1000) });
    });

    it("restores the plan even while the refund keeps failing, and again on the retry", async () => {
      const { deps, state } = seed();
      state.stripeSubs.sub_a = { status: "active", period: "monthly", periodEnd: new Date(endA * 1000) };
      await handleStripeEvent(paid("cs_a", "sub_a", "price_f_m"), deps);
      await handleStripeEvent(subEv("sub_b", "customer.subscription.created", "active", "price_f_12", endB), deps);
      state.refundFails = true;
      await expect(handleStripeEvent(paid("cs_b", "sub_b", "price_f_12"), deps)).rejects.toThrow("stripe refund failed");
      expect(state.plans.u1.end).toEqual(new Date(endA * 1000));
      state.refundFails = false;
      await handleStripeEvent(paid("cs_b", "sub_b", "price_f_12"), deps);
      expect(state.plans.u1.end).toEqual(new Date(endA * 1000)); expect(state.duplicateRefunds).toHaveLength(1);
    });

    it("the stale copy of the duplicate does not keep the plan alive when the kept subscription ends", async () => {
      const { deps, state } = seed();
      state.stripeSubs.sub_a = { status: "active", period: "monthly", periodEnd: new Date(endA * 1000) };
      await handleStripeEvent(paid("cs_a", "sub_a", "price_f_m"), deps);
      await handleStripeEvent(subEv("sub_a", "customer.subscription.created", "active", "price_f_m", endA), deps);
      await handleStripeEvent(subEv("sub_b", "customer.subscription.created", "active", "price_f_12", endB), deps);
      await handleStripeEvent(paid("cs_b", "sub_b", "price_f_12"), deps);
      const ended = await handleStripeEvent(subEv("sub_a", "customer.subscription.deleted", "canceled", "price_f_m", endA, endA), deps);
      expect(ended.note).toContain("lapsed"); expect(state.lapses).toEqual([{ u: "u1", keep: true }]);
    });

    it("a subscription event that races the settlement undoes itself", async () => {
      const { deps, state } = seed();
      state.stripeSubs.sub_a = { status: "active", period: "monthly", periodEnd: new Date(endA * 1000) };
      await handleStripeEvent(paid("cs_a", "sub_a", "price_f_m"), deps);
      // the event passes the first duplicate check, then the checkout is settled as a duplicate before it writes
      const original = deps.isDuplicateSubscription; let calls = 0;
      deps.isDuplicateSubscription = async (id) => {
        if (id === "sub_b" && ++calls === 1) { const first = await original(id); await handleStripeEvent(paid("cs_b", "sub_b", "price_f_12"), deps); return first; }
        return original(id);
      };
      const r = await handleStripeEvent(subEv("sub_b", "customer.subscription.created", "active", "price_f_12", endB), deps);
      expect(r.note).toBe("duplicate checkout subscription undone");
      expect(state.plans.u1).toEqual({ tier: "founding", period: "monthly", founding: true, end: new Date(endA * 1000) });
      expect(state.subs.sub_b.status).toBe("canceled");
    });

    // Codex re-audit 3, B1: a kept subscription in dunning is still the member's plan.
    it("puts the plan back to a kept subscription that is past due, and leaves its dunning state alone", async () => {
      const { deps, state } = seed();
      state.stripeSubs.sub_a = { status: "active", period: "monthly", periodEnd: new Date(endA * 1000) };
      await handleStripeEvent(paid("cs_a", "sub_a", "price_f_m"), deps);
      await handleStripeEvent(subEv("sub_a", "customer.subscription.created", "active", "price_f_m", endA), deps);
      await handleStripeEvent(subEv("sub_a", "customer.subscription.updated", "past_due", "price_f_m", endA, t0 + 10), deps);
      state.stripeSubs.sub_a.status = "past_due";
      await handleStripeEvent(subEv("sub_b", "customer.subscription.created", "active", "price_r_m", endB, t0 + 20), deps);
      expect(state.plans.u1).toEqual({ tier: "regular", period: "monthly", founding: false, end: new Date(endB * 1000) });
      await handleStripeEvent(paid("cs_b", "sub_b", "price_r_m"), deps);
      expect(state.plans.u1).toEqual({ tier: "founding", period: "monthly", founding: true, end: new Date(endA * 1000) });
      expect(state.subs.sub_a.status).toBe("past_due"); expect(state.subs.sub_b.status).toBe("canceled");
      expect(state.lapses).toHaveLength(0); expect(state.endedAsOf).toHaveLength(0);
      const actions = state.logs.map((l) => l.a);
      expect(actions).toContain("duplicate_checkout_plan_restored"); expect(actions).not.toContain("duplicate_checkout_plan_unreconciled");
    });

    // Codex re-audit 3, B2: the 30-day founding rule is judged from the kept subscription's period end.
    const endedKept = async (keptEnd: number, keptPrice = "price_f_m", dupPrice = "price_f_12") => {
      const s = seed();
      if (keptPrice === "price_r_m") s.state.reservations.cs_a.claimed_tier = "regular";
      s.state.stripeSubs.sub_a = { status: "canceled", period: "monthly", periodEnd: new Date(keptEnd * 1000) };
      await handleStripeEvent(paid("cs_a", "sub_a", keptPrice), s.deps);
      await handleStripeEvent(subEv("sub_b", "customer.subscription.created", "active", dupPrice, endB), s.deps);
      await handleStripeEvent(paid("cs_b", "sub_b", dupPrice), s.deps);
      return s.state;
    };

    it("ends the plan and keeps the founding price when the kept subscription ended 30 days ago or less", async () => {
      const state = await endedKept(t0 - 30 * day);
      expect(state.endedAsOf).toEqual([{ u: "u1", founding: true, endedAt: new Date((t0 - 30 * day) * 1000) }]);
      expect(state.plans.u1).toBeUndefined(); expect(state.lapses).toHaveLength(0);
      expect(state.logs.find((l) => l.a === "duplicate_checkout_plan_restored").d).toMatchObject({ lapsed: true, keepsFounding: true });
    });

    it("ends the plan and drops the founding price when the kept subscription ended more than 30 days ago", async () => {
      const state = await endedKept(t0 - 31 * day);
      expect(state.endedAsOf).toEqual([{ u: "u1", founding: false, endedAt: new Date((t0 - 31 * day) * 1000) }]);
      expect(state.plans.u1).toBeUndefined();
    });

    it("never hands the duplicate's founding flag to a member whose kept subscription was regular", async () => {
      const state = await endedKept(t0 - 2 * day, "price_r_m", "price_f_12");
      expect(state.endedAsOf).toEqual([{ u: "u1", founding: false, endedAt: new Date((t0 - 2 * day) * 1000) }]);
    });

    it("does not date the end of the plan in the future when the kept subscription was canceled mid-period", async () => {
      const state = await endedKept(endA);
      expect(state.endedAsOf).toEqual([{ u: "u1", founding: true, endedAt: new Date(t0 * 1000) }]);
    });

    // Codex re-audit 4, B3: another subscription that is past due (or active, or trialing) still holds the plan.
    it.each(["past_due", "active", "trialing"])("does not end the plan when the kept subscription ended but another subscription is %s", async (status) => {
      const s = seed();
      s.state.stripeSubs.sub_a = { status: "canceled", period: "monthly", periodEnd: new Date((t0 - 2 * day) * 1000) };
      await handleStripeEvent(paid("cs_a", "sub_a", "price_f_m"), s.deps);
      s.state.subs.sub_c = { id: "sub_c", user_id: "u1", status, plan: "founding", founding_price: true };
      await handleStripeEvent(subEv("sub_b", "customer.subscription.created", "active", "price_f_12", endB), s.deps);
      await handleStripeEvent(paid("cs_b", "sub_b", "price_f_12"), s.deps);
      expect(s.state.endedAsOf).toHaveLength(0); expect(s.state.lapses).toHaveLength(0);
      expect(s.state.plans.u1).toBeDefined(); expect(s.state.subs.sub_b.status).toBe("canceled");
      expect(s.state.logs.find((l) => l.a === "duplicate_checkout_plan_restored").d).toMatchObject({ lapsed: false, anotherActive: true });
    });

    it.each(["canceled", "paused", "expired"])("still ends the plan when the member's only other subscription is %s", async (status) => {
      const s = seed();
      s.state.stripeSubs.sub_a = { status: "canceled", period: "monthly", periodEnd: new Date((t0 - 2 * day) * 1000) };
      await handleStripeEvent(paid("cs_a", "sub_a", "price_f_m"), s.deps);
      s.state.subs.sub_c = { id: "sub_c", user_id: "u1", status, plan: "founding", founding_price: true };
      await handleStripeEvent(subEv("sub_b", "customer.subscription.created", "active", "price_f_12", endB), s.deps);
      await handleStripeEvent(paid("cs_b", "sub_b", "price_f_12"), s.deps);
      expect(s.state.endedAsOf).toHaveLength(1); expect(s.state.plans.u1).toBeUndefined();
    });

    it("a normal subscription end does not lapse the plan while another subscription is past due", async () => {
      const { deps, state } = seed();
      await handleStripeEvent(paid("cs_a", "sub_a", "price_f_m"), deps);
      state.subs.sub_c = { id: "sub_c", user_id: "u1", status: "past_due", plan: "founding", founding_price: true };
      const held = await handleStripeEvent(subEv("sub_a", "customer.subscription.deleted", "canceled", "price_f_m", endA, endA), deps);
      expect(held.note).toBe("ended subscription ignored; another subscription still holds the plan");
      expect(state.lapses).toHaveLength(0); expect(state.notices.filter((n) => n.notice.kind === "plan_ended")).toHaveLength(0);
      state.subs.sub_c.status = "canceled";   // once that one ends too, the plan lapses
      const ended = await handleStripeEvent(subEv("sub_a", "customer.subscription.deleted", "canceled", "price_f_m", endA, endA + 1), deps);
      expect(ended.note).toContain("lapsed"); expect(state.lapses).toHaveLength(1);
    });

    it("only logs when there is nothing to restore from", async () => {
      const b = seed();   // the provider has no record of the kept subscription
      await handleStripeEvent(paid("cs_a", "sub_a", "price_f_m"), b.deps);
      await handleStripeEvent(subEv("sub_b", "customer.subscription.created", "active", "price_f_12", endB), b.deps);
      await handleStripeEvent(paid("cs_b", "sub_b", "price_f_12"), b.deps);
      expect(b.state.lapses).toHaveLength(0); expect(b.state.endedAsOf).toHaveLength(0);
      expect(b.state.logs.map((l) => l.a)).toContain("duplicate_checkout_plan_unreconciled");
      const c = seed();   // past due, but the provider gives no period end
      c.state.stripeSubs.sub_a = { status: "past_due", period: "monthly", periodEnd: null };
      await handleStripeEvent(paid("cs_a", "sub_a", "price_f_m"), c.deps);
      await handleStripeEvent(subEv("sub_b", "customer.subscription.created", "active", "price_f_12", endB), c.deps);
      await handleStripeEvent(paid("cs_b", "sub_b", "price_f_12"), c.deps);
      expect(c.state.endedAsOf).toHaveLength(0); expect(c.state.logs.map((l) => l.a)).toContain("duplicate_checkout_plan_unreconciled");
    });

    it("leaves the plan alone when the duplicate never wrote anything", async () => {
      const { deps, state } = seed();
      await handleStripeEvent(paid("cs_a", "sub_a", "price_f_m"), deps);
      const before = { ...state.plans.u1 };
      await handleStripeEvent(paid("cs_b", "sub_b", "price_f_12"), deps);
      expect(state.plans.u1).toEqual(before); expect(state.logs.map((l) => l.a)).toEqual(["plan_purchased", "duplicate_checkout_refunded"]);
    });
  });

  it("ignores an older subscription event that arrives after a newer one", async () => {
    const { deps, state } = fakeDeps();
    const newer = ev("evt_n", "customer.subscription.updated", { id: "sub_1", customer: "cus_1", status: "active", metadata: { user_id: "u3" }, items: { data: [{ price: { id: "price_f_m" }, current_period_end: t0 + 30 * 86400 }] } }, t0 + 100);
    const older = ev("evt_o", "customer.subscription.updated", { id: "sub_1", customer: "cus_1", status: "past_due", metadata: { user_id: "u3" }, items: { data: [{ price: { id: "price_f_m" } }] } }, t0 + 50);
    await handleStripeEvent(newer, deps);
    const r = await handleStripeEvent(older, deps);
    expect(r.note).toBe("older event ignored");
    expect(state.subs.sub_1.status).toBe("active");
  });

  it("reads Basil subscription item period end and never uses event time for an active plan", async () => {
    const { deps, state } = fakeDeps();
    const end = t0 + 45 * 86400;
    await handleStripeEvent(ev("evt_basil", "customer.subscription.updated", {
      id: "sub_basil", customer: "cus_basil", status: "active", metadata: { user_id: "u_basil" },
      items: { data: [{ price: { id: "price_f_m" }, current_period_end: end }] },
    }, t0 + 10), deps);
    expect(state.subs.sub_basil.current_period_end).toBe(new Date(end * 1000).toISOString());
    expect(state.plans.u_basil.end.toISOString()).toBe(new Date(end * 1000).toISOString());
  });

  it("does not grant access for an unpaid checkout completion", async () => {
    const { deps, state } = fakeDeps();
    const result = await handleStripeEvent(ev("evt_unpaid", "checkout.session.completed", {
      id: "cs_unpaid", mode: "subscription", payment_status: "unpaid", metadata: { user_id: "u_unpaid", price_id: "price_f_m" },
    }), deps);
    expect(result.note).toBe("checkout payment is not settled");
    expect(state.plans.u_unpaid).toBeUndefined();
  });

  it("keeps the founding price on a lapse of 30 days or less and drops it after", async () => {
    const { deps, state } = fakeDeps();
    const base = { id: "sub_2", customer: "cus_2", status: "canceled", metadata: { user_id: "u4" }, items: { data: [{ price: { id: "price_f_m" } }] } };
    await handleStripeEvent(ev("evt_a", "customer.subscription.deleted", { ...base, current_period_end: t0 - 10 * 86400 }, t0), deps);
    await handleStripeEvent(ev("evt_b", "customer.subscription.deleted", { ...base, id: "sub_3", current_period_end: t0 - 45 * 86400 }, t0), deps);
    expect(state.lapses[0].keep).toBe(true);
    expect(state.lapses[1].keep).toBe(false);
  });

  it("records a $497 add-on with a due date five business days out", async () => {
    const { deps, state } = fakeDeps();
    // 2026-11-06 is a Friday: five business days later is Friday 13 November
    const friday = Math.floor(Date.UTC(2026, 10, 6, 12) / 1000);
    await handleStripeEvent(ev("evt_add", "checkout.session.completed", { id: "cs_add", mode: "payment", payment_intent: "pi_1", metadata: { user_id: "u5", price_id: "price_addon_app" } }, friday), deps);
    expect(state.addons[0]).toMatchObject({ u: "u5", kind: "application_review", amt: 49700 });
    expect(state.addons[0].due.toISOString().slice(0, 10)).toBe("2026-11-13");
  });

  it("records paid and failed invoices against the member", async () => {
    const { deps, state } = fakeDeps({ subs: { sub_9: { user_id: "u9" } } });
    await handleStripeEvent(ev("evt_i1", "invoice.paid", { id: "in_1", subscription: "sub_9", amount_paid: 1700, tax: 85, status: "paid", hosted_invoice_url: "https://x" }), deps);
    await handleStripeEvent(ev("evt_i2", "invoice.payment_failed", { id: "in_2", subscription: "sub_9", amount_paid: 0, status: "open" }), deps);
    expect(state.invoices).toHaveLength(2);
    expect(state.invoices[0]).toMatchObject({ user_id: "u9", amount_paid_cents: 1700, tax_cents: 85 });
    expect(state.invoices[1].paid_at).toBeNull();
  });

  it("records refunds and disputes", async () => {
    const { deps, state } = fakeDeps();
    await handleStripeEvent(ev("evt_refund", "charge.refunded", { invoice: "in_refund", payment_intent: "pi_refund", amount_refunded: 49700 }), deps);
    await handleStripeEvent(ev("evt_dispute", "charge.dispute.created", { charge: "ch_dispute", amount: 49700, status: "needs_response" }), deps);
    expect(state.refunds[0]).toMatchObject({ invoiceId: "in_refund", paymentIntentId: "pi_refund", amountRefunded: 49700 });
    expect(state.disputes[0]).toMatchObject({ invoiceId: "in_dispute", paymentIntentId: "pi_dispute", status: "disputed" });
  });

  it("releases the event claim when handling fails so Stripe can retry", async () => {
    const { deps, state } = fakeDeps();
    const broken = { ...deps, applyPaidPlan: async () => { throw new Error("temporary database failure"); } };
    const event = ev("evt_retry", "checkout.session.completed", { id: "cs_retry", mode: "subscription", metadata: { user_id: "u_retry", price_id: "price_f_m" } });
    await expect(handleStripeEvent(event, broken)).rejects.toThrow("temporary database failure");
    expect(state.processed.has("evt_retry")).toBe(false);
  });

  it("never applies a plan for a session without a user", async () => {
    const { deps, state } = fakeDeps();
    const r = await handleStripeEvent(ev("evt_nou", "checkout.session.completed", { id: "cs_nou", mode: "subscription", metadata: { price_id: "price_f_m" } }), deps);
    expect(r.note).toBe("no user on session");
    expect(Object.keys(state.plans)).toHaveLength(0);
  });
});

// Codex re-audit 4, B3: one list decides which subscriptions still hold a plan, and the data layer reads it.
describe("held subscription statuses", () => {
  it("counts active, trialing and past due, and nothing else", () => {
    expect([...HELD_SUBSCRIPTION_STATUSES].sort()).toEqual(["active", "past_due", "trialing"]);
    for (const s of ["canceled", "paused", "expired", "unpaid", "incomplete", "incomplete_expired", "", null, undefined]) expect(isHeldSubscriptionStatus(s)).toBe(false);
  });
  it("the data layer filters stored subscriptions with that list, never its own", () => {
    const src = readFileSync(new URL("../lib/billing/deps.ts", import.meta.url), "utf8");
    const filters = src.match(/\.in\("status",[^)]*\)/g) ?? [];
    expect(filters).toHaveLength(2);
    for (const f of filters) expect(f).toBe('.in("status", [...HELD_SUBSCRIPTION_STATUSES])');
    expect(src).toMatch(/hasOtherActiveSubscription\(userId, exceptId\) \{\s*const rows = [^\n]*HELD_SUBSCRIPTION_STATUSES/);
  });
});

describe("businessDaysFrom", () => {
  it("skips weekends", () => {
    expect(businessDaysFrom(new Date("2026-11-06T12:00:00Z"), 5).toISOString().slice(0, 10)).toBe("2026-11-13");
    expect(businessDaysFrom(new Date("2026-11-03T12:00:00Z"), 3).toISOString().slice(0, 10)).toBe("2026-11-06");
  });
});
