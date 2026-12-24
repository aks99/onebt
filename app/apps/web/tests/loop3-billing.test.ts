import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { MAX_REFUND_ATTEMPTS, realDeps, settleDuplicateRefund, type RefundApi, type RefundRow } from "@/lib/billing/deps";
import { OVERLAP_REFUNDED, OVERLAP_REFUND_PENDING, handleStripeEvent, isHeldSubscriptionStatus, type BillingDeps, type RefundOutcome, type StripeEventLike, type SubscriptionMirror } from "@/lib/billing/webhook";

// Loop 3, Batch 1: the Codex recheck of the billing and refund fixes (High 1 to 5, Medium 1, 2 and 7).
// Stripe and the database are replaced. webhook.ts and deps.ts are the real ones. The database rules the fakes stand
// in for (migration 35) are checked against PostgreSQL in packages/db/tests/loop3_codex_recheck_checks.sql.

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
const ev = (id: string, type: string, object: Record<string, unknown>, created = t0): StripeEventLike => ({ id, type, created, data: { object } });
const rpcCalls = (name: string) => mocks.rpc.mock.calls.filter(([n]) => n === name).map(([, args]) => args);
async function* listOf<T>(rows: T[]) { for (const row of rows) yield row; }

beforeEach(() => {
  vi.resetAllMocks();
  mocks.rpc.mockResolvedValue({ data: null, error: null });
  Object.assign(process.env, { STRIPE_SECRET_KEY: "sk_test", STRIPE_PRICE_FOUNDING_MONTHLY: "price_f_m", STRIPE_PRICE_REGULAR_MONTHLY: "price_r_m" });
});
afterEach(() => { vi.useRealTimers(); });

// ---------------------------------------------------------------------------------------------------------------
// The billing data layer in memory, following migration 35:
//  * mark_subscription_duplicate: "refunded" is refused while the refund on record is pending or failed;
//  * release_subscription_duplicate: a mark nothing has been done about can be taken back;
//  * note_duplicate_refund: a refund's state only moves forward, and one event at a time is told to announce;
//  * confirm_duplicate_refund_told: "told" is stored when the app says so, after the telling.
// `stripe` is what Stripe says about each subscription, which can differ from the stored copy in `subs`.
// ---------------------------------------------------------------------------------------------------------------
interface Row { user_id: string; resolution: string | null; refund_reason: string | null; subscription_id: string | null; claimed_tier: "founding" | "regular"; refund_status?: "pending" | "succeeded" | "failed"; refund_id?: string | null; told?: boolean; claim?: string | null }
type Settlement = Parameters<BillingDeps["refundDuplicateCheckout"]>[0];
function billing(opts: { refunds?: RefundOutcome[]; overCapacity?: string[] } = {}) {
  const state = {
    subs: {} as Record<string, { id: string; user_id: string; status: string; created: number }>,
    stripe: {} as Record<string, string>,
    reservations: {} as Record<string, Row>,
    settlements: [] as Settlement[], canceled: [] as string[], answers: [...(opts.refunds ?? [])],
    notices: [] as { userId: string; kind: string }[], logs: [] as { a: string; d: Record<string, unknown> }[],
    processed: new Set<string>(),
    keptReads: 0, onKeptRead: [] as (() => void)[],               // run one per read of the kept subscription
    failNotify: 0, failLog: {} as Record<string, number>,           // how many times the next calls throw
    refuseRefundedMark: undefined as (() => void) | undefined,      // runs just before "refunded" is marked
    stripeDown: false,
  };
  const ranks = ["pending", "succeeded", "failed"];
  const retired = (id: string | null) => !!id && Object.values(state.reservations).some((r) => r.subscription_id === id && r.resolution === "duplicate");
  const running = (userId: string) => Object.values(state.subs).filter((s) => s.user_id === userId && isHeldSubscriptionStatus(s.status) && !retired(s.id)).sort((a, b) => a.created - b.created || a.id.localeCompare(b.id));
  const owedReason = (r: Row) => r.refund_reason === OVERLAP_REFUND_PENDING || (r.refund_reason === OVERLAP_REFUNDED && (r.refund_status === "pending" || r.refund_status === "failed"));
  const stripeStatus = (id: string) => state.stripe[id] ?? "active";   // the stored copy in `subs` is not asked
  const mirror = (id: string, userId: string): SubscriptionMirror => ({ id, user_id: userId, stripe_customer_id: "cus_1", status: stripeStatus(id), plan: "regular", billing_period: "monthly", founding_price: false,
    price_id: "price_r_m", amount_cents: 9700, current_period_end: new Date((t0 + 30 * 86400) * 1000).toISOString(), cancel_at: null, canceled_at: null, last_event_created: null });
  const find = (sessionId: string | null, refundId: string | null) => {
    const key = sessionId ?? Object.keys(state.reservations).find((k) => state.reservations[k].refund_id === refundId);
    const r = key ? state.reservations[key] : undefined;
    return key && r && r.resolution === "duplicate" ? { key, r } : null;
  };
  const deps: BillingDeps = {
    claimEvent: async (id) => { if (state.processed.has(id)) return false; state.processed.add(id); return true; },
    releaseEvent: async (id) => { state.processed.delete(id); }, completeEvent: async () => {},
    priceToPlan: (id) => (id === "price_f_m" ? { tier: "founding", period: "monthly", amountCents: 1700 } : { tier: "regular", period: "monthly", amountCents: 9700 }),
    findReservation: async (id) => (state.reservations[id] ? { user_id: state.reservations[id].user_id, claimed_tier: state.reservations[id].claimed_tier, resolution: state.reservations[id].resolution } : null),
    resolveReservation: async () => {},
    settlePlanCheckout: async ({ userId, sessionId, tier, subscriptionId }) => {
      const existing = state.reservations[sessionId];
      if (existing?.resolution === "paid" || existing?.resolution === "duplicate") return existing.refund_reason === "founding_over_capacity" ? "over_capacity" : existing.resolution;
      const over = !!opts.overCapacity?.includes(sessionId);
      const duplicate = running(userId).some((s) => s.id !== subscriptionId);
      state.reservations[sessionId] = { user_id: userId, claimed_tier: tier, resolution: over || duplicate ? "duplicate" : "paid", refund_reason: over ? "founding_over_capacity" : null, subscription_id: subscriptionId };
      return over ? "over_capacity" : duplicate ? "duplicate" : "paid";
    },
    // The real one cancels the subscription only once the payment is verified as returned (High 2).
    refundDuplicateCheckout: async (c) => {
      state.settlements.push(c);
      const outcome = state.answers.shift() ?? { status: "succeeded" as const, refundId: `re_${c.sessionId}` };
      if (c.subscriptionId && (outcome.status === "succeeded" || outcome.status === "none") && stripeStatus(c.subscriptionId) !== "canceled") { state.canceled.push(c.subscriptionId); state.stripe[c.subscriptionId] = "canceled"; }
      return outcome;
    },
    recordDuplicateRefund: async ({ sessionId, refundId, status, claim }) => {
      const found = find(sessionId, refundId);
      if (!found) return null;
      const { key, r } = found;
      const sameRefund = !!refundId && !!r.refund_id && refundId === r.refund_id;
      const stale = sameRefund && !!r.refund_status && ranks.indexOf(status) < ranks.indexOf(r.refund_status);
      let announce = false, reopened = false;
      if (!stale) {
        reopened = status === "failed" && r.refund_status !== "failed";
        announce = status === "succeeded" && !r.told && (!r.claim || !claim || r.claim === claim);
        Object.assign(r, { refund_status: status, refund_id: refundId ?? r.refund_id, claim: status !== "succeeded" ? null : announce && claim ? claim : r.claim,
          refund_reason: status !== "succeeded" && r.refund_reason === OVERLAP_REFUNDED ? OVERLAP_REFUND_PENDING : r.refund_reason });
      }
      return { sessionId: key, userId: r.user_id, subscriptionId: r.subscription_id, reason: r.refund_reason, announce, reopened, refundStatus: r.refund_status ?? null };
    },
    findDuplicateRefund: async ({ sessionId, refundId }) => {
      const found = find(sessionId, refundId);
      if (!found) return null;
      const { key, r } = found;
      return { sessionId: key, userId: r.user_id, subscriptionId: r.subscription_id, reason: r.refund_reason, settled: r.refund_status === "succeeded" && (!!r.told || r.refund_reason === OVERLAP_REFUNDED) };
    },
    confirmRefundAnnounced: async (sessionId) => { Object.assign(state.reservations[sessionId], { told: true, claim: null }); },
    isDuplicateSubscription: async (id) => retired(id),
    // The kept subscription as Stripe reports it at this moment.
    getPlanSubscription: async (userId, duplicateId) => {
      if (state.stripeDown) throw new Error("stripe is down");
      state.keptReads++;
      const kept = Object.values(state.subs).find((s) => s.user_id === userId && s.id !== duplicateId && !retired(s.id));
      const seen = kept ? mirror(kept.id, userId) : null;
      state.onKeptRead.shift()?.();   // what happens in the world after this reading
      return seen;
    },
    restoreDuplicatePlan: async (_user, duplicateId) => { if (!state.subs[duplicateId]) return null; state.subs[duplicateId].status = "canceled"; return true; },
    overlappingSubscriptions: async (userId) => {
      const owed = Object.values(state.reservations).filter((r) => r.user_id === userId && r.resolution === "duplicate" && owedReason(r)).map((r) => r.subscription_id!);
      const extra = running(userId).slice(1).map((s) => s.id);
      return [...new Set([...owed, ...extra])].map((id) => ({ id, created: new Date(state.subs[id].created * 1000), metadataUserId: userId, latestInvoiceId: `in_${id}`, amountPaidCents: 9700,
        refundPending: owed.includes(id), ended: stripeStatus(id) === "canceled" }));
    },
    markSubscriptionDuplicate: async (userId, id, reason) => {
      if (state.subs[id]?.user_id !== userId) return false;
      if (!retired(id) && !running(userId).slice(1).some((s) => s.id === id)) return false;
      if (reason === OVERLAP_REFUNDED) state.refuseRefundedMark?.();
      const row = state.reservations[`sub:${id}`] ?? (state.reservations[`sub:${id}`] = { user_id: userId, claimed_tier: "regular", resolution: "duplicate", refund_reason: null, subscription_id: id });
      if (reason === OVERLAP_REFUNDED && (row.refund_status === "pending" || row.refund_status === "failed")) { row.refund_reason = OVERLAP_REFUND_PENDING; return false; }
      row.refund_reason = reason;
      return true;
    },
    // Loop 3b: the answer also says whether the plan was put back. This fake keeps no plan (see loop3b-regressions).
    releaseSubscriptionDuplicate: async (userId, id) => {
      const row = state.reservations[`sub:${id}`];
      if (!row || row.user_id !== userId || row.refund_reason !== OVERLAP_REFUND_PENDING || row.refund_id || row.refund_status) return { released: false, planRestored: false };
      delete state.reservations[`sub:${id}`];
      return { released: true, planRestored: false };
    },
    foundingSeatPaid: async () => {}, releaseFoundingHold: async () => {},
    getSubscription: async (id) => (state.subs[id] ? mirror(id, state.subs[id].user_id) : null),
    getCheckoutSubscription: async (id, userId) => mirror(id, userId),
    refreshSubscription: async (event) => event,
    projectSubscription: async (s) => { if (retired(s.id)) return { accepted: false }; state.subs[s.id] = { id: s.id, user_id: s.user_id, status: s.status, created: state.subs[s.id]?.created ?? t0 }; return { accepted: true }; },
    applyCheckoutPlan: async () => new Date((t0 + 30 * 86400) * 1000).toISOString(),
    upsertInvoice: async () => false,
    recordRefund: async () => {}, recordDispute: async () => {},
    getCharge: async (id) => ({ invoiceId: `in_of_${id}`, paymentIntentId: `pi_of_${id}`, amount: 9700 }),
    recordAddon: async () => true,
    businessDaysFrom: (start) => start,
    notify: async (userId, notice) => { if (state.failNotify > 0) { state.failNotify--; throw new Error("email is down"); } state.notices.push({ userId, kind: notice.kind }); },
    log: async (a, d) => { if (state.failLog[a] > 0) { state.failLog[a]--; throw new Error("audit log is down"); } state.logs.push({ a, d }); },
  };
  const twoRunning = () => {
    state.subs.sub_a = { id: "sub_a", user_id: "u1", status: "active", created: t0 - 120 };
    state.subs.sub_b = { id: "sub_b", user_id: "u1", status: "active", created: t0 - 60 };
  };
  return { deps, state, twoRunning };
}
const subEvent = (id: string, status = "active", created = t0) => ev(`evt_${id}_${created}`, "customer.subscription.updated", { id, status, metadata: { user_id: "u1" }, customer: "cus_1", items: { data: [{ price: { id: "price_r_m" }, current_period_end: t0 + 30 * 86400 }] } }, created);
const checkoutEvent = (session: string, subscription: string, price = "price_r_m") => ev(`evt_${session}`, "checkout.session.completed", { id: session, mode: "subscription", subscription, invoice: `in_${session}`, payment_intent: null, amount_total: 9700, metadata: { user_id: "u1", price_id: price } });
const refundEvent = (id: string, refund: string, status: string, extra: Record<string, unknown> = {}, created = t0 + 60) => ev(id, "refund.updated", { id: refund, status, amount: 9700, charge: "ch_1", created: t0 + 30, ...extra }, created);
const actions = (state: { logs: { a: string }[] }) => state.logs.map((l) => l.a);

describe("High 1: an overlapping subscription is canceled only while the kept one is still running", () => {
  it("when the kept subscription ends after the first look, the retirement is taken back and nothing is canceled", async () => {
    const { deps, state, twoRunning } = billing();
    twoRunning();
    // Stripe says A is running when it is first asked. A ends before it is asked again, after the mark.
    state.onKeptRead.push(() => { state.stripe.sub_a = "canceled"; });
    const r = await handleStripeEvent(subEvent("sub_b"), deps);
    expect(state.keptReads).toBe(2);
    expect(state.settlements).toEqual([]);
    expect(state.canceled).toEqual([]);
    // B is the member's last running subscription: it is no longer marked, so it carries the plan again.
    expect(state.reservations["sub:sub_b"]).toBeUndefined();
    expect(state.subs.sub_b.status).toBe("active");
    expect(state.logs).toEqual([{ a: "overlapping_subscription_keeper_ended", d: { userId: "u1", subscriptionId: "sub_b", keptSubscriptionId: "sub_a", keptStatus: "canceled", released: true } }]);
    expect(r.note).toBe("subscription active mirrored");
  });

  it("the second look decides, whatever the first one said", async () => {
    for (const ended of ["canceled", "unpaid", "incomplete_expired", "paused"]) {
      const { deps, state, twoRunning } = billing();
      twoRunning();
      state.onKeptRead.push(() => { state.stripe.sub_a = ended; });
      await handleStripeEvent(subEvent("sub_b"), deps);
      expect(state.canceled).toEqual([]); expect(state.settlements).toEqual([]);
    }
    // Past due still holds the plan while payment is retried: the duplicate is retired as before.
    const { deps, state, twoRunning } = billing();
    twoRunning();
    state.onKeptRead.push(() => { state.stripe.sub_a = "past_due"; });
    await handleStripeEvent(subEvent("sub_b"), deps);
    expect(state.canceled).toEqual(["sub_b"]);
  });

  it("an overlap retired earlier, with its refund on the way, is not canceled either once the kept one has ended, and is reported", async () => {
    const { deps, state, twoRunning } = billing({ refunds: [{ status: "pending", refundId: "re_b" }] });
    twoRunning();
    await handleStripeEvent(subEvent("sub_b"), deps);
    expect(state.reservations["sub:sub_b"]).toMatchObject({ refund_reason: OVERLAP_REFUND_PENDING, refund_status: "pending" });
    expect(state.canceled).toEqual([]);   // the refund is not confirmed, so B is still running at Stripe (High 2)

    state.stripe.sub_a = "canceled";
    await handleStripeEvent(subEvent("sub_b", "active", t0 + 600), deps);
    expect(state.settlements).toHaveLength(1);   // nothing more was asked of Stripe
    expect(state.canceled).toEqual([]);
    // A refund already exists, so the mark stays and a person decides.
    expect(state.reservations["sub:sub_b"]).toMatchObject({ refund_reason: OVERLAP_REFUND_PENDING, refund_status: "pending" });
    expect(state.logs.at(-2)).toEqual({ a: "overlapping_subscription_keeper_ended", d: { userId: "u1", subscriptionId: "sub_b", keptSubscriptionId: "sub_a", keptStatus: "canceled", released: false } });
    expect(state.logs.at(-1)).toEqual({ a: "overlapping_subscriptions_detected", d: { userId: "u1", subscriptionIds: ["sub_b"] } });
  });

  it("an overlap Stripe has already ended has nothing left to cancel, so its refund is finished whatever the kept one does", async () => {
    const { deps, state, twoRunning } = billing();
    twoRunning();
    state.reservations["sub:sub_b"] = { user_id: "u1", claimed_tier: "regular", resolution: "duplicate", refund_reason: OVERLAP_REFUND_PENDING, subscription_id: "sub_b", refund_status: "failed", refund_id: "re_old" };
    state.stripe.sub_b = "canceled"; state.stripe.sub_a = "canceled";
    await handleStripeEvent(ev("evt_b_deleted", "customer.subscription.deleted", { id: "sub_b", status: "canceled", metadata: { user_id: "u1", duplicate_checkout: "1" } }), deps);
    expect(state.settlements.map((c) => c.sessionId)).toEqual(["sub:sub_b"]);
    expect(state.canceled).toEqual([]);
    expect(state.reservations["sub:sub_b"]).toMatchObject({ refund_reason: OVERLAP_REFUNDED, refund_status: "succeeded" });
  });

  it("when Stripe cannot say whether the kept subscription is running, the event fails and nothing is canceled", async () => {
    const { deps, state, twoRunning } = billing();
    twoRunning();
    state.reservations["sub:sub_b"] = { user_id: "u1", claimed_tier: "regular", resolution: "duplicate", refund_reason: OVERLAP_REFUND_PENDING, subscription_id: "sub_b" };
    state.stripeDown = true;
    await expect(handleStripeEvent(ev("evt_b", "customer.subscription.updated", { id: "sub_b", status: "active", metadata: { user_id: "u1", duplicate_checkout: "1" } }), deps)).rejects.toThrow("stripe is down");
    expect(state.settlements).toEqual([]); expect(state.canceled).toEqual([]);
    expect(state.processed.has("evt_b")).toBe(false);   // given back, so Stripe's next delivery is handled
  });

  it("with the kept subscription still running at the second look, the duplicate is refunded and canceled as before", async () => {
    const { deps, state, twoRunning } = billing();
    twoRunning();
    const r = await handleStripeEvent(subEvent("sub_b"), deps);
    expect(r.note).toBe("overlapping subscription canceled and refunded");
    expect(state.keptReads).toBe(2);
    expect(state.canceled).toEqual(["sub_b"]);
    expect(stateOf(state, "sub:sub_b")).toEqual({ refund_reason: OVERLAP_REFUNDED, refund_status: "succeeded", told: true });
  });

  // Loop 3b changed this call: it carries what Stripe says about the subscription and answers with two facts
  // (the plan put back as well). What it sends is checked in loop3b-regressions.test.ts.
  it("the data layer takes a retirement back through the database, under the member's lock", async () => {
    mocks.stripe.subscriptions.retrieve.mockResolvedValue({ id: "sub_b", status: "active" });
    mocks.from.mockImplementation(() => { const q: Record<string, any> = { then: (resolve: (v: unknown) => unknown) => Promise.resolve({ data: null, error: null }).then(resolve) }; for (const m of ["select", "eq", "maybeSingle"]) q[m] = () => q; return q; });
    mocks.rpc.mockResolvedValue({ data: { released: true, restored: false }, error: null });
    expect(await realDeps().releaseSubscriptionDuplicate!("u1", "sub_b", null)).toEqual({ released: true, planRestored: false });
    expect(mocks.rpc).toHaveBeenCalledExactlyOnceWith("release_subscription_duplicate", { p_user: "u1", p_subscription: "sub_b", p_current: null, p_kept: null });
    mocks.rpc.mockResolvedValue({ data: { released: false, restored: false }, error: null });
    expect(await realDeps().releaseSubscriptionDuplicate!("u1", "sub_b", null)).toEqual({ released: false, planRestored: false });
  });
});
const stateOf = (state: { reservations: Record<string, Row> }, key: string) => { const r = state.reservations[key]; return { refund_reason: r.refund_reason, refund_status: r.refund_status, told: !!r.told }; };

// What Stripe holds for the adapter tests: one subscription, the paid payments of its invoice and their refunds.
function stripeWorld(w: { subscription?: { status: string; metadata?: Record<string, string> }; payments?: { invoice: string; intent: string; paid: number }[]; refunds?: Record<string, RefundRow[]>; create?: (paymentId: string) => RefundRow | Error }) {
  const order: string[] = [];
  const refunds = w.refunds ?? {};
  mocks.stripe.subscriptions.retrieve.mockImplementation(async () => { order.push("retrieve"); return w.subscription ?? { status: "active" }; });
  mocks.stripe.subscriptions.update.mockImplementation(async () => { order.push("mark"); });
  mocks.stripe.subscriptions.cancel.mockImplementation(async () => { order.push("cancel"); });
  mocks.stripe.invoicePayments.list.mockImplementation((params: { invoice?: string; payment?: { payment_intent: string } }) => {
    order.push("payments");
    return listOf((w.payments ?? []).filter((p) => (params.invoice ? p.invoice === params.invoice : p.intent === params.payment?.payment_intent))
      .map((p) => ({ invoice: p.invoice, status: "paid", amount_paid: p.paid, payment: { type: "payment_intent", payment_intent: p.intent } })));
  });
  mocks.stripe.refunds.list.mockImplementation((params: { payment_intent?: string; charge?: string }) => { order.push("refunds"); return listOf(refunds[params.payment_intent ?? params.charge ?? ""] ?? []); });
  mocks.stripe.refunds.create.mockImplementation(async (params: { payment_intent?: string; charge?: string }) => {
    order.push("refund");
    const id = params.payment_intent ?? params.charge ?? "";
    const made = w.create ? w.create(id) : { id: `re_${id}`, status: "succeeded", amount: (w.payments ?? []).find((p) => p.intent === id)?.paid ?? 9700, created: t0 };
    if (made instanceof Error) throw made;
    return made;
  });
  return order;
}
const overlap = { sessionId: "sub:sub_b", subscriptionId: "sub_b", invoiceId: "in_b", paymentIntentId: null, amountTotal: 9700 };
const onePayment = [{ invoice: "in_b", intent: "pi_b", paid: 9700 }];

describe("High 2: the duplicate subscription is canceled after its payment is verified as returned, not before", () => {
  it("looks up the payment and settles the refund first, and cancels last", async () => {
    const order = stripeWorld({ payments: onePayment });
    expect(await realDeps().refundDuplicateCheckout(overlap)).toEqual({ status: "succeeded", refundId: "re_pi_b", refundCreated: new Date(t0 * 1000) });
    // Loop 3b, Medium 2: the mark at Stripe comes after the payments are found, and still before the refund.
    expect(order).toEqual(["retrieve", "payments", "mark", "refunds", "refund", "cancel"]);
    expect(mocks.stripe.subscriptions.cancel).toHaveBeenCalledExactlyOnceWith("sub_b", { invoice_now: false, prorate: false });
  });

  it("a refund that is still pending leaves the subscription running", async () => {
    for (const status of ["pending", "requires_action"]) {
      vi.clearAllMocks();
      stripeWorld({ payments: onePayment, create: () => ({ id: "re_wait", status, amount: 9700, created: t0 }) });
      expect((await realDeps().refundDuplicateCheckout(overlap)).status).toBe("pending");
      expect(mocks.stripe.subscriptions.cancel).not.toHaveBeenCalled();
      // It is marked all the same, so its own events are recognised.
      expect(mocks.stripe.subscriptions.update).toHaveBeenCalledExactlyOnceWith("sub_b", { metadata: { duplicate_checkout: "1" } });
    }
  });

  it("a refund that failed leaves the subscription running", async () => {
    stripeWorld({ payments: onePayment, create: () => ({ id: "re_bad", status: "failed", amount: 9700, created: t0 }) });
    expect(await realDeps().refundDuplicateCheckout(overlap)).toMatchObject({ status: "failed", refundId: "re_bad" });
    expect(mocks.stripe.subscriptions.cancel).not.toHaveBeenCalled();

    vi.clearAllMocks();
    stripeWorld({ payments: onePayment, refunds: { pi_b: Array.from({ length: MAX_REFUND_ATTEMPTS }, (_, i) => ({ id: `re_bad_${i}`, status: "failed", amount: 9700, created: t0 - i })) } });
    expect(await realDeps().refundDuplicateCheckout(overlap)).toMatchObject({ status: "failed", refundId: "re_bad_0" });
    expect(mocks.stripe.refunds.create).not.toHaveBeenCalled();
    expect(mocks.stripe.subscriptions.cancel).not.toHaveBeenCalled();
  });

  it("when no payment is found the request fails before anything is canceled", async () => {
    stripeWorld({ payments: [] });
    await expect(realDeps().refundDuplicateCheckout(overlap)).rejects.toThrow("no payment found to refund yet");
    expect(mocks.stripe.subscriptions.cancel).not.toHaveBeenCalled();
    expect(mocks.stripe.refunds.create).not.toHaveBeenCalled();
  });

  it("when Stripe refuses the refund the subscription is not canceled", async () => {
    stripeWorld({ payments: onePayment, create: () => new Error("stripe is down") });
    await expect(realDeps().refundDuplicateCheckout(overlap)).rejects.toThrow("stripe is down");
    expect(mocks.stripe.subscriptions.cancel).not.toHaveBeenCalled();
  });

  it("is safe to repeat: a refund already made is not made again, and a subscription already canceled is left alone", async () => {
    const done = { pi_b: [{ id: "re_done", status: "succeeded", amount: 9700, created: t0 }] };
    // The refund succeeded on an earlier delivery that stopped before the cancellation.
    stripeWorld({ payments: onePayment, refunds: done, subscription: { status: "active", metadata: { duplicate_checkout: "1" } } });
    expect(await realDeps().refundDuplicateCheckout(overlap)).toMatchObject({ status: "succeeded", refundId: "re_done" });
    expect(mocks.stripe.refunds.create).not.toHaveBeenCalled();
    expect(mocks.stripe.subscriptions.update).not.toHaveBeenCalled();   // already marked
    expect(mocks.stripe.subscriptions.cancel).toHaveBeenCalledTimes(1);

    vi.clearAllMocks();
    stripeWorld({ payments: onePayment, refunds: done, subscription: { status: "canceled" } });
    expect(await realDeps().refundDuplicateCheckout(overlap)).toMatchObject({ status: "succeeded", refundId: "re_done" });
    expect(mocks.stripe.subscriptions.update).not.toHaveBeenCalled();
    expect(mocks.stripe.subscriptions.cancel).not.toHaveBeenCalled();
  });

  it("a checkout that charged nothing has nothing to verify, and its subscription is canceled", async () => {
    stripeWorld({ payments: [] });
    expect(await realDeps().refundDuplicateCheckout({ ...overlap, amountTotal: 0 })).toEqual({ status: "none", refundId: null });
    expect(mocks.stripe.subscriptions.cancel).toHaveBeenCalledTimes(1);
  });

  it("a duplicate checkout whose refund was pending is settled again, and so canceled, when the refund's event says it succeeded", async () => {
    const { deps, state } = billing({ refunds: [{ status: "pending", refundId: "re_dup" }] });
    state.subs.sub_a = { id: "sub_a", user_id: "u1", status: "active", created: t0 - 120 };
    const first = await handleStripeEvent(checkoutEvent("cs_dup", "sub_dup"), deps);
    expect(first.note).toBe("duplicate checkout: refund not confirmed yet; the subscription is canceled once the payment is returned");
    expect(state.canceled).toEqual([]);
    expect(actions(state)).toEqual(["duplicate_refund_pending"]);

    const done = await handleStripeEvent(refundEvent("evt_re_dup", "re_dup", "succeeded", { metadata: { refund_for: "cs_dup" } }), deps);
    expect(done.note).toBe("refund of a retired payment confirmed");
    // The settlement is run again from what the refund's own charge says was paid.
    expect(state.settlements[1]).toEqual({ sessionId: "cs_dup", subscriptionId: "sub_dup", invoiceId: "in_of_ch_1", paymentIntentId: "pi_of_ch_1", amountTotal: 9700 });
    expect(state.canceled).toEqual(["sub_dup"]);
    expect(actions(state)).toEqual(["duplicate_refund_pending", "duplicate_checkout_refunded"]);
  });
});

describe("High 3: a payment counts as returned only when the succeeded refunds add up to all that was paid", () => {
  const api = (lists: Record<string, RefundRow[]>, made?: (paymentId: string) => RefundRow | Error) => {
    const create = vi.fn(async (paymentId: string, _key: string, _metadata: Record<string, string>) => {
      const row = made ? made(paymentId) : { id: `re_new_${paymentId}`, status: "succeeded", amount: 9700 };
      if (row instanceof Error) throw row;
      return row;
    });
    const list = vi.fn(async (paymentId: string) => lists[paymentId] ?? []);
    const refundApi: RefundApi = { list, create };
    return { refundApi, create, list };
  };
  const one = { sessionId: "cs_1", payments: [{ id: "pi_1", amountPaid: 9700 }] };

  it("a part refund that succeeded is not the whole: the rest is asked for, and only the sum makes it returned", async () => {
    const part = [{ id: "re_part", status: "succeeded", amount: 2000, created: t0 - 50 }];
    const rest = api({ pi_1: part }, () => ({ id: "re_rest", status: "succeeded", amount: 7700, created: t0 }));
    expect(await settleDuplicateRefund(rest.refundApi, one)).toEqual({ status: "succeeded", refundId: "re_rest", refundCreated: new Date(t0 * 1000) });
    // No amount is sent: Stripe refunds what is left of the payment, so the request is the same on every attempt.
    expect(rest.create).toHaveBeenCalledExactlyOnceWith("pi_1", "duplicate-checkout-refund:cs_1", { refund_for: "cs_1" });

    // The remainder is on its way: not returned yet.
    const waiting = api({ pi_1: part }, () => ({ id: "re_rest", status: "pending", amount: 7700, created: t0 }));
    expect(await settleDuplicateRefund(waiting.refundApi, one)).toMatchObject({ status: "pending", refundId: "re_rest" });
  });

  it("the refund Stripe makes is itself checked against what was paid", async () => {
    // Stripe returns less than the payment took (part of it is no longer refundable). That is not "returned".
    const less = api({}, () => ({ id: "re_less", status: "succeeded", amount: 5000, created: t0 }));
    expect((await settleDuplicateRefund(less.refundApi, one)).status).toBe("pending");
  });

  it("a small pending refund is waited for, and is never taken for the whole payment", async () => {
    const small = api({ pi_1: [{ id: "re_small", status: "pending", amount: 500, created: t0 }] });
    expect(await settleDuplicateRefund(small.refundApi, one)).toEqual({ status: "pending", refundId: "re_small", refundCreated: new Date(t0 * 1000) });
    expect(small.create).not.toHaveBeenCalled();
    // Once it has succeeded the sum is 500 of 9700, so the rest is refunded.
    const after = api({ pi_1: [{ id: "re_small", status: "succeeded", amount: 500, created: t0 }] }, () => ({ id: "re_rest", status: "succeeded", amount: 9200, created: t0 + 5 }));
    expect(await settleDuplicateRefund(after.refundApi, one)).toMatchObject({ status: "succeeded", refundId: "re_rest" });
    expect(after.create).toHaveBeenCalledTimes(1);
  });

  it("several succeeded refunds that together cover the payment are enough, without a new one", async () => {
    const parts = api({ pi_1: [{ id: "re_1", status: "succeeded", amount: 4000, created: t0 - 9 }, { id: "re_2", status: "succeeded", amount: 5700, created: t0 - 3 }, { id: "re_x", status: "failed", amount: 9700, created: t0 - 20 }] });
    expect(await settleDuplicateRefund(parts.refundApi, one)).toEqual({ status: "succeeded", refundId: "re_2", refundCreated: new Date((t0 - 3) * 1000) });
    expect(parts.create).not.toHaveBeenCalled();
  });

  it("an invoice paid by two payments is returned only when both are", async () => {
    const two = { sessionId: "cs_2", payments: [{ id: "pi_1", amountPaid: 5000 }, { id: "pi_2", amountPaid: 4700 }] };
    // The first payment's refund succeeded earlier. The second has none yet.
    const half = api({ pi_1: [{ id: "re_first", status: "succeeded", amount: 5000, created: t0 - 10 }] }, () => ({ id: "re_second", status: "pending", amount: 4700, created: t0 }));
    expect(await settleDuplicateRefund(half.refundApi, two)).toMatchObject({ status: "pending", refundId: "re_second" });
    // Each payment has its own request key, so one refund is never taken for the other's.
    expect(half.create).toHaveBeenCalledExactlyOnceWith("pi_2", "duplicate-checkout-refund:cs_2:pi_2", { refund_for: "cs_2" });

    const both = api({ pi_1: [{ id: "re_first", status: "succeeded", amount: 5000, created: t0 - 10 }], pi_2: [{ id: "re_second", status: "succeeded", amount: 4700, created: t0 }] });
    expect(await settleDuplicateRefund(both.refundApi, two)).toMatchObject({ status: "succeeded", refundId: "re_second" });
    expect(both.create).not.toHaveBeenCalled();

    const spent = api({ pi_1: [{ id: "re_first", status: "succeeded", amount: 5000, created: t0 - 10 }], pi_2: Array.from({ length: MAX_REFUND_ATTEMPTS }, (_, i) => ({ id: `re_bad_${i}`, status: "failed", amount: 4700, created: t0 - i })) });
    expect(await settleDuplicateRefund(spent.refundApi, two)).toMatchObject({ status: "failed", refundId: "re_bad_0" });
  });

  it("a repeated request that Stripe answers with its first reply does not count the same refund twice", async () => {
    const replay = api({ pi_1: [{ id: "re_part", status: "succeeded", amount: 2000, created: t0 }] }, () => ({ id: "re_part", status: "succeeded", amount: 2000, created: t0 }));
    expect((await settleDuplicateRefund(replay.refundApi, one)).status).toBe("pending");
  });

  it("Stripe saying nothing is left to refund counts as returned, and names the refund that returned it", async () => {
    let reads = 0;
    const gone: RefundApi = {
      list: async () => (reads++ === 0 ? [] : [{ id: "re_elsewhere", status: "succeeded", amount: 9700, created: t0 }]),
      create: async () => { throw Object.assign(new Error("already refunded"), { code: "charge_already_refunded" }); },
    };
    expect(await settleDuplicateRefund(gone, one)).toMatchObject({ status: "succeeded", refundId: "re_elsewhere" });
  });

  it("the data layer refunds every paid payment of the invoice, not the first payment intent it finds", async () => {
    const order = stripeWorld({ payments: [{ invoice: "in_b", intent: "pi_1", paid: 5000 }, { invoice: "in_b", intent: "pi_2", paid: 4700 }] });
    expect(await realDeps().refundDuplicateCheckout(overlap)).toMatchObject({ status: "succeeded" });
    expect(mocks.stripe.invoicePayments.list).toHaveBeenCalledExactlyOnceWith({ invoice: "in_b", status: "paid", limit: 100 });
    expect(mocks.stripe.refunds.create.mock.calls).toEqual([
      [{ payment_intent: "pi_1", reason: "duplicate", metadata: { refund_for: "sub:sub_b" } }, { idempotencyKey: "duplicate-checkout-refund:sub:sub_b:pi_1" }],
      [{ payment_intent: "pi_2", reason: "duplicate", metadata: { refund_for: "sub:sub_b" } }, { idempotencyKey: "duplicate-checkout-refund:sub:sub_b:pi_2" }],
    ]);
    expect(order.at(-1)).toBe("cancel");
  });

  it("with one of the two payments not returned, the invoice is not returned and the subscription is not canceled", async () => {
    stripeWorld({ payments: [{ invoice: "in_b", intent: "pi_1", paid: 5000 }, { invoice: "in_b", intent: "pi_2", paid: 4700 }],
      create: (id) => ({ id: `re_${id}`, status: id === "pi_2" ? "pending" : "succeeded", amount: id === "pi_2" ? 4700 : 5000, created: t0 }) });
    expect(await realDeps().refundDuplicateCheckout(overlap)).toMatchObject({ status: "pending", refundId: "re_pi_2" });
    expect(mocks.stripe.subscriptions.cancel).not.toHaveBeenCalled();
  });

  it("payments that do not add up to what the invoice took are not refunded as if they did", async () => {
    stripeWorld({ payments: [{ invoice: "in_b", intent: "pi_1", paid: 5000 }] });
    await expect(realDeps().refundDuplicateCheckout(overlap)).rejects.toThrow("payments found cover 5000 of 9700");
    expect(mocks.stripe.refunds.create).not.toHaveBeenCalled();
    expect(mocks.stripe.subscriptions.cancel).not.toHaveBeenCalled();
  });

  it("starting from one payment intent, the whole invoice it paid is settled", async () => {
    stripeWorld({ payments: [{ invoice: "in_x", intent: "pi_1", paid: 5000 }, { invoice: "in_x", intent: "pi_2", paid: 4700 }] });
    await realDeps().refundDuplicateCheckout({ sessionId: "cs_x", subscriptionId: null, invoiceId: null, paymentIntentId: "pi_1", amountTotal: 5000 });
    expect(mocks.stripe.invoicePayments.list.mock.calls.map(([p]) => p)).toEqual([
      { payment: { type: "payment_intent", payment_intent: "pi_1" }, status: "paid", limit: 100 },
      { invoice: "in_x", status: "paid", limit: 100 },
    ]);
    expect(mocks.stripe.refunds.create.mock.calls.map(([p]) => p.payment_intent)).toEqual(["pi_1", "pi_2"]);
  });

  it("the event of one refund succeeding records nothing by itself: a part refund is not announced as the refund", async () => {
    // Someone refunded 500 by hand while our own refund request could not be made yet; that pending refund is the one on record.
    const { deps, state } = billing({ overCapacity: ["cs_f"], refunds: [{ status: "pending", refundId: "re_small" }, { status: "pending", refundId: "re_rest" }] });
    await handleStripeEvent(checkoutEvent("cs_f", "sub_f", "price_f_m"), deps);
    // The 500 succeeds. Stripe, asked again, says the rest is only now on its way.
    const part = await handleStripeEvent(refundEvent("evt_small", "re_small", "succeeded", { amount: 500 }), deps);
    expect(part.note).toBe("refund of a retired payment is not complete yet");
    expect(state.reservations.cs_f).toMatchObject({ refund_status: "pending", refund_id: "re_rest" });
    expect(state.notices).toEqual([]); expect(state.canceled).toEqual([]);
    expect(actions(state)).not.toContain("duplicate_checkout_refunded");

    // The rest succeeds: now the payment is back, the subscription goes and the member is told.
    const whole = await handleStripeEvent(refundEvent("evt_rest", "re_rest", "succeeded", { amount: 9200, metadata: { refund_for: "cs_f" } }, t0 + 120), deps);
    expect(whole.note).toBe("refund of a retired payment confirmed");
    expect(state.notices).toEqual([{ userId: "u1", kind: "founding_seat_unavailable" }]);
    expect(state.canceled).toEqual(["sub_f"]);
  });

  it("a refund that is not of a retired payment is left to the books", async () => {
    const { deps, state } = billing();
    const r = await handleStripeEvent(refundEvent("evt_other", "re_other", "succeeded"), deps);
    expect(r.note).toBe("refund status recorded");
    expect(state.settlements).toEqual([]); expect(state.notices).toEqual([]);
  });
});

describe("High 4: old news of a refund succeeding cannot undo a newer failure", () => {
  it("a late succeeded event after the refund failed announces nothing: Stripe is asked, and says failed", async () => {
    // Every attempt has failed: asked again, Stripe keeps answering "failed".
    const failed: RefundOutcome = { status: "failed", refundId: "re_f" };
    const { deps, state } = billing({ overCapacity: ["cs_f"], refunds: [{ status: "pending", refundId: "re_f" }, failed, failed] });
    await handleStripeEvent(checkoutEvent("cs_f", "sub_f", "price_f_m"), deps);
    const fail = await handleStripeEvent(ev("evt_fail", "refund.failed", { id: "re_f", status: "failed", amount: 1700, charge: "ch_1", metadata: { refund_for: "cs_f" } }, t0 + 300), deps);
    expect(fail.note).toBe("refund of a retired payment failed; it is owed again");
    expect(state.logs.filter((l) => l.a === "duplicate_refund_failed")).toHaveLength(1);

    // The older "succeeded" event of the same refund is delivered after the failure.
    const late = await handleStripeEvent(refundEvent("evt_late", "re_f", "succeeded", { metadata: { refund_for: "cs_f" } }, t0 + 100), deps);
    expect(late.note).toBe("refund of a retired payment failed; it is owed again");
    expect(state.reservations.cs_f).toMatchObject({ refund_status: "failed", refund_id: "re_f" });
    expect(state.notices).toEqual([]); expect(state.canceled).toEqual([]);
    expect(actions(state)).not.toContain("duplicate_checkout_refunded");
    // Nothing new happened, so the failure is not reported a second time.
    expect(state.logs.filter((l) => l.a === "duplicate_refund_failed")).toHaveLength(1);
  });

  it("when the record is ahead of what was just read, the record wins", async () => {
    // The settlement read "succeeded" a moment before the failure was booked; the database keeps "failed".
    const { deps, state } = billing({ overCapacity: ["cs_f"] });
    const record = deps.recordDuplicateRefund!;
    deps.recordDuplicateRefund = async (c) => {
      const r = state.reservations[c.sessionId!];
      if (!r.refund_status) Object.assign(r, { refund_id: c.refundId, refund_status: "failed" });   // the failure arrived first
      return record(c);
    };
    const r = await handleStripeEvent(checkoutEvent("cs_f", "sub_f", "price_f_m"), deps);
    expect(r.note).toBe("founding seat no longer available: refund failed; the subscription is canceled once the payment is returned");
    expect(state.reservations.cs_f.refund_status).toBe("failed");
    expect(state.notices).toEqual([]);
    expect(actions(state)).toEqual(["founding_seat_over_capacity", "duplicate_refund_failed"]);
  });

  it("the data layer sends when Stripe created the refund and which event is handling it", async () => {
    mocks.rpc.mockResolvedValue({ data: { session: "cs_1", user_id: "u1", subscription_id: "sub_1", refund_reason: null, refund_status: "failed", announce: false, reopened: false, applied: false }, error: null });
    const record = await realDeps().recordDuplicateRefund!({ sessionId: "cs_1", refundId: "re_1", status: "succeeded", refundCreated: new Date(t0 * 1000), claim: "evt_1" });
    // Loop 3b, Medium 4: the news is sent as a list, one entry per payment, each naming its payment when known.
    expect(rpcCalls("note_duplicate_refund")).toEqual([{ p_session: "cs_1", p_news: [{ refund: "re_1", status: "succeeded", created: "2026-01-01T00:00:00.000Z", payment: null }], p_claim: "evt_1" }]);
    // The answer carries the state on record, which here is ahead of the news.
    expect(record).toEqual({ sessionId: "cs_1", userId: "u1", subscriptionId: "sub_1", reason: null, announce: false, reopened: false, refundStatus: "failed" });
    expect(rpcCalls("record_duplicate_refund")).toEqual([]);
  });

  it("the webhook passes the refund's creation time and the event id with a failure or a pending state", async () => {
    const { deps, state } = billing({ overCapacity: ["cs_f"], refunds: [{ status: "pending", refundId: "re_f" }] });
    await handleStripeEvent(checkoutEvent("cs_f", "sub_f", "price_f_m"), deps);
    const seen: unknown[] = [];
    const record = deps.recordDuplicateRefund!;
    deps.recordDuplicateRefund = async (c) => { seen.push(c); return record(c); };
    await handleStripeEvent(ev("evt_fail", "refund.failed", { id: "re_f", status: "failed", amount: 1700, charge: "ch_1", created: t0 + 30, metadata: { refund_for: "cs_f" } }, t0 + 300), deps);
    // Loop 3b, Medium 4: and the payment the refund is of, as its charge names it.
    expect(seen).toEqual([{ sessionId: "cs_f", refundId: "re_f", status: "failed", refundCreated: new Date((t0 + 30) * 1000), claim: "evt_fail", paymentId: "pi_of_ch_1" }]);
    expect(state.reservations.cs_f.refund_status).toBe("failed");
  });
});

describe("High 5: an overlap is not written down as refunded while its refund has failed", () => {
  it("a failure that arrives between the success and the mark leaves the subscription owed", async () => {
    const { deps, state, twoRunning } = billing();
    twoRunning();
    // The refund's failure is booked after "succeeded" was recorded and before "refunded" is marked.
    state.refuseRefundedMark = () => { state.reservations["sub:sub_b"].refund_status = "failed"; };
    const r = await handleStripeEvent(subEvent("sub_b"), deps);
    expect(state.reservations["sub:sub_b"]).toMatchObject({ refund_reason: OVERLAP_REFUND_PENDING, refund_status: "failed" });
    expect(actions(state)).not.toContain("overlapping_subscription_refunded");
    expect(r.note).toBe("overlapping subscription retired; it is canceled once its refund is confirmed");
    // Still owed, so the next event of the member picks it up and finishes it with a new refund.
    state.refuseRefundedMark = undefined;
    state.answers.push({ status: "succeeded", refundId: "re_retry" });
    await handleStripeEvent(ev("evt_b_again", "customer.subscription.deleted", { id: "sub_b", status: "canceled", metadata: { user_id: "u1", duplicate_checkout: "1" } }, t0 + 60), deps);
    expect(state.settlements.map((c) => c.sessionId)).toEqual(["sub:sub_b", "sub:sub_b"]);
    expect(state.reservations["sub:sub_b"]).toMatchObject({ refund_reason: OVERLAP_REFUNDED, refund_status: "succeeded", refund_id: "re_retry" });
  });

  it("the owed-refund query also finds an overlap marked refunded whose refund is pending or failed", async () => {
    const filters: unknown[][] = [];
    const q: Record<string, any> = { then: (resolve: (v: unknown) => unknown) => Promise.resolve({ data: [{ subscription_id: "sub_owed" }], error: null }).then(resolve) };
    for (const m of ["select", "eq", "not", "or"]) q[m] = (...args: unknown[]) => { filters.push([m, ...args]); return q; };
    mocks.from.mockReturnValue(q);
    mocks.rpc.mockResolvedValue({ data: [], error: null });
    mocks.stripe.subscriptions.retrieve.mockResolvedValue({ status: "active", created: t0, metadata: { user_id: "u1" }, latest_invoice: { id: "in_owed", amount_paid: 9700 } });
    const found = await realDeps().overlappingSubscriptions!("u1");
    expect(filters).toContainEqual(["or", "refund_reason.eq.overlapping_plan,and(refund_reason.eq.overlapping_plan_refunded,refund_status.in.(pending,failed))"]);
    expect(filters).toContainEqual(["eq", "resolution", "duplicate"]);
    // Still running at Stripe (its cancellation waits for the refund), and listed as owed.
    expect(found).toEqual([{ id: "sub_owed", created: new Date(t0 * 1000), metadataUserId: "u1", latestInvoiceId: "in_owed", amountPaidCents: 9700, refundPending: true, ended: false }]);
  });
});

describe("Medium 1: a paid checkout whose subscription was retired elsewhere is not the kept one", () => {
  // founding_seat_reservations and subscriptions as rows; the query builder applies the filters the code asks for.
  function tables(reservations: Record<string, unknown>[], subscriptions: Record<string, unknown>[]) {
    mocks.from.mockImplementation((name: string) => {
      let rows = name === "founding_seat_reservations" ? reservations : subscriptions;
      const q: Record<string, any> = { then: (resolve: (v: unknown) => unknown) => Promise.resolve({ data: rows, error: null }).then(resolve) };
      q.select = () => q; q.order = () => q;
      q.limit = (n: number) => { rows = rows.slice(0, n); return q; };
      q.eq = (col: string, v: unknown) => { rows = rows.filter((r) => r[col] === v); return q; };
      q.neq = (col: string, v: unknown) => { rows = rows.filter((r) => r[col] !== v); return q; };
      q.in = (col: string, vs: unknown[]) => { rows = rows.filter((r) => vs.includes(r[col])); return q; };
      q.not = (col: string) => { rows = rows.filter((r) => r[col] !== null && r[col] !== undefined); return q; };
      return q;
    });
    mocks.stripe.subscriptions.retrieve.mockImplementation(async (id: string) => ({ id, status: "active", customer: "cus_1", items: { data: [{ price: { id: "price_r_m" }, current_period_end: t0 + 30 * 86400 }] } }));
  }
  const paid = (session: string, subscription: string) => ({ checkout_session_id: session, user_id: "u1", resolution: "paid", subscription_id: subscription, claimed_tier: "regular" });
  const mark = (subscription: string) => ({ checkout_session_id: `sub:${subscription}`, user_id: "u1", resolution: "duplicate", subscription_id: subscription, claimed_tier: "regular", refund_reason: "overlapping_plan" });
  const held = (id: string) => ({ id, user_id: "u1", status: "active", founding_price: false });

  it("the latest paid checkout is passed over when its subscription carries a duplicate mark, and the fallback names the kept one", async () => {
    // sub_x was paid for, then retired as an overlap. sub_keep carries the plan and has no checkout row with its id.
    tables([paid("cs_x", "sub_x"), mark("sub_x")], [held("sub_x"), held("sub_keep")]);
    const kept = await realDeps().getPlanSubscription("u1", "sub_new");
    expect(kept?.id).toBe("sub_keep");
    expect(mocks.stripe.subscriptions.retrieve).toHaveBeenCalledExactlyOnceWith("sub_keep");
  });

  it("an older paid checkout that is not retired is found behind a newer one that is", async () => {
    tables([paid("cs_newer", "sub_x"), mark("sub_x"), paid("cs_older", "sub_keep")], []);
    expect((await realDeps().getPlanSubscription("u1", "sub_new"))?.id).toBe("sub_keep");
  });

  it("when every other subscription is retired there is no kept subscription", async () => {
    tables([paid("cs_x", "sub_x"), mark("sub_x")], [held("sub_x")]);
    expect(await realDeps().getPlanSubscription("u1", "sub_new")).toBeNull();
    expect(mocks.stripe.subscriptions.retrieve).not.toHaveBeenCalled();
  });

  it("a paid checkout that is not retired is still the kept one, and another member's mark does not count", async () => {
    tables([paid("cs_keep", "sub_keep"), { ...mark("sub_keep"), user_id: "someone-else" }], [held("sub_other")]);
    expect((await realDeps().getPlanSubscription("u1", "sub_new"))?.id).toBe("sub_keep");
  });
});

describe("Medium 2: the member is told again when the first telling did not finish", () => {
  const pendingFounding = async () => {
    const world = billing({ overCapacity: ["cs_f"], refunds: [{ status: "pending", refundId: "re_f" }] });
    await handleStripeEvent(checkoutEvent("cs_f", "sub_f", "price_f_m"), world.deps);
    return world;
  };
  const succeeded = (id: string, created = t0 + 60) => refundEvent(id, "re_f", "succeeded", { amount: 1700, metadata: { refund_for: "cs_f" } }, created);

  it("a notice that throws is sent when the event is delivered again", async () => {
    const { deps, state } = await pendingFounding();
    state.failNotify = 1;
    await expect(handleStripeEvent(succeeded("evt_ok"), deps)).rejects.toThrow("email is down");
    // The refund is on record as made, but not as told.
    expect(stateOf(state, "cs_f")).toEqual({ refund_reason: "founding_over_capacity", refund_status: "succeeded", told: false });
    expect(state.notices).toEqual([]);

    const again = await handleStripeEvent(succeeded("evt_ok"), deps);
    expect(again.note).toBe("refund of a retired payment confirmed");
    expect(state.notices).toEqual([{ userId: "u1", kind: "founding_seat_unavailable" }]);
    expect(state.reservations.cs_f.told).toBe(true);
    // From then on the same news tells nobody.
    await handleStripeEvent(succeeded("evt_later", t0 + 500), deps);
    expect(state.notices).toHaveLength(1);
    expect(state.settlements).toHaveLength(3);   // and Stripe is not asked again once all is settled
  });

  it("an audit entry that throws stops the notice, and both are done on the next delivery", async () => {
    const { deps, state } = await pendingFounding();
    state.failLog.duplicate_checkout_refunded = 1;
    await expect(handleStripeEvent(succeeded("evt_ok"), deps)).rejects.toThrow("audit log is down");
    expect(state.notices).toEqual([]); expect(state.reservations.cs_f.told).toBeFalsy();
    await handleStripeEvent(succeeded("evt_ok"), deps);
    expect(actions(state).filter((a) => a === "duplicate_checkout_refunded")).toHaveLength(1);
    expect(state.notices).toHaveLength(1);
  });

  it("the checkout event that finds the refund already made behaves the same way", async () => {
    const { deps, state } = billing({ overCapacity: ["cs_f"] });
    state.failNotify = 1;
    await expect(handleStripeEvent(checkoutEvent("cs_f", "sub_f", "price_f_m"), deps)).rejects.toThrow("email is down");
    expect(state.reservations.cs_f.told).toBeFalsy();
    const again = await handleStripeEvent(checkoutEvent("cs_f", "sub_f", "price_f_m"), deps);
    expect(again.note).toBe("founding seat no longer available: subscription canceled and payment refunded");
    expect(state.notices).toEqual([{ userId: "u1", kind: "founding_seat_unavailable" }]);
    expect(state.reservations.cs_f.told).toBe(true);
  });

  it("while one event is telling the member, another event about the same refund does not tell them too", async () => {
    const { deps, state } = await pendingFounding();
    let sibling!: Promise<unknown>;
    const notify = deps.notify;
    // A second refund event is handled in the middle of the first one's notice.
    deps.notify = async (userId, notice) => { sibling ??= handleStripeEvent(succeeded("evt_sibling", t0 + 61), { ...deps, notify }); await sibling; await notify(userId, notice); };
    await handleStripeEvent(succeeded("evt_first"), deps);
    expect(state.notices).toEqual([{ userId: "u1", kind: "founding_seat_unavailable" }]);
    expect(actions(state).filter((a) => a === "duplicate_checkout_refunded")).toHaveLength(1);
    expect(state.reservations.cs_f.told).toBe(true);
  });

  it("a plain duplicate is logged as refunded once, by whichever event confirms it", async () => {
    const { deps, state } = billing();
    state.subs.sub_a = { id: "sub_a", user_id: "u1", status: "active", created: t0 - 120 };
    const r = await handleStripeEvent(checkoutEvent("cs_dup", "sub_dup"), deps);
    expect(r.note).toBe("duplicate checkout: subscription canceled and payment refunded");
    await handleStripeEvent(refundEvent("evt_re", "re_cs_dup", "succeeded", { metadata: { refund_for: "cs_dup" } }), deps);
    expect(actions(state).filter((a) => a === "duplicate_checkout_refunded")).toHaveLength(1);
    expect(state.settlements).toHaveLength(1);
  });

  it("the data layer stores the telling with its own database call, and reads a refund without recording it", async () => {
    await realDeps().confirmRefundAnnounced!("cs_f");
    expect(mocks.rpc).toHaveBeenCalledExactlyOnceWith("confirm_duplicate_refund_told", { p_session: "cs_f" });

    const row = (told: string | null, reason: string | null = "founding_over_capacity") => ({ checkout_session_id: "cs_f", user_id: "u1", subscription_id: "sub_f", refund_reason: reason, refund_status: "succeeded", refund_told_at: told });
    const reads: unknown[][] = [];
    const answer = (rows: unknown[]) => {
      const q: Record<string, any> = { then: (resolve: (v: unknown) => unknown) => Promise.resolve({ data: rows, error: null }).then(resolve) };
      for (const m of ["select", "eq", "order", "limit"]) q[m] = (...args: unknown[]) => { reads.push([m, ...args]); return q; };
      return q;
    };
    mocks.rpc.mockClear();
    mocks.from.mockReturnValueOnce(answer([row(null)]));
    expect(await realDeps().findDuplicateRefund!({ sessionId: "cs_f", refundId: "re_f" })).toEqual({ sessionId: "cs_f", userId: "u1", subscriptionId: "sub_f", reason: "founding_over_capacity", settled: false });
    expect(reads).toContainEqual(["eq", "checkout_session_id", "cs_f"]);
    expect(reads).toContainEqual(["eq", "resolution", "duplicate"]);
    mocks.from.mockReturnValueOnce(answer([row("2026-01-01T00:00:00Z")]));
    expect((await realDeps().findDuplicateRefund!({ sessionId: null, refundId: "re_f" }))?.settled).toBe(true);
    expect(reads).toContainEqual(["eq", "refund_id", "re_f"]);
    mocks.from.mockReturnValueOnce(answer([row(null, OVERLAP_REFUNDED)]));
    expect((await realDeps().findDuplicateRefund!({ sessionId: "sub:sub_b", refundId: null }))?.settled).toBe(true);
    mocks.from.mockReturnValueOnce(answer([]));
    expect(await realDeps().findDuplicateRefund!({ sessionId: "cs_none", refundId: null })).toBeNull();
    expect(await realDeps().findDuplicateRefund!({ sessionId: null, refundId: null })).toBeNull();
    expect(mocks.rpc).not.toHaveBeenCalled();   // nothing was written
  });
});

describe("Medium 7: an older reading of a payment's refunds cannot replace a newer one", () => {
  const refund = (id: string, created: number) => ({ id, status: "succeeded", amount: 400, created });

  it("each list is sent with the moment its reading began, so the database can tell the older from the newer", async () => {
    vi.useFakeTimers();
    mocks.stripe.invoicePayments.list.mockImplementation(() => listOf([]));
    // The first reading is slow: it starts first, sees one refund, and reaches the database last.
    let finishSlow!: () => void;
    const slow = new Promise<void>((resolve) => { finishSlow = resolve; });
    mocks.stripe.refunds.list
      .mockImplementationOnce(() => (async function* () { await slow; yield refund("re_1", t0); })())
      .mockImplementationOnce(() => listOf([refund("re_2", t0 + 5), refund("re_1", t0)]));
    const charge = { chargeId: "ch_1", invoiceId: "in_1", paymentIntentId: "pi_1", amountRefunded: 400, refundedAt: new Date(t0 * 1000) };

    vi.setSystemTime(new Date("2026-12-24T10:00:00.000Z"));
    const older = realDeps().recordRefund(charge);
    vi.setSystemTime(new Date("2026-12-24T10:00:02.000Z"));
    await realDeps().recordRefund(charge);
    vi.setSystemTime(new Date("2026-12-24T10:00:03.000Z"));
    finishSlow();
    await older;

    expect(rpcCalls("record_payment_refunds")).toEqual([
      { p_invoice: "in_1", p_payment_intent: "pi_1", p_listed_at: "2026-12-24T10:00:02.000Z", p_refunds: [
        { id: "re_2", amount: 400, refunded_at: new Date((t0 + 5) * 1000).toISOString() }, { id: "re_1", amount: 400, refunded_at: new Date(t0 * 1000).toISOString() }] },
      // Arrives second, but carries the earlier reading time: the database drops it (migration 35).
      { p_invoice: "in_1", p_payment_intent: "pi_1", p_listed_at: "2026-12-24T10:00:00.000Z", p_refunds: [{ id: "re_1", amount: 400, refunded_at: new Date(t0 * 1000).toISOString() }] },
    ]);
  });

  it("the refunds read for a reinstated dispute carry their reading time as well", async () => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date("2026-12-24T11:00:00.000Z"));
    mocks.stripe.invoicePayments.list.mockImplementation(() => listOf([]));
    mocks.stripe.refunds.list.mockImplementation(() => listOf([refund("re_1", t0)]));
    await realDeps().recordDispute({ id: "dp_1", chargeId: "ch_1", invoiceId: "in_1", paymentIntentId: "pi_1", amount: 9700, state: "restored", created: new Date(t0 * 1000) });
    expect(rpcCalls("record_payment_refunds")).toEqual([{ p_invoice: "in_1", p_payment_intent: "pi_1", p_listed_at: "2026-12-24T11:00:00.000Z", p_refunds: [{ id: "re_1", amount: 400, refunded_at: new Date(t0 * 1000).toISOString() }] }]);
    expect(rpcCalls("record_payment_dispute")[0]).toMatchObject({ p_successful_refunds: 400 });
  });
});
