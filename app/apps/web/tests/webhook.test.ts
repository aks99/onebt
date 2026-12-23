import { describe, it, expect } from "vitest";
import { handleStripeEvent, businessDaysFrom, type BillingDeps, type StripeEventLike } from "@/lib/billing/webhook";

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
    invoices: [] as any[],
    addons: [] as any[],
    refunds: [] as any[],
    disputes: [] as any[],
    logs: [] as any[],
    duplicateRefunds: [] as any[],
    refundFails: false,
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
    foundingSeatPaid: async (userId) => { state.sold.push(userId); },
    releaseFoundingHold: async (userId, sessionId) => { state.holdsReleased.push({ userId, sessionId }); },
    getSubscription: async (id) => state.subs[id] ?? null,
    upsertSubscription: async (s) => { state.subs[s.id] = s; },
    getMembership: async () => null,
    applyPaidPlan: async (u, tier, period, founding, end) => { state.plans[u] = { tier, period, founding, end }; },
    lapsePlan: async (u, keep) => { state.lapses.push({ u, keep }); },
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

  it("the subscription of a refunded duplicate never grants, extends or ends the member's plan", async () => {
    const { deps, state } = fakeDeps({ reservations: { cs_b: { user_id: "u1", claimed_tier: "founding", resolution: "duplicate", subscription_id: "sub_b" } } });
    const sub = (id: string, type: string, status: string, metadata: any) => ev(`evt_${type}_${id}`, type, { id, customer: "cus_1", status, metadata, items: { data: [{ price: { id: "price_f_12" }, current_period_end: t0 + 365 * 86400 }] } });
    const created = await handleStripeEvent(sub("sub_b", "customer.subscription.created", "active", { user_id: "u1" }), deps);
    const deleted = await handleStripeEvent(sub("sub_b", "customer.subscription.deleted", "canceled", { user_id: "u1" }), deps);
    const flagged = await handleStripeEvent(sub("sub_c", "customer.subscription.deleted", "canceled", { user_id: "u1", duplicate_checkout: "1" }), deps);
    for (const r of [created, deleted, flagged]) expect(r.note).toBe("duplicate checkout subscription ignored");
    expect(state.plans.u1).toBeUndefined(); expect(state.lapses).toHaveLength(0); expect(state.subs.sub_b).toBeUndefined(); expect(state.notices).toHaveLength(0);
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

describe("businessDaysFrom", () => {
  it("skips weekends", () => {
    expect(businessDaysFrom(new Date("2026-11-06T12:00:00Z"), 5).toISOString().slice(0, 10)).toBe("2026-11-13");
    expect(businessDaysFrom(new Date("2026-11-03T12:00:00Z"), 3).toISOString().slice(0, 10)).toBe("2026-11-06");
  });
});
