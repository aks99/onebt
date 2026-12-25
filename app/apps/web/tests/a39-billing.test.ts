import { beforeEach, describe, expect, it, vi } from "vitest";
import { CheckoutError, createPlanCheckoutWith, type CheckoutDeps } from "@/lib/billing/checkout";
import { realDeps } from "@/lib/billing/deps";
import { handleStripeEvent, invoiceCoverage, type BillingDeps, type StripeEventLike, type SubscriptionMirror } from "@/lib/billing/webhook";
import { POST as billingCheckout } from "@/app/api/billing/checkout/route";

// Astra 6.3 audit, group A (billing): A1-H1, A1-H2, A1-M2 (the app part), A1-H3 and A1-M3.
// Stripe and the database are replaced. webhook.ts, deps.ts, checkout.ts and the route are the real ones.

const mocks = vi.hoisted(() => ({
  from: vi.fn(), rpc: vi.fn(), reportError: vi.fn(), user: { current: { id: "member", email: "member@example.com" } as { id: string; email?: string } | null },
  stripe: {
    checkout: { sessions: { create: vi.fn(), retrieve: vi.fn(), expire: vi.fn() } },
    subscriptions: { retrieve: vi.fn() },
    invoicePayments: { list: vi.fn() },
  },
}));
vi.mock("stripe", () => ({ default: class { constructor() { return mocks.stripe; } } }));
vi.mock("@/lib/supabase/admin", () => ({ supabaseAdmin: () => ({ from: mocks.from, rpc: mocks.rpc }) }));
vi.mock("@/lib/supabase/server", () => ({ currentUser: async () => mocks.user.current }));
vi.mock("@/lib/errors/report", () => ({ reportError: mocks.reportError }));
vi.mock("@/lib/analytics/server", () => ({ track: vi.fn(), trackLater: vi.fn() }));
vi.mock("@/lib/email/notify", () => ({ notifyMember: vi.fn() }));

const t0 = 1_767_225_600;   // 2026-01-01T00:00:00Z
const day = 86400;
const ev = (id: string, type: string, object: Record<string, unknown>, created = t0): StripeEventLike => ({ id, type, created, data: { object } });
const iso = (s: number) => new Date(s * 1000).toISOString();

beforeEach(() => {
  vi.resetAllMocks();
  mocks.user.current = { id: "member", email: "member@example.com" };
  mocks.rpc.mockResolvedValue({ data: null, error: null });
  Object.assign(process.env, { STRIPE_SECRET_KEY: "sk_test", STRIPE_PRICE_FOUNDING_MONTHLY: "price_f_m", STRIPE_PRICE_FOUNDING_TWELVE_MONTH: "price_f_12", STRIPE_PRICE_REGULAR_MONTHLY: "price_r_m",
    STRIPE_PRICE_ADDON_APPLICATION_REVIEW: "price_app" });
});

// A data layer that records what the handler does, with only the parts these rules touch.
function fake(seed: { subs?: Record<string, any>; refreshed?: (e: SubscriptionMirror) => Record<string, any>; reservations?: Record<string, any> } = {}) {
  const calls: string[] = [];
  const state = { invoices: [] as any[], projected: [] as any[], notices: [] as any[], unmatched: [] as any[], resolved: [] as string[], released: [] as string[], addons: [] as any[], applied: [] as any[] };
  const prices: Record<string, any> = {
    price_f_m: { tier: "founding", period: "monthly", amountCents: 1700 }, price_f_12: { tier: "founding", period: "twelve_month", amountCents: 14700 },
    price_app: { addon: "application_review", amountCents: 49700 },
  };
  const deps = {
    claimEvent: async () => true, releaseEvent: async (id: string) => { state.released.push(id); }, completeEvent: async () => {},
    priceToPlan: (id: string) => prices[id] ?? null,
    findReservation: async (id: string) => seed.reservations?.[id] ?? null,
    resolveReservation: async () => {},
    settlePlanCheckout: async () => "paid" as const,
    isDuplicateSubscription: async () => false,
    getSubscription: async (id: string) => seed.subs?.[id] ?? null,
    getCheckoutSubscription: async (id: string, userId: string) => ({ id, user_id: userId, status: "active", current_period_end: iso(t0 + 30 * day), billing_period: "monthly" }),
    applyCheckoutPlan: async () => { calls.push("apply"); state.applied.push(1); return iso(t0 + 30 * day); },
    foundingSeatPaid: async () => {}, closeOtherCheckouts: async () => {},
    refreshSubscription: async (m: SubscriptionMirror) => seed.refreshed ? { ...m, ...seed.refreshed(m) } : m,
    projectSubscription: async (s: any) => { calls.push("project"); state.projected.push(s); return { accepted: true }; },
    upsertInvoice: async (inv: any) => { calls.push(`invoice:${inv.status}`); state.invoices.push(inv); return inv.status === "open"; },
    recordAddon: async (...a: unknown[]) => { state.addons.push(a); return true; },
    businessDaysFrom: (d: Date) => d,
    notify: async (userId: string, notice: any) => { state.notices.push({ userId, notice }); },
    log: async () => {},
    noteUnmatchedCheckout: async (c: any) => { state.unmatched.push(c); return true; },
    resolveUnmatchedCheckout: async (id: string) => { state.resolved.push(id); },
    restoreDuplicatePlan: async () => null, getPlanSubscription: async () => null, refundDuplicateCheckout: async () => ({ status: "none" as const, refundId: null }),
  } as unknown as BillingDeps;
  return { deps, state, calls };
}

// An invoice as the newer API shapes it: the subscription is on the parent and each line has a parent of its own.
const subLine = (start: number, end: number, extra: Record<string, unknown> = {}) => ({ type: "invoiceitem", parent: { type: "subscription_item_details", subscription_item_details: { subscription: "sub_1", proration: false, ...extra } }, period: { start, end } });

describe("A1-H1, A1-H2, A1-M2: invoiceCoverage reads the subscription line, never the invoice window", () => {
  it("takes the period of the subscription line, whatever the invoice itself says", () => {
    const cov = invoiceCoverage({ lines: { data: [subLine(t0, t0 + 180 * day)] }, period_start: t0 - 30 * day, period_end: t0 - 1 } as any);
    expect(cov).toEqual({ period_start: iso(t0), period_end: iso(t0 + 180 * day) });
  });
  it("prefers lines that are not prorations, then the latest end", () => {
    const cov = invoiceCoverage({ lines: { data: [
      subLine(t0 - 10 * day, t0 + 400 * day, { proration: true }),
      subLine(t0, t0 + 30 * day), subLine(t0 + 30 * day, t0 + 60 * day),
      { type: "invoiceitem", parent: { type: "invoice_item_details" }, period: { start: t0, end: t0 + 900 * day } },
    ] } });
    expect(cov).toEqual({ period_start: iso(t0 + 30 * day), period_end: iso(t0 + 60 * day) });
  });
  it("uses the latest proration line when there is nothing else, and reads the older API shape", () => {
    expect(invoiceCoverage({ lines: { data: [subLine(t0, t0 + 5 * day, { proration: true }), subLine(t0, t0 + 9 * day, { proration: true })] } }).period_end).toBe(iso(t0 + 9 * day));
    expect(invoiceCoverage({ lines: { data: [{ type: "subscription", proration: false, period: { start: t0, end: t0 + day } }] } })).toEqual({ period_start: iso(t0), period_end: iso(t0 + day) });
  });
  it("answers nulls when there is no subscription line", () => {
    expect(invoiceCoverage({ lines: { data: [] } })).toEqual({ period_start: null, period_end: null });
    expect(invoiceCoverage({})).toEqual({ period_start: null, period_end: null });
  });
});

describe("A1-H1, A1-H2, A1-M2: the invoice is recorded with its subscription and period", () => {
  const paid = { id: "in_1", status: "paid", amount_paid: 14700, metadata: { user_id: "u1" }, period_start: t0 - 30 * day, period_end: t0 - 1, lines: { data: [subLine(t0, t0 + 365 * day)] },
    parent: { subscription_details: { subscription: "sub_1" } } };

  it("sends the subscription Stripe names even when it is not stored yet, with the subscription line's period", async () => {
    const { deps, state } = fake();
    await handleStripeEvent(ev("e1", "invoice.paid", paid), deps);
    expect(state.invoices[0]).toMatchObject({ id: "in_1", subscription_id: null, stripe_subscription_id: "sub_1", period_start: iso(t0), period_end: iso(t0 + 365 * day) });
  });
  it("keeps subscription_id for a stored subscription", async () => {
    const { deps, state } = fake({ subs: { sub_1: { id: "sub_1", user_id: "u1" } } });
    await handleStripeEvent(ev("e1", "invoice.paid", paid), deps);
    expect(state.invoices[0]).toMatchObject({ subscription_id: "sub_1", stripe_subscription_id: "sub_1" });
  });
  it("passes all three to record_invoice_event", async () => {
    mocks.stripe.invoicePayments.list.mockReturnValue((async function* () { /* no payments */ })());
    await realDeps().upsertInvoice({ id: "in_1", user_id: "u1", subscription_id: null, stripe_subscription_id: "sub_1", period_start: iso(t0), period_end: iso(t0 + day),
      payment_intent_id: null, amount_paid_cents: 0, tax_cents: 0, status: "void", hosted_invoice_url: null, paid_at: null, event_created: new Date(t0 * 1000) });
    const sent = mocks.rpc.mock.calls.find(([n]) => n === "record_invoice_event")![1].p_invoice;
    expect(sent).toMatchObject({ stripe_subscription_id: "sub_1", period_start: iso(t0), period_end: iso(t0 + day), status: "void", paid_at: null, amount_paid_cents: 0 });
  });
});

describe("A1-H1: voided and uncollectible invoices", () => {
  const base = { id: "in_v", amount_paid: 14700, metadata: { user_id: "u1" }, lines: { data: [subLine(t0, t0 + 365 * day)] }, parent: { subscription_details: { subscription: "sub_1" } } };
  it.each([["invoice.voided", "void"], ["invoice.marked_uncollectible", "uncollectible"]])("%s is recorded as %s with nothing paid and no email", async (type, status) => {
    const { deps, state } = fake();
    const r = await handleStripeEvent(ev("e1", type, { ...base, status }), deps);
    expect(r.handled).toBe(true);
    expect(state.invoices[0]).toMatchObject({ status, paid_at: null, amount_paid_cents: 0, period_end: iso(t0 + 365 * day) });
    expect(state.notices).toEqual([]);
  });
});

describe("A1-H1: a renewal voided during a pause nobody saw is recorded before the subscription", () => {
  const sub = (period: string) => ({ id: "sub_1", status: "active", customer: "cus_1", metadata: { user_id: "u1" }, items: { data: [{ price: { id: "price_f_12" }, current_period_end: t0 + 365 * day }] }, pause_collection: null });
  const voided = { id: "in_void", status: "void", subscription: "sub_1", lines: { data: [subLine(t0, t0 + 365 * day)] } };

  it("records the latest invoice first and keeps it out of the stored subscription", async () => {
    const { deps, state, calls } = fake({ refreshed: () => ({ billing_period: "twelve_month", latest_invoice: voided }) });
    await handleStripeEvent(ev("e1", "customer.subscription.updated", sub("twelve")), deps);
    expect(calls.slice(0, 2)).toEqual(["invoice:void", "project"]);
    expect(state.invoices[0]).toMatchObject({ id: "in_void", user_id: "u1", status: "void", stripe_subscription_id: "sub_1", amount_paid_cents: 0, period_end: iso(t0 + 365 * day) });
    expect("latest_invoice" in state.projected[0]).toBe(false);
  });
  it("records nothing for an invoice that is open or paid, or for a monthly plan", async () => {
    for (const refreshed of [{ billing_period: "twelve_month", latest_invoice: { ...voided, status: "paid" } }, { billing_period: "monthly", latest_invoice: voided }]) {
      const { deps, state } = fake({ refreshed: () => refreshed });
      await handleStripeEvent(ev("e1", "customer.subscription.updated", sub("twelve")), deps);
      expect(state.invoices).toEqual([]);
      expect("latest_invoice" in state.projected[0]).toBe(false);
    }
  });
  it("the real refresh asks Stripe for the latest invoice of a twelve-month plan only", async () => {
    const mirror = { id: "sub_1", user_id: "u1", stripe_customer_id: "cus_1", status: "active", plan: "founding", billing_period: "twelve_month", founding_price: true, price_id: "price_f_12", amount_cents: 14700,
      current_period_end: null, cancel_at: null, canceled_at: null, last_event_created: iso(t0) } as SubscriptionMirror;
    mocks.stripe.subscriptions.retrieve.mockResolvedValue({ id: "sub_1", status: "active", customer: "cus_1", items: { data: [{ price: { id: "price_f_12" }, current_period_end: t0 + 365 * day }] }, latest_invoice: voided });
    const got = await realDeps().refreshSubscription(mirror);
    expect(mocks.stripe.subscriptions.retrieve).toHaveBeenCalledWith("sub_1", { expand: ["latest_invoice"] });
    expect(got.latest_invoice).toMatchObject({ id: "in_void" });
    await realDeps().refreshSubscription({ ...mirror, billing_period: "monthly", price_id: "price_f_m" });
    expect(mocks.stripe.subscriptions.retrieve).toHaveBeenLastCalledWith("sub_1");
  });
});

describe("A1-H3: a paid checkout with a price nobody knows is not marked done", () => {
  const addon = { id: "cs_1", mode: "payment", payment_status: "paid", amount_total: 49700, payment_intent: "pi_1", metadata: { user_id: "u1", price_id: "price_gone" } };
  const plan = { id: "cs_2", mode: "subscription", payment_status: "paid", amount_total: 7700, subscription: "sub_9", metadata: { user_id: "u1", price_id: "price_gone" } };

  it("an add-on checkout of ours is written down, and the event fails and is released", async () => {
    const { deps, state } = fake();
    await expect(handleStripeEvent(ev("e1", "checkout.session.completed", addon), deps)).rejects.toThrow(/not known/);
    expect(state.unmatched[0]).toMatchObject({ id: "cs_1", kind: "checkout", userId: "u1", eventId: "e1", priceId: "price_gone", amountCents: 49700, paymentIntentId: "pi_1" });
    expect(state.released).toEqual(["e1"]);
  });
  it("a plan checkout of ours is the same", async () => {
    const { deps, state } = fake();
    await expect(handleStripeEvent(ev("e2", "checkout.session.completed", plan), deps)).rejects.toThrow();
    expect(state.unmatched[0]).toMatchObject({ id: "cs_2", kind: "checkout", subscriptionId: "sub_9" });
    expect(state.released).toEqual(["e2"]);
  });
  it("a checkout with a reservation but no price is ours as well", async () => {
    const { deps, state } = fake({ reservations: { cs_3: { user_id: "u1", claimed_tier: "founding", resolution: null } } });
    await expect(handleStripeEvent(ev("e3", "checkout.session.completed", { ...plan, id: "cs_3", metadata: { user_id: "u1" } }), deps)).rejects.toThrow();
    expect(state.unmatched[0].id).toBe("cs_3");
  });
  it("a payment that is not ours stays an ignored note, and an unpaid one is not looked at", async () => {
    const { deps, state } = fake();
    const r = await handleStripeEvent(ev("e4", "checkout.session.completed", { ...addon, id: "cs_4", metadata: { user_id: "u1" } }), deps);
    expect(r.note).toBe("payment without a known add-on price");
    const r2 = await handleStripeEvent(ev("e5", "checkout.session.completed", { ...plan, id: "cs_5", metadata: { user_id: "u1" } }), deps);
    expect(r2.note).toBe("subscription checkout without a known price");
    const r3 = await handleStripeEvent(ev("e6", "checkout.session.completed", { ...plan, payment_status: "unpaid" }), deps);
    expect(r3.note).toBe("checkout payment is not settled");
    expect(state.unmatched).toEqual([]);
  });
  it("once the price is known the checkout is matched and its row closed, and a failing close does not fail the event", async () => {
    const { deps, state } = fake();
    await handleStripeEvent(ev("e7", "checkout.session.completed", { ...addon, metadata: { user_id: "u1", price_id: "price_app" } }), deps);
    await handleStripeEvent(ev("e8", "checkout.session.completed", { ...plan, id: "cs_8", metadata: { user_id: "u1", price_id: "price_f_m" } }), deps);
    expect(state.resolved).toEqual(["cs_1", "cs_8"]);
    deps.resolveUnmatchedCheckout = async () => { throw new Error("database down"); };
    await expect(handleStripeEvent(ev("e9", "checkout.session.completed", { ...plan, id: "cs_9", metadata: { user_id: "u1", price_id: "price_f_m" } }), deps)).resolves.toMatchObject({ handled: true });
  });
  it("a subscription of ours with an unknown price fails; one that is not ours is ignored", async () => {
    const sub = { id: "sub_x", status: "active", customer: "cus_1", items: { data: [{ price: { id: "price_gone" } }] } };
    const { deps, state } = fake();
    await expect(handleStripeEvent(ev("e1", "customer.subscription.created", { ...sub, metadata: { user_id: "u1" } }), deps)).rejects.toThrow();
    expect(state.unmatched[0]).toMatchObject({ id: "sub_x", kind: "subscription", userId: "u1" });
    expect((await handleStripeEvent(ev("e2", "customer.subscription.updated", { ...sub, metadata: {} }), deps)).note).toBe("subscription with unknown price");
    expect(state.unmatched).toHaveLength(1);
  });
  it("a stored subscription with an unknown price is ours too", async () => {
    const { deps, state } = fake({ subs: { sub_x: { id: "sub_x", user_id: "u1", price_id: "price_old", plan: "founding", billing_period: "monthly", amount_cents: 1700, founding_price: true } } });
    await expect(handleStripeEvent(ev("e1", "customer.subscription.updated", { id: "sub_x", status: "active", items: { data: [{ price: { id: "price_gone" } }] } }), deps)).rejects.toThrow();
    expect(state.unmatched[0].userId).toBe("u1");
  });
  it("the end of a stored subscription still ends the plan, from the stored plan, period and amount", async () => {
    const stored = { id: "sub_x", user_id: "u1", price_id: "price_old", plan: "founding", billing_period: "six_month", amount_cents: 7700, founding_price: true, stripe_customer_id: "cus_1", current_period_end: iso(t0) };
    const { deps, state } = fake({ subs: { sub_x: stored } });
    const r = await handleStripeEvent(ev("e1", "customer.subscription.deleted", { id: "sub_x", status: "canceled", items: { data: [{ price: { id: "price_gone" } }] } }), deps);
    expect(r.note).not.toMatch(/unknown/);
    expect(state.unmatched).toEqual([]);
    expect(state.projected[0]).toMatchObject({ id: "sub_x", user_id: "u1", status: "canceled", plan: "founding", billing_period: "six_month", amount_cents: 7700, price_id: "price_old" });
  });
  it("the real deps note it, alert once when it is news, and close the row", async () => {
    const d = realDeps();
    const c = { id: "cs_1", kind: "checkout" as const, userId: "u1", eventId: "e1", priceId: "price_gone", amountCents: 100, subscriptionId: null, paymentIntentId: null };
    mocks.rpc.mockResolvedValueOnce({ data: true, error: null });
    expect(await d.noteUnmatchedCheckout!(c)).toBe(true);
    expect(mocks.reportError).toHaveBeenCalledTimes(1);
    expect(mocks.rpc).toHaveBeenCalledWith("note_unmatched_checkout", { p_checkout: expect.objectContaining({ id: "cs_1", kind: "checkout", user_id: "u1", price_id: "price_gone" }) });
    mocks.rpc.mockResolvedValueOnce({ data: false, error: null });
    expect(await d.noteUnmatchedCheckout!(c)).toBe(false);
    expect(mocks.reportError).toHaveBeenCalledTimes(1);
    await d.resolveUnmatchedCheckout!("cs_1");
    expect(mocks.rpc).toHaveBeenCalledWith("resolve_unmatched_checkout", { p_id: "cs_1" });
  });
  it("the real refresh keeps the stored plan for a price it does not know and takes Stripe's state", async () => {
    const stored = { id: "sub_x", user_id: "u1", stripe_customer_id: "cus_1", status: "canceled", plan: "founding", billing_period: "six_month", founding_price: true, price_id: "price_old", amount_cents: 7700,
      current_period_end: iso(t0), cancel_at: null, canceled_at: null, last_event_created: iso(t0) } as SubscriptionMirror;
    mocks.stripe.subscriptions.retrieve.mockResolvedValue({ id: "sub_x", status: "canceled", items: { data: [{ price: { id: "price_gone" }, current_period_end: t0 }] }, canceled_at: t0 });
    const got = await realDeps().refreshSubscription(stored);
    expect(got).toMatchObject({ id: "sub_x", status: "canceled", plan: "founding", billing_period: "six_month", price_id: "price_old", amount_cents: 7700, canceled_at: iso(t0) });
  });
});

// ---------------------------------------------------------------------------------------------------
// A1-M3
// ---------------------------------------------------------------------------------------------------
function checkout(tier: "founding" | "regular") {
  const state = { sessions: 0, givenBack: [] as boolean[] };
  const deps: CheckoutDeps = {
    hasPaidPlan: async () => false, hasFoundingGrace: async () => false, openReservation: async () => null,
    sessionStatus: async () => "expired", expireSession: async () => {}, claimCheckout: async () => "pending:1",
    abandonCheckout: async (_u, _t, release) => { state.givenBack.push(release); return true; },
    claimSeat: async () => tier, priceIdFor: (t, p) => `price_${t}_${p}`,
    createSession: async () => { state.sessions++; return { id: "cs_1", url: "https://checkout.example/cs_1", expiresAt: 1 }; },
    recordReservation: async () => true,
  };
  return { deps, state };
}
const start = (deps: CheckoutDeps, period: "monthly" | "six_month" | "twelve_month", tier?: "founding" | "regular") => createPlanCheckoutWith(deps, "u1", "a@example.com", period, "https://onebigtalk.com", tier);

describe("A1-M3: checkout never quietly changes what the member chose", () => {
  it.each([["founding monthly", "monthly", "founding"], ["a twelve-month plan", "twelve_month", "founding"], ["a six-month plan with no tier (an old tab)", "six_month", undefined]] as const)("%s, when only the regular price is left, opens nothing and gives the claim back", async (_n, period, tier) => {
    const { deps, state } = checkout("regular");
    const err = await start(deps, period, tier).catch((e) => e);
    expect(err).toBeInstanceOf(CheckoutError);
    expect(err).toMatchObject({ code: "TERMS_CHANGED" });
    expect(err.message).toContain("Nothing was charged");
    expect(state.sessions).toBe(0);
    expect(state.givenBack).toEqual([false]);
  });
  it("an old tab that asked for monthly with no tier still gets the monthly checkout", async () => {
    const { deps, state } = checkout("regular");
    expect(await start(deps, "monthly")).toMatchObject({ tier: "regular", period: "monthly" });
    expect(state.sessions).toBe(1);
  });
  it("a member who chose regular monthly gets it, and a founding seat is held and kept as before", async () => {
    expect(await start(checkout("regular").deps, "monthly", "regular")).toMatchObject({ tier: "regular", period: "monthly" });
    expect(await start(checkout("founding").deps, "twelve_month", "founding")).toMatchObject({ tier: "founding", period: "twelve_month" });
  });
  it("the route passes the tier, and answers 409 TERMS_CHANGED", async () => {
    mocks.rpc.mockImplementation(async (name: string) => ({ data: name === "claim_plan_checkout" ? "pending:1" : name === "claim_founding_seat" ? "regular" : name === "has_paid_plan" ? false : true, error: null }));
    mocks.from.mockImplementation(() => { const q: Record<string, any> = { then: (r: (v: unknown) => unknown) => Promise.resolve({ data: [], error: null }).then(r) }; for (const m of ["select", "eq", "in", "is", "not", "lt", "order", "limit", "update", "insert", "gte"]) q[m] = () => q; q.maybeSingle = async () => ({ data: null, error: null }); return q; });
    const res = await billingCheckout(new Request("https://onebigtalk.com/api/billing/checkout", { method: "POST", body: JSON.stringify({ period: "six_month", tier: "founding" }) }));
    expect(res.status).toBe(409);
    expect(await res.json()).toMatchObject({ error: "TERMS_CHANGED", message: expect.stringContaining("choose again") });
    expect(mocks.stripe.checkout.sessions.create).not.toHaveBeenCalled();
  });
});
