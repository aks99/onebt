import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { MAX_REFUND_ATTEMPTS, realDeps, settleDuplicateRefund, type RefundApi, type RefundRow } from "@/lib/billing/deps";
import { handleStripeEvent, isHeldSubscriptionStatus, type BillingDeps, type RefundOutcome, type RefundPart, type StripeEventLike, type SubscriptionMirror } from "@/lib/billing/webhook";

// Loop 3b: the regressions found in the recheck of Loop 3 (Medium 1, 2 and 4 on the TypeScript side).
// Stripe and the database are replaced. webhook.ts and deps.ts are the real ones. The database rules the fakes stand
// in for (migration 36) are checked against PostgreSQL in packages/db/tests/loop3b_gemini_regression_checks.sql.

const mocks = vi.hoisted(() => ({
  from: vi.fn(), rpc: vi.fn(), reportError: vi.fn(),
  stripe: {
    subscriptions: { retrieve: vi.fn(), update: vi.fn(), cancel: vi.fn() },
    invoicePayments: { list: vi.fn() },
    refunds: { create: vi.fn(), list: vi.fn() },
  },
}));
vi.mock("stripe", () => ({ default: class { constructor() { return mocks.stripe; } } }));
vi.mock("@/lib/supabase/admin", () => ({ supabaseAdmin: () => ({ from: mocks.from, rpc: mocks.rpc }) }));
vi.mock("@/lib/errors/report", () => ({ reportError: mocks.reportError }));
vi.mock("@/lib/analytics/server", () => ({ track: vi.fn(), trackLater: vi.fn() }));
vi.mock("@/lib/email/notify", () => ({ notifyMember: vi.fn() }));

const t0 = 1_767_225_600;   // 2026-01-01T00:00:00Z
const periodEnd = t0 + 30 * 86400;
const ev = (id: string, type: string, object: Record<string, unknown>, created = t0): StripeEventLike => ({ id, type, created, data: { object } });
const rpcCalls = (name: string) => mocks.rpc.mock.calls.filter(([n]) => n === name).map(([, args]) => args);
async function* listOf<T>(rows: T[]) { for (const row of rows) yield row; }
// One answer for every read of a table through the query builder.
const tableAnswers = (data: unknown) => mocks.from.mockImplementation(() => {
  const q: Record<string, any> = { then: (resolve: (v: unknown) => unknown) => Promise.resolve({ data, error: null }).then(resolve) };
  for (const m of ["select", "eq", "maybeSingle", "insert"]) q[m] = () => q;
  return q;
});

beforeEach(() => {
  vi.resetAllMocks();
  mocks.rpc.mockResolvedValue({ data: null, error: null });
  Object.assign(process.env, { STRIPE_SECRET_KEY: "sk_test", STRIPE_PRICE_FOUNDING_MONTHLY: "price_f_m", STRIPE_PRICE_REGULAR_MONTHLY: "price_r_m" });
});
afterEach(() => { vi.useRealTimers(); });

// ---------------------------------------------------------------------------------------------------------------
// One member with two subscriptions, in memory, following migrations 32 to 36:
//  * a subscription that ends lapses the plan unless another running one that is not retired holds it (lapse_plan_once);
//  * a retired subscription's stored copy is set to canceled when the plan is put back to the kept one;
//  * release_subscription_duplicate (migration 36): the mark is taken back, what Stripe says about both
//    subscriptions is stored, and the plan is written from the released one when it is the only one running;
//  * note_duplicate_refund (migration 36): the refund on record per payment, and the state of the whole.
// `stripe` is what Stripe says about each subscription; `tagged` holds those that carry Stripe's duplicate mark.
// ---------------------------------------------------------------------------------------------------------------
interface Slot { id: string | null; status: RefundPart["status"]; created: number }
function member(opts: { settle?: (call: number) => RefundOutcome | Error; tagOnSettle?: boolean } = {}) {
  const state = {
    subs: { sub_a: { status: "active", created: t0 - 120 }, sub_b: { status: "active", created: t0 - 60 } } as Record<string, { status: string; created: number }>,
    stripe: { sub_a: "active", sub_b: "active" } as Record<string, string>,
    tagged: new Set<string>(),
    marks: {} as Record<string, { refundId: string | null; status: RefundPart["status"] | null; byPayment: Record<string, Slot> }>,
    plan: "regular" as "regular" | "spark",
    afterMark: undefined as (() => void) | undefined,          // what happens in the world right after B is retired
    releases: [] as { id: string; kept: SubscriptionMirror | null }[],
    settlements: 0, canceled: [] as string[],
    logs: [] as { a: string; d: Record<string, unknown> }[],
    processed: new Set<string>(),
  };
  const held = (id: string) => isHeldSubscriptionStatus(state.subs[id].status) && !state.marks[id];
  const running = () => Object.keys(state.subs).filter(held).sort((x, y) => state.subs[x].created - state.subs[y].created);
  const mirror = (id: string): SubscriptionMirror => ({ id, user_id: "u1", stripe_customer_id: "cus_1", status: state.stripe[id], plan: "regular", billing_period: "monthly", founding_price: false,
    price_id: "price_r_m", amount_cents: 9700, current_period_end: new Date(periodEnd * 1000).toISOString(), cancel_at: null, canceled_at: null, last_event_created: null });
  // The kept subscription's end reaches the database: its stored copy ends, and the plan lapses unless another holds it.
  const keeperEnds = () => { state.stripe.sub_a = "canceled"; state.subs.sub_a.status = "canceled"; if (!running().length) state.plan = "spark"; };
  const weight = ["succeeded", "pending", "failed"];
  const deps: BillingDeps = {
    claimEvent: async (id) => { if (state.processed.has(id)) return false; state.processed.add(id); return true; },
    releaseEvent: async (id) => { state.processed.delete(id); }, completeEvent: async () => {},
    priceToPlan: () => ({ tier: "regular", period: "monthly", amountCents: 9700 }),
    findReservation: async () => null, resolveReservation: async () => {},
    settlePlanCheckout: async () => "paid",
    refundDuplicateCheckout: async (c) => {
      // Before Loop 3b the real one marked the subscription at Stripe first and looked the payments up second.
      if (opts.tagOnSettle && c.subscriptionId) state.tagged.add(c.subscriptionId);
      const outcome = opts.settle ? opts.settle(state.settlements++) : { status: "succeeded" as const, refundId: "re_1" };
      if (outcome instanceof Error) throw outcome;
      if (c.subscriptionId && outcome.status === "succeeded") { state.canceled.push(c.subscriptionId); state.stripe[c.subscriptionId] = "canceled"; }
      return outcome;
    },
    // Migration 36: each piece of news is measured against the refund on record for its own payment (a newer attempt
    // replaces an older one, an older one changes nothing), and the whole is failed if any payment's refund failed.
    recordDuplicateRefund: async ({ sessionId, refundId, status, refundCreated, paymentId, parts }) => {
      const mark = sessionId?.startsWith("sub:") ? state.marks[sessionId.slice(4)] : undefined;
      if (!mark) return null;
      const before = mark.status;
      const news = parts?.length ? parts : [{ paymentId: paymentId ?? "", status, refundId, refundCreated }];
      for (const n of news) {
        const cur = mark.byPayment[n.paymentId];
        const created = n.refundCreated ? n.refundCreated.getTime() / 1000 : 0;
        if (cur && cur.id !== n.refundId && created < cur.created) continue;                                   // an older attempt
        if (cur && cur.id === n.refundId && ["pending", "succeeded", "failed"].indexOf(n.status) < ["pending", "succeeded", "failed"].indexOf(cur.status)) continue;
        mark.byPayment[n.paymentId] = { id: n.refundId, status: n.status, created };
      }
      const top = Object.values(mark.byPayment).sort((x, y) => weight.indexOf(y.status) - weight.indexOf(x.status) || y.created - x.created)[0];
      Object.assign(mark, { refundId: top.id, status: top.status });
      return { sessionId: sessionId!, userId: "u1", subscriptionId: sessionId!.slice(4), reason: "overlapping_plan", announce: top.status === "succeeded",
        reopened: top.status === "failed" && before !== "failed", refundStatus: top.status };
    },
    findDuplicateRefund: async () => null, confirmRefundAnnounced: async () => {},
    isDuplicateSubscription: async (id) => !!state.marks[id],
    getPlanSubscription: async (_user, duplicateId) => { const other = Object.keys(state.subs).find((id) => id !== duplicateId && !state.marks[id]); return other ? mirror(other) : null; },
    restoreDuplicatePlan: async (_user, duplicateId) => { state.subs[duplicateId].status = "canceled"; return true; },
    overlappingSubscriptions: async () => {
      const owed = Object.keys(state.marks);
      return [...new Set([...owed, ...running().slice(1)])].map((id) => ({ id, created: new Date(state.subs[id].created * 1000), metadataUserId: "u1", latestInvoiceId: `in_${id}`, amountPaidCents: 9700,
        refundPending: owed.includes(id), ended: state.stripe[id] === "canceled" }));
    },
    markSubscriptionDuplicate: async (_user, id) => {
      if (!state.marks[id]) { if (!running().slice(1).includes(id)) return false; state.marks[id] = { refundId: null, status: null, byPayment: {} }; state.afterMark?.(); }
      return true;
    },
    releaseSubscriptionDuplicate: async (_user, id, kept) => {
      state.releases.push({ id, kept });
      state.tagged.delete(id);                                   // the mark at Stripe goes first
      const mark = state.marks[id];
      if (!mark || mark.refundId || mark.status) return { released: false, planRestored: false };
      delete state.marks[id];
      if (kept) state.subs[kept.id].status = kept.status;        // what Stripe says about both is stored
      state.subs[id].status = state.stripe[id];
      const restored = held(id) && running()[0] === id;
      if (restored) state.plan = "regular";
      return { released: true, planRestored: restored };
    },
    foundingSeatPaid: async () => {}, releaseFoundingHold: async () => {},
    getSubscription: async (id) => (state.subs[id] ? mirror(id) : null),
    getCheckoutSubscription: async (id) => mirror(id),
    refreshSubscription: async (event) => event,
    projectSubscription: async (s) => { if (state.marks[s.id]) return { accepted: false }; state.subs[s.id].status = s.status; return { accepted: true }; },
    applyCheckoutPlan: async () => null,
    upsertInvoice: async () => false,
    recordRefund: async () => {}, recordDispute: async () => {},
    getCharge: async (id) => ({ invoiceId: `in_of_${id}`, paymentIntentId: `pi_of_${id}`, amount: 9700 }),
    recordAddon: async () => true,
    businessDaysFrom: (start) => start,
    notify: async () => {},
    log: async (a, d) => { state.logs.push({ a, d }); },
  };
  // An event of subscription B, as Stripe would send it now: it carries the duplicate mark only while B is tagged.
  const eventOfB = (id: string) => ev(id, "customer.subscription.updated", { id: "sub_b", status: state.stripe.sub_b, customer: "cus_1",
    metadata: { user_id: "u1", ...(state.tagged.has("sub_b") ? { duplicate_checkout: "1" } : {}) }, items: { data: [{ price: { id: "price_r_m" }, current_period_end: periodEnd }] } });
  return { deps, state, keeperEnds, eventOfB };
}
const actions = (state: { logs: { a: string }[] }) => state.logs.map((l) => l.a);

describe("Medium 1: taking a retirement back puts the member's plan back", () => {
  it("a plan that lapsed while the subscription was retired is restored from it when the retirement is taken back", async () => {
    const { deps, state, keeperEnds, eventOfB } = member();
    // B is retired while A is running. Before Stripe is asked again, A's end is applied: B does not count, so the
    // plan lapses to Spark.
    state.afterMark = keeperEnds;
    const r = await handleStripeEvent(eventOfB("evt_b"), deps);
    expect(state.marks.sub_b).toBeUndefined();
    expect(state.canceled).toEqual([]); expect(state.settlements).toBe(0);
    // The regression: the mark was taken back and the member stayed on Spark with a running subscription.
    expect(state.plan).toBe("regular");
    // The data layer is given the kept subscription as Stripe has just reported it, so the database can store that it ended.
    expect(state.releases).toEqual([{ id: "sub_b", kept: expect.objectContaining({ id: "sub_a", status: "canceled" }) }]);
    expect(state.logs).toEqual([
      { a: "overlapping_subscription_keeper_ended", d: { userId: "u1", subscriptionId: "sub_b", keptSubscriptionId: "sub_a", keptStatus: "canceled", released: true } },
      { a: "overlapping_subscription_plan_restored", d: { userId: "u1", subscriptionId: "sub_b", keptSubscriptionId: "sub_a" } },
    ]);
    expect(r.note).toBe("subscription active mirrored");
  });

  it("a retirement from an earlier delivery, whose stored copy was set to canceled, is restored from what Stripe says now", async () => {
    // First delivery: B is retired, the plan is put back to A (B's stored copy becomes canceled), and the refund
    // cannot be asked for yet. The event fails and will come again.
    const { deps, state, keeperEnds, eventOfB } = member({ settle: () => new Error("no payment found to refund yet") });
    await expect(handleStripeEvent(eventOfB("evt_b"), deps)).rejects.toThrow("no payment found");
    expect(state.marks.sub_b).toEqual({ refundId: null, status: null, byPayment: {} });
    expect(state.subs.sub_b.status).toBe("canceled");
    // A ends in between. B is retired, so nothing holds the plan.
    keeperEnds();
    expect(state.plan).toBe("spark");
    // Second delivery.
    await handleStripeEvent(eventOfB("evt_b"), deps);
    expect(state.marks.sub_b).toBeUndefined();
    expect(state.subs.sub_b.status).toBe("active");
    expect(state.plan).toBe("regular");
    expect(actions(state)).toEqual(["duplicate_checkout_plan_restored", "overlapping_subscription_keeper_ended", "overlapping_subscription_plan_restored"]);
  });

  it("when the released subscription no longer holds a plan, nothing is written or logged as restored", async () => {
    // B was retired on an earlier delivery, with nothing done about it. Since then A has ended and B is paused.
    const { deps, state, keeperEnds, eventOfB } = member();
    state.marks.sub_b = { refundId: null, status: null, byPayment: {} };
    keeperEnds();
    state.stripe.sub_b = "paused";
    await handleStripeEvent(eventOfB("evt_b"), deps);
    expect(state.marks.sub_b).toBeUndefined();
    expect(state.plan).toBe("spark");
    expect(state.logs).toEqual([{ a: "overlapping_subscription_keeper_ended", d: { userId: "u1", subscriptionId: "sub_b", keptSubscriptionId: "sub_a", keptStatus: "canceled", released: true } }]);
  });

  it("a retirement that cannot be taken back (a refund is on record) restores nothing and is reported for a person", async () => {
    const { deps, state, keeperEnds, eventOfB } = member();
    state.marks.sub_b = { refundId: "re_b", status: "pending", byPayment: { pi_b: { id: "re_b", status: "pending", created: 100 } } };
    keeperEnds();
    await handleStripeEvent(eventOfB("evt_b"), deps);
    expect(state.marks.sub_b).toBeDefined();
    expect(state.plan).toBe("spark");
    expect(state.settlements).toBe(0); expect(state.canceled).toEqual([]);
    expect(state.logs).toEqual([
      { a: "overlapping_subscription_keeper_ended", d: { userId: "u1", subscriptionId: "sub_b", keptSubscriptionId: "sub_a", keptStatus: "canceled", released: false } },
      { a: "overlapping_subscriptions_detected", d: { userId: "u1", subscriptionIds: ["sub_b"] } },
    ]);
  });

  it("the data layer sends what Stripe says about both subscriptions and takes the mark back in one database call", async () => {
    mocks.stripe.subscriptions.retrieve.mockResolvedValue({ id: "sub_b", status: "past_due", customer: "cus_1", metadata: {}, cancel_at: null, canceled_at: null,
      items: { data: [{ price: { id: "price_r_m" }, current_period_end: periodEnd }] } });
    tableAnswers({ founding_price: false });
    mocks.rpc.mockResolvedValue({ data: { released: true, restored: true }, error: null });
    const kept: SubscriptionMirror = { id: "sub_a", user_id: "u1", stripe_customer_id: "cus_1", status: "canceled", plan: "regular", billing_period: "monthly", founding_price: false, price_id: "price_r_m",
      amount_cents: 9700, current_period_end: new Date(periodEnd * 1000).toISOString(), cancel_at: null, canceled_at: new Date(t0 * 1000).toISOString(), last_event_created: null, observed_at: "2026-01-01T00:00:01.000Z" };
    expect(await realDeps().releaseSubscriptionDuplicate!("u1", "sub_b", kept)).toEqual({ released: true, planRestored: true });
    const [sent] = rpcCalls("release_subscription_duplicate");
    expect(rpcCalls("release_subscription_duplicate")).toHaveLength(1);
    expect(sent).toMatchObject({ p_user: "u1", p_subscription: "sub_b", p_kept: kept,
      p_current: { id: "sub_b", user_id: "u1", status: "past_due", plan: "regular", billing_period: "monthly", founding_price: false, price_id: "price_r_m", current_period_end: new Date(periodEnd * 1000).toISOString() } });
    // The reading carries the moment it began, which is what lets the database store it over an older copy.
    expect(typeof sent.p_current.observed_at).toBe("string");
    expect(mocks.stripe.subscriptions.update).not.toHaveBeenCalled();   // it carried no mark
    expect(mocks.stripe.subscriptions.cancel).not.toHaveBeenCalled();

    // Not released (a refund is on record): the answer says so, and nothing is claimed as restored.
    mocks.rpc.mockResolvedValue({ data: { released: false, restored: false }, error: null });
    expect(await realDeps().releaseSubscriptionDuplicate!("u1", "sub_b", null)).toEqual({ released: false, planRestored: false });
    expect(rpcCalls("release_subscription_duplicate")[1]).toMatchObject({ p_kept: null });
  });

  it("a founding subscription keeps its founding price in what is sent", async () => {
    mocks.stripe.subscriptions.retrieve.mockResolvedValue({ id: "sub_b", status: "active", customer: "cus_1", metadata: {}, items: { data: [{ price: { id: "price_r_m" }, current_period_end: periodEnd }] } });
    tableAnswers({ founding_price: true });
    mocks.rpc.mockResolvedValue({ data: { released: true, restored: true }, error: null });
    await realDeps().releaseSubscriptionDuplicate!("u1", "sub_b", null);
    expect(rpcCalls("release_subscription_duplicate")[0].p_current).toMatchObject({ plan: "founding", founding_price: true });
  });
});

describe("Medium 2: Stripe's duplicate mark cannot stay on a subscription that is no longer retired", () => {
  const overlap = { sessionId: "sub:sub_b", subscriptionId: "sub_b", invoiceId: "in_b", paymentIntentId: null, amountTotal: 9700 };
  const world = (w: { payments?: { invoice: string; intent: string; paid: number }[] | Error; metadata?: Record<string, string>; create?: () => RefundRow | Error }) => {
    const order: string[] = [];
    mocks.stripe.subscriptions.retrieve.mockImplementation(async () => { order.push("retrieve"); return { id: "sub_b", status: "active", metadata: w.metadata ?? {} }; });
    mocks.stripe.subscriptions.update.mockImplementation(async (_id: string, params: { metadata: Record<string, string> }) => { order.push(params.metadata.duplicate_checkout === "1" ? "mark" : "unmark"); });
    mocks.stripe.subscriptions.cancel.mockImplementation(async () => { order.push("cancel"); });
    mocks.stripe.invoicePayments.list.mockImplementation(() => {
      order.push("payments");
      if (w.payments instanceof Error) throw w.payments;
      return listOf((w.payments ?? []).map((p) => ({ invoice: p.invoice, status: "paid", amount_paid: p.paid, payment: { type: "payment_intent", payment_intent: p.intent } })));
    });
    mocks.stripe.refunds.list.mockImplementation(() => { order.push("refunds"); return listOf([]); });
    mocks.stripe.refunds.create.mockImplementation(async () => { order.push("refund"); const made = w.create ? w.create() : { id: "re_b", status: "succeeded", amount: 9700, created: t0 }; if (made instanceof Error) throw made; return made; });
    return order;
  };
  const paid = [{ invoice: "in_b", intent: "pi_b", paid: 9700 }];

  it("when the payments cannot be looked up, the subscription is not marked at Stripe", async () => {
    const order = world({ payments: new Error("stripe is down") });
    await expect(realDeps().refundDuplicateCheckout(overlap)).rejects.toThrow("stripe is down");
    expect(order).toEqual(["retrieve", "payments"]);
    expect(mocks.stripe.subscriptions.update).not.toHaveBeenCalled();
  });

  it("nor when no payment is found yet, or the payments found do not add up to what was charged", async () => {
    world({ payments: [] });
    await expect(realDeps().refundDuplicateCheckout(overlap)).rejects.toThrow("no payment found to refund yet");
    expect(mocks.stripe.subscriptions.update).not.toHaveBeenCalled();
    world({ payments: [{ invoice: "in_b", intent: "pi_b", paid: 5000 }] });
    await expect(realDeps().refundDuplicateCheckout(overlap)).rejects.toThrow("payments found cover 5000 of 9700");
    expect(mocks.stripe.subscriptions.update).not.toHaveBeenCalled();
    expect(mocks.stripe.refunds.create).not.toHaveBeenCalled();
    expect(mocks.stripe.subscriptions.cancel).not.toHaveBeenCalled();
  });

  it("it is marked once the payments are known, before the refund is asked for, and once only", async () => {
    const order = world({ payments: paid });
    await realDeps().refundDuplicateCheckout(overlap);
    expect(order).toEqual(["retrieve", "payments", "mark", "refunds", "refund", "cancel"]);
    expect(mocks.stripe.subscriptions.update).toHaveBeenCalledExactlyOnceWith("sub_b", { metadata: { duplicate_checkout: "1" } });
    // A refund request that Stripe refuses comes after the mark: this is the mark a later release has to remove.
    const refused = world({ payments: paid, create: () => new Error("refunds are down") });
    await expect(realDeps().refundDuplicateCheckout(overlap)).rejects.toThrow("refunds are down");
    expect(refused).toEqual(["retrieve", "payments", "mark", "refunds", "refund"]);
    // Already marked: not marked again.
    vi.clearAllMocks();
    world({ payments: paid, metadata: { duplicate_checkout: "1" } });
    await realDeps().refundDuplicateCheckout(overlap);
    expect(mocks.stripe.subscriptions.update).not.toHaveBeenCalled();
  });

  it("a checkout that charged nothing is marked just before it is canceled", async () => {
    const order = world({ payments: [] });
    expect(await realDeps().refundDuplicateCheckout({ ...overlap, amountTotal: 0 })).toEqual({ status: "none", refundId: null });
    expect(order).toEqual(["retrieve", "payments", "mark", "cancel"]);
  });

  it("taking a retirement back removes the mark at Stripe first, then asks the database", async () => {
    const order = world({ metadata: { duplicate_checkout: "1", user_id: "u1" } });
    tableAnswers(null);
    mocks.rpc.mockImplementation(async (name: string) => { order.push(name); return { data: { released: true, restored: true }, error: null }; });
    expect(await realDeps().releaseSubscriptionDuplicate!("u1", "sub_b", null)).toEqual({ released: true, planRestored: true });
    expect(order).toEqual(["retrieve", "unmark", "release_subscription_duplicate"]);
    // An empty value is how Stripe removes one metadata key and leaves the others.
    expect(mocks.stripe.subscriptions.update).toHaveBeenCalledExactlyOnceWith("sub_b", { metadata: { duplicate_checkout: "" } });
  });

  it("if the mark cannot be removed nothing is taken back, so the next delivery finds the subscription retired and tries again", async () => {
    world({ metadata: { duplicate_checkout: "1" } });
    mocks.stripe.subscriptions.update.mockRejectedValue(new Error("stripe is down"));
    await expect(realDeps().releaseSubscriptionDuplicate!("u1", "sub_b", null)).rejects.toThrow("stripe is down");
    expect(mocks.rpc).not.toHaveBeenCalled();
  });

  it("a subscription that carries no mark, or that Stripe has ended, is not written to", async () => {
    world({});
    tableAnswers(null);
    mocks.rpc.mockResolvedValue({ data: { released: true, restored: false }, error: null });
    await realDeps().releaseSubscriptionDuplicate!("u1", "sub_b", null);
    expect(mocks.stripe.subscriptions.update).not.toHaveBeenCalled();
    mocks.stripe.subscriptions.retrieve.mockResolvedValue({ id: "sub_b", status: "canceled", metadata: { duplicate_checkout: "1" } });
    await realDeps().releaseSubscriptionDuplicate!("u1", "sub_b", null);
    expect(mocks.stripe.subscriptions.update).not.toHaveBeenCalled();
    expect(rpcCalls("release_subscription_duplicate")).toHaveLength(2);
  });

  it("after the retirement is taken back, the events of the member's one running subscription count again", async () => {
    // The first delivery got as far as marking B at Stripe, and then the refund could not be asked for.
    const { deps, state, keeperEnds, eventOfB } = member({ settle: () => new Error("refunds are down"), tagOnSettle: true });
    await expect(handleStripeEvent(eventOfB("evt_b"), deps)).rejects.toThrow("refunds are down");
    expect(state.tagged.has("sub_b")).toBe(true);
    keeperEnds();
    // The second delivery carries the mark and finds the kept subscription ended: the retirement is taken back.
    const second = await handleStripeEvent(eventOfB("evt_b"), deps);
    expect(second.note).toBe("duplicate checkout subscription ignored");
    expect(state.marks.sub_b).toBeUndefined();
    expect(state.tagged.has("sub_b")).toBe(false);
    // The regression: the mark stayed at Stripe, and this renewal (and every event after it) was ignored for good.
    const renewal = await handleStripeEvent(eventOfB("evt_b_renewal"), deps);
    expect(renewal.note).toBe("subscription active mirrored");
    expect(state.plan).toBe("regular");
  });
});

describe("Medium 4: a refund that failed for good on one payment is not hidden by another payment's newer refund", () => {
  const api = (lists: Record<string, RefundRow[]>, made?: (paymentId: string) => RefundRow) => {
    const create = vi.fn(async (paymentId: string) => made ? made(paymentId) : { id: `re_new_${paymentId}`, status: "succeeded", amount: 9700, created: 300 });
    const refundApi: RefundApi = { list: async (paymentId) => lists[paymentId] ?? [], create };
    return { refundApi, create };
  };
  const two = { sessionId: "sub:sub_b", payments: [{ id: "pi_1", amountPaid: 5000 }, { id: "pi_2", amountPaid: 4700 }] };
  // The audit's case: every attempt on the first payment has failed, the last one created at 120. The second
  // payment's refund was created later, at 200, and is still on its way.
  const spent = Array.from({ length: MAX_REFUND_ATTEMPTS }, (_, i) => ({ id: `re_1${"abc"[i]}`, status: "failed", amount: 5000, created: 100 + 10 * i }));
  const exhausted = { pi_1: spent, pi_2: [{ id: "re_2", status: "pending", amount: 4700, created: 200 }] };

  it("the settlement says where each payment stands, naming that payment's own refund", async () => {
    const { refundApi, create } = api(exhausted);
    expect(await settleDuplicateRefund(refundApi, two)).toEqual({
      status: "failed", refundId: "re_1c", refundCreated: new Date(120_000),
      parts: [
        { paymentId: "pi_1", status: "failed", refundId: "re_1c", refundCreated: new Date(120_000) },
        { paymentId: "pi_2", status: "pending", refundId: "re_2", refundCreated: new Date(200_000) },
      ],
    });
    expect(create).not.toHaveBeenCalled();
  });

  it("each state of a payment is reported: returned, on its way, short, and failed on the attempt just made", async () => {
    const done = api({ pi_1: [{ id: "re_1", status: "succeeded", amount: 5000, created: 100 }], pi_2: [{ id: "re_2", status: "succeeded", amount: 4700, created: 90 }] });
    expect((await settleDuplicateRefund(done.refundApi, two)).parts).toEqual([
      { paymentId: "pi_1", status: "succeeded", refundId: "re_1", refundCreated: new Date(100_000) },
      { paymentId: "pi_2", status: "succeeded", refundId: "re_2", refundCreated: new Date(90_000) },
    ]);
    // The first payment's refund was smaller than what it took and nothing else is on its way; the second fails now.
    const mixed = api({ pi_1: [] }, (paymentId) => paymentId === "pi_1" ? { id: "re_small", status: "succeeded", amount: 1000, created: 300 } : { id: "re_bad", status: "failed", amount: 4700, created: 310 });
    expect(await settleDuplicateRefund(mixed.refundApi, two)).toMatchObject({ status: "failed", refundId: "re_bad", parts: [
      { paymentId: "pi_1", status: "pending", refundId: "re_small" },
      { paymentId: "pi_2", status: "failed", refundId: "re_bad" },
    ] });
    // Stripe says nothing is left to refund on a payment with no refund listed: returned, with no refund to name.
    const gone = api({}, () => { throw Object.assign(new Error("already refunded"), { code: "charge_already_refunded" }); });
    expect((await settleDuplicateRefund(gone.refundApi, two)).parts).toEqual([
      { paymentId: "pi_1", status: "succeeded", refundId: null }, { paymentId: "pi_2", status: "succeeded", refundId: null },
    ]);
  });

  it("one payment has one answer and no parts, as before", async () => {
    const { refundApi } = api({ pi_1: spent });
    const outcome = await settleDuplicateRefund(refundApi, { sessionId: "cs_1", payments: [{ id: "pi_1", amountPaid: 5000 }] });
    expect(outcome).toEqual({ status: "failed", refundId: "re_1c", refundCreated: new Date(120_000) });
    expect("parts" in outcome).toBe(false);
  });

  it("the data layer sends every payment's share in one database call, each with its payment", async () => {
    mocks.rpc.mockResolvedValue({ data: { session: "sub:sub_b", user_id: "u1", subscription_id: "sub_b", refund_reason: "overlapping_plan", refund_status: "failed", announce: false, reopened: true, applied: true }, error: null });
    const record = await realDeps().recordDuplicateRefund!({ sessionId: "sub:sub_b", refundId: "re_1c", status: "failed", refundCreated: new Date(120_000), claim: "evt_1", parts: [
      { paymentId: "pi_1", status: "failed", refundId: "re_1c", refundCreated: new Date(120_000) },
      { paymentId: "pi_2", status: "pending", refundId: "re_2", refundCreated: new Date(200_000) },
    ] });
    expect(rpcCalls("note_duplicate_refund")).toEqual([{ p_session: "sub:sub_b", p_claim: "evt_1", p_news: [
      { refund: "re_1c", status: "failed", created: "1970-01-01T00:02:00.000Z", payment: "pi_1" },
      { refund: "re_2", status: "pending", created: "1970-01-01T00:03:20.000Z", payment: "pi_2" },
    ] }]);
    expect(record).toMatchObject({ refundStatus: "failed", reopened: true });
    // News of one refund names its payment as well.
    mocks.rpc.mockClear();
    await realDeps().recordDuplicateRefund!({ sessionId: "sub:sub_b", refundId: "re_2", status: "failed", refundCreated: new Date(200_000), claim: "evt_2", paymentId: "pi_2" });
    expect(rpcCalls("note_duplicate_refund")).toEqual([{ p_session: "sub:sub_b", p_claim: "evt_2", p_news: [{ refund: "re_2", status: "failed", created: "1970-01-01T00:03:20.000Z", payment: "pi_2" }] }]);
  });

  it("the failure is recorded, logged and reported although the other payment's refund is newer and still pending", async () => {
    // First settlement: a first attempt on each payment, both on their way. The one on record is the newer, re_2.
    // Second settlement: the first payment's attempts are spent, the second payment's refund is still pending.
    const part = (paymentId: string, status: RefundPart["status"], refundId: string, created: number): RefundPart => ({ paymentId, status, refundId, refundCreated: new Date(created * 1000) });
    const settlements: RefundOutcome[] = [
      { status: "pending", refundId: "re_2", refundCreated: new Date(200_000), parts: [part("pi_1", "pending", "re_1a", 100), part("pi_2", "pending", "re_2", 200)] },
      { status: "failed", refundId: "re_1c", refundCreated: new Date(120_000), parts: [part("pi_1", "failed", "re_1c", 120), part("pi_2", "pending", "re_2", 200)] },
    ];
    const { deps, state, eventOfB } = member({ settle: (call) => settlements[call] });
    await handleStripeEvent(eventOfB("evt_b_1"), deps);
    expect(state.marks.sub_b).toMatchObject({ refundId: "re_2", status: "pending" });
    expect(actions(state)).toEqual(["duplicate_checkout_plan_restored", "duplicate_refund_pending"]);

    state.logs.length = 0;
    await handleStripeEvent(eventOfB("evt_b_2"), deps);
    // The regression: re_1c (created at 120) was dropped as older than re_2 (created at 200), the record stayed
    // "pending", and the failure was logged as "pending" and never reported.
    expect(state.marks.sub_b).toMatchObject({ refundId: "re_1c", status: "failed" });
    expect(state.marks.sub_b.byPayment).toEqual({ pi_1: { id: "re_1c", status: "failed", created: 120 }, pi_2: { id: "re_2", status: "pending", created: 200 } });
    expect(actions(state)).toEqual(["duplicate_checkout_plan_restored", "duplicate_refund_failed"]);
    expect(state.logs[1].d).toEqual({ userId: "u1", subscriptionId: "sub_b", invoiceId: "in_sub_b", refundId: "re_1c" });
    expect(state.canceled).toEqual([]);
  });

  it("the real audit log reports that failure for a person", async () => {
    tableAnswers(null);
    await realDeps().log("duplicate_refund_failed", { userId: "u1", subscriptionId: "sub_b", refundId: "re_1c" });
    expect(mocks.reportError).toHaveBeenCalledTimes(1);
    expect(mocks.reportError.mock.calls[0][2]).toEqual({ action: "duplicate_refund_failed", userId: "u1" });
  });

  it("a refund's own event names its payment: the payment intent of its charge, else the charge", async () => {
    const { deps, state } = member();
    state.marks.sub_b = { refundId: "re_2", status: "pending", byPayment: { pi_2: { id: "re_2", status: "pending", created: 200 } } };
    const seen: unknown[] = [];
    const record = deps.recordDuplicateRefund!;
    deps.recordDuplicateRefund = async (c) => { seen.push(c.paymentId); return record(c); };
    const failed = (id: string, refund: string, extra: Record<string, unknown>) => ev(id, "refund.failed", { id: refund, status: "failed", amount: 5000, created: 120, metadata: { refund_for: "sub:sub_b" }, ...extra }, t0 + 60);
    // The first payment's refund fails. It is older than the refund on record, which is of another payment.
    const r = await handleStripeEvent(failed("evt_f1", "re_1c", { charge: "ch_1" }), deps);
    expect(seen).toEqual(["pi_of_ch_1"]);
    expect(r.note).toBe("refund of a retired payment failed; it is owed again");
    expect(state.marks.sub_b).toMatchObject({ refundId: "re_1c", status: "failed" });
    expect(actions(state)).toEqual(["duplicate_refund_failed"]);
    // A charge with no payment intent is named by the charge, as the invoice's payments name it.
    deps.getCharge = async () => ({ invoiceId: "in_x", paymentIntentId: null, amount: 5000 });
    await handleStripeEvent(failed("evt_f2", "re_9", { charge: "ch_9" }), deps);
    // A pending refund is not looked up by its charge: the refund itself names the payment intent.
    await handleStripeEvent(ev("evt_p", "refund.updated", { id: "re_8", status: "pending", amount: 5000, created: 130, charge: "ch_8", payment_intent: "pi_8", metadata: { refund_for: "sub:sub_b" } }, t0 + 61), deps);
    expect(seen).toEqual(["pi_of_ch_1", "ch_9", "pi_8"]);
  });
});
