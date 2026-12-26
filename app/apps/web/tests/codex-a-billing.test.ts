import { beforeEach, describe, expect, it, vi } from "vitest";
import { createPlanCheckoutWith, realCheckoutDeps, type CheckoutDeps } from "@/lib/billing/checkout";
import { MAX_REFUND_ATTEMPTS, datedRefunds, realDeps, settleDuplicateRefund, type RefundApi } from "@/lib/billing/deps";
import { OVERLAP_REFUNDED, OVERLAP_REFUND_PENDING, handleStripeEvent, isHeldSubscriptionStatus, type BillingDeps, type RefundOutcome, type StripeEventLike, type SubscriptionMirror } from "@/lib/billing/webhook";

// Codex integrated audit, Loop 1, Batch A (billing): findings 1, 2, 8 and 13.
// Stripe and the database are replaced. webhook.ts, deps.ts and checkout.ts are the real ones. The database rules
// these fakes stand in for are checked against PostgreSQL in packages/db/tests/codex_integrated_audit_checks.sql.

const mocks = vi.hoisted(() => ({
  from: vi.fn(), rpc: vi.fn(), reportError: vi.fn(),
  stripe: {
    checkout: { sessions: { create: vi.fn(), retrieve: vi.fn(), expire: vi.fn() } },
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

// The billing data layer in memory. The parts that matter here follow the database:
//  * settle_plan_checkout: a second running subscription of the member makes the checkout a duplicate;
//  * mark_subscription_duplicate (migration 34): decided under the member's lock, so a subscription is retired
//    only while another running one is left;
//  * note_duplicate_refund and confirm_duplicate_refund_told (migration 35): the state of a refund, and "told" stored
//    only once the telling is done.
interface Reservation { user_id: string; resolution: string | null; refund_reason: string | null; subscription_id: string | null; refund_status?: string; refund_id?: string | null; told?: boolean; claimed_tier: "founding" | "regular" }
function billing(opts: { refunds?: RefundOutcome[]; overCapacity?: string[]; duringKeptCheck?: () => Promise<unknown> } = {}) {
  const state = {
    subs: {} as Record<string, { id: string; user_id: string; status: string; created: number }>,
    reservations: {} as Record<string, Reservation>,
    refundsAsked: [] as string[], notices: [] as { userId: string; kind: string }[], logs: [] as { a: string; d: Record<string, unknown> }[],
    recordedRefunds: [] as unknown[], processed: new Set<string>(), refundAnswers: [...(opts.refunds ?? [])], hook: opts.duringKeptCheck,
  };
  const retired = (id: string | null) => !!id && Object.values(state.reservations).some((r) => r.subscription_id === id && r.resolution === "duplicate");
  const running = (userId: string) => Object.values(state.subs).filter((s) => s.user_id === userId && isHeldSubscriptionStatus(s.status) && !retired(s.id)).sort((a, b) => a.created - b.created || a.id.localeCompare(b.id));
  const mirror = (id: string, userId: string): SubscriptionMirror => ({ id, user_id: userId, stripe_customer_id: "cus_1", status: state.subs[id]?.status ?? "active", plan: "regular", billing_period: "monthly", founding_price: false,
    price_id: "price_r_m", amount_cents: 9700, current_period_end: new Date((t0 + 30 * 86400) * 1000).toISOString(), cancel_at: null, canceled_at: null, last_event_created: null });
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
    refundDuplicateCheckout: async (c) => { state.refundsAsked.push(c.sessionId); return state.refundAnswers.shift() ?? { status: "succeeded", refundId: `re_${c.sessionId}` }; },
    recordDuplicateRefund: async ({ sessionId, refundId, status }) => {
      const key = sessionId ?? Object.keys(state.reservations).find((k) => state.reservations[k].refund_id === refundId);
      const r = key ? state.reservations[key] : undefined;
      if (!key || !r || r.resolution !== "duplicate") return null;
      const announce = status === "succeeded" && !r.told;
      const reopened = status === "failed" && r.refund_status !== "failed";
      Object.assign(r, { refund_status: status, refund_id: refundId ?? r.refund_id,
        refund_reason: status !== "succeeded" && r.refund_reason === OVERLAP_REFUNDED ? OVERLAP_REFUND_PENDING : r.refund_reason });
      return { sessionId: key, userId: r.user_id, subscriptionId: r.subscription_id, reason: r.refund_reason, announce, reopened, refundStatus: status };
    },
    findDuplicateRefund: async ({ sessionId, refundId }) => {
      const key = sessionId ?? Object.keys(state.reservations).find((k) => state.reservations[k].refund_id === refundId);
      const r = key ? state.reservations[key] : undefined;
      if (!key || !r || r.resolution !== "duplicate") return null;
      return { sessionId: key, userId: r.user_id, subscriptionId: r.subscription_id, reason: r.refund_reason, settled: r.refund_status === "succeeded" && (!!r.told || r.refund_reason === OVERLAP_REFUNDED) };
    },
    confirmRefundAnnounced: async (sessionId) => { state.reservations[sessionId].told = true; },
    isDuplicateSubscription: async (id) => retired(id),
    // The kept subscription as Stripe reports it. The real one calls Stripe here, which is where another webhook
    // handler gets its turn.
    getPlanSubscription: async (userId, duplicateId) => {
      const kept = Object.values(state.subs).find((s) => s.user_id === userId && s.id !== duplicateId);
      const seen = kept ? mirror(kept.id, userId) : null;   // Stripe's answer at this moment
      const hook = state.hook; state.hook = undefined;
      if (hook) await hook();                                // the other handler runs before this one goes on
      return seen;
    },
    restoreDuplicatePlan: async (_user, duplicateId) => { if (!state.subs[duplicateId]) return null; state.subs[duplicateId].status = "canceled"; return true; },
    overlappingSubscriptions: async (userId) => {
      const owed = Object.values(state.reservations).filter((r) => r.user_id === userId && r.resolution === "duplicate" && r.refund_reason === OVERLAP_REFUND_PENDING).map((r) => r.subscription_id!);
      const extra = running(userId).slice(1).map((s) => s.id);
      return [...new Set([...owed, ...extra])].map((id) => ({ id, created: new Date(state.subs[id].created * 1000), metadataUserId: userId, latestInvoiceId: `in_${id}`, amountPaidCents: 9700, refundPending: owed.includes(id) }));
    },
    markSubscriptionDuplicate: async (userId, id, reason) => {
      if (state.subs[id]?.user_id !== userId) return false;
      if (!retired(id) && !running(userId).slice(1).some((s) => s.id === id)) return false;
      state.reservations[`sub:${id}`] = { ...(state.reservations[`sub:${id}`] ?? { user_id: userId, claimed_tier: "regular" as const }), resolution: "duplicate", refund_reason: reason, subscription_id: id };
      return true;
    },
    foundingSeatPaid: async () => {}, releaseFoundingHold: async () => {},
    getSubscription: async (id) => (state.subs[id] ? mirror(id, state.subs[id].user_id) : null),
    getCheckoutSubscription: async (id, userId) => mirror(id, userId),
    refreshSubscription: async (event) => event,
    projectSubscription: async (s) => { if (retired(s.id)) return { accepted: false }; state.subs[s.id] = { id: s.id, user_id: s.user_id, status: s.status, created: state.subs[s.id]?.created ?? t0 }; return { accepted: true }; },
    applyCheckoutPlan: async () => new Date((t0 + 30 * 86400) * 1000).toISOString(),
    upsertInvoice: async () => false,
    recordRefund: async (refund) => { state.recordedRefunds.push(refund); },
    recordDispute: async () => {},
    getCharge: async () => ({ invoiceId: "in_1", paymentIntentId: "pi_1", amount: 9700 }),
    recordAddon: async () => true,
    businessDaysFrom: (start) => start,
    notify: async (userId, notice) => { state.notices.push({ userId, kind: notice.kind }); },
    log: async (a, d) => { state.logs.push({ a, d }); },
  };
  return { deps, state };
}
const subEvent = (id: string, status = "active", created = t0) => ev(`evt_${id}_${created}`, "customer.subscription.updated", { id, status, metadata: { user_id: "u1" }, customer: "cus_1", items: { data: [{ price: { id: "price_r_m" }, current_period_end: t0 + 30 * 86400 }] } }, created);
const checkoutEvent = (session: string, subscription: string, price = "price_r_m") => ev(`evt_${session}`, "checkout.session.completed", { id: session, mode: "subscription", subscription, payment_intent: `pi_${session}`, amount_total: 9700, metadata: { user_id: "u1", price_id: price } });

describe("finding 1: two handlers can never retire one subscription each", () => {
  it("when the checkout of A is settled as a duplicate while the overlap handler is checking A, B is not retired", async () => {
    let other!: Promise<unknown>;
    const { deps, state } = billing({ duringKeptCheck: () => (other = handleStripeEvent(checkoutEvent("cs_a", "sub_a"), deps)) });
    state.subs.sub_a = { id: "sub_a", user_id: "u1", status: "active", created: t0 - 120 };
    state.subs.sub_b = { id: "sub_b", user_id: "u1", status: "active", created: t0 - 60 };
    // The overlap handler reads its list (B is the extra one), then checks A with Stripe. In that moment A's own
    // checkout event arrives, sees B running and settles A as the duplicate.
    await handleStripeEvent(subEvent("sub_b"), deps);
    await other;
    expect(state.reservations.cs_a).toMatchObject({ resolution: "duplicate", subscription_id: "sub_a" });
    // The database refused the mark: B was no longer a subscription beyond the plan's own. Nothing of B was touched.
    expect(state.reservations["sub:sub_b"]).toBeUndefined();
    expect(state.refundsAsked).toEqual(["cs_a"]);
    expect(state.subs.sub_b.status).toBe("active");
    expect(state.logs.map((l) => l.a)).toContain("overlapping_subscription_kept");
    // It is not reported as a member with two plans either: one plan is all there is now.
    expect(state.logs.map((l) => l.a)).not.toContain("overlapping_subscriptions_detected");
  });

  it("without the race the newer subscription is still retired and refunded, once", async () => {
    const { deps, state } = billing();
    state.subs.sub_a = { id: "sub_a", user_id: "u1", status: "active", created: t0 - 120 };
    state.subs.sub_b = { id: "sub_b", user_id: "u1", status: "active", created: t0 - 60 };
    const r = await handleStripeEvent(subEvent("sub_b"), deps);
    expect(r.note).toBe("overlapping subscription canceled and refunded");
    expect(state.refundsAsked).toEqual(["sub:sub_b"]);
    expect(state.reservations["sub:sub_b"].refund_reason).toBe(OVERLAP_REFUNDED);
    expect(state.subs.sub_a.status).toBe("active");
  });
});

describe("finding 2: a refund counts only when Stripe says it succeeded", () => {
  it("an over-capacity founding payment whose refund is pending is not announced until the refund succeeds, then once", async () => {
    const { deps, state } = billing({ overCapacity: ["cs_f"], refunds: [{ status: "pending", refundId: "re_f" }] });
    const r = await handleStripeEvent(checkoutEvent("cs_f", "sub_f", "price_f_m"), deps);
    expect(r.note).toBe("founding seat no longer available: refund not confirmed yet; the subscription is canceled once the payment is returned");
    expect(state.notices).toEqual([]);
    expect(state.reservations.cs_f).toMatchObject({ refund_status: "pending", refund_id: "re_f" });
    expect(state.logs.map((l) => l.a)).toEqual(["founding_seat_over_capacity", "duplicate_refund_pending"]);

    // Stripe confirms the refund. It carries the session it was made for.
    const confirmed = await handleStripeEvent(ev("evt_re_1", "refund.updated", { id: "re_f", status: "succeeded", amount: 1700, charge: "ch_f", metadata: { refund_for: "cs_f" } }, t0 + 60), deps);
    expect(confirmed.note).toBe("refund of a retired payment confirmed");
    expect(state.notices).toEqual([{ userId: "u1", kind: "founding_seat_unavailable" }]);
    expect(state.reservations.cs_f.refund_status).toBe("succeeded");
    // The same news again changes nothing and tells nobody twice.
    await handleStripeEvent(ev("evt_re_2", "refund.updated", { id: "re_f", status: "succeeded", amount: 1700, charge: "ch_f", metadata: { refund_for: "cs_f" } }, t0 + 90), deps);
    expect(state.notices).toHaveLength(1);
  });

  it("a refund that succeeds at once is announced by the checkout event, and its own events add nothing", async () => {
    const { deps, state } = billing({ overCapacity: ["cs_f"] });
    const r = await handleStripeEvent(checkoutEvent("cs_f", "sub_f", "price_f_m"), deps);
    expect(r.note).toBe("founding seat no longer available: subscription canceled and payment refunded");
    expect(state.notices).toEqual([{ userId: "u1", kind: "founding_seat_unavailable" }]);
    await handleStripeEvent(ev("evt_re_1", "refund.created", { id: "re_cs_f", status: "succeeded", amount: 1700, charge: "ch_f", metadata: { refund_for: "cs_f" } }, t0 + 5), deps);
    expect(state.notices).toHaveLength(1);
  });

  it("an overlapping subscription stays owed while its refund is pending, and is finished by the refund's event", async () => {
    const { deps, state } = billing({ refunds: [{ status: "pending", refundId: "re_b" }] });
    state.subs.sub_a = { id: "sub_a", user_id: "u1", status: "active", created: t0 - 120 };
    state.subs.sub_b = { id: "sub_b", user_id: "u1", status: "active", created: t0 - 60 };
    const first = await handleStripeEvent(subEvent("sub_b"), deps);
    expect(first.note).toBe("overlapping subscription retired; it is canceled once its refund is confirmed");
    // Still owed: it is not written down as refunded, so it stays in the list of refunds to finish.
    expect(state.reservations["sub:sub_b"]).toMatchObject({ refund_reason: OVERLAP_REFUND_PENDING, refund_status: "pending" });
    expect(state.logs.map((l) => l.a)).not.toContain("overlapping_subscription_refunded");

    await handleStripeEvent(ev("evt_re_b", "refund.updated", { id: "re_b", status: "succeeded", amount: 9700, charge: "ch_b", metadata: { refund_for: "sub:sub_b" } }, t0 + 60), deps);
    expect(state.reservations["sub:sub_b"]).toMatchObject({ refund_reason: OVERLAP_REFUNDED, refund_status: "succeeded" });
    expect(state.logs.map((l) => l.a)).toContain("overlapping_subscription_refunded");
  });

  it("a refund that fails after it was recorded as made is owed again, reported, and stops counting", async () => {
    const { deps, state } = billing();
    state.subs.sub_a = { id: "sub_a", user_id: "u1", status: "active", created: t0 - 120 };
    state.subs.sub_b = { id: "sub_b", user_id: "u1", status: "active", created: t0 - 60 };
    await handleStripeEvent(subEvent("sub_b"), deps);
    expect(state.reservations["sub:sub_b"].refund_reason).toBe(OVERLAP_REFUNDED);

    const failed = await handleStripeEvent(ev("evt_re_fail", "refund.failed", { id: "re_sub:sub_b", status: "failed", amount: 9700, charge: "ch_b", created: t0 + 30, metadata: { refund_for: "sub:sub_b" } }, t0 + 3600), deps);
    expect(failed.note).toBe("refund of a retired payment failed; it is owed again");
    expect(state.reservations["sub:sub_b"]).toMatchObject({ refund_reason: OVERLAP_REFUND_PENDING, refund_status: "failed" });
    expect(state.logs.filter((l) => l.a === "duplicate_refund_failed")).toHaveLength(1);
    // The payment's refunds are read again, so the failed one leaves the books (the amount passed is zero).
    expect(state.recordedRefunds.at(-1)).toMatchObject({ chargeId: "ch_b", amountRefunded: 0 });
    // The same failure delivered again is not reported a second time.
    await handleStripeEvent(ev("evt_re_fail_2", "refund.updated", { id: "re_sub:sub_b", status: "failed", amount: 9700, charge: "ch_b", metadata: { refund_for: "sub:sub_b" } }, t0 + 3700), deps);
    expect(state.logs.filter((l) => l.a === "duplicate_refund_failed")).toHaveLength(1);
  });

  it("a refund that has nothing to do with a retired payment is only recorded", async () => {
    const { deps, state } = billing();
    const r = await handleStripeEvent(ev("evt_re_other", "refund.updated", { id: "re_other", status: "succeeded", amount: 500, charge: "ch_x" }), deps);
    expect(r.note).toBe("refund status recorded");
    expect(state.recordedRefunds).toHaveLength(1); expect(state.notices).toEqual([]); expect(state.logs).toEqual([]);
  });

  describe("asking Stripe for the refund", () => {
    const api = (existing: { id: string; status: string | null; amount: number }[], made: { id: string; status: string | null } | Error = { id: "re_new", status: "succeeded" }) => {
      const create = vi.fn(async () => { if (made instanceof Error) throw made; return { amount: 9700, ...made }; });
      const refundApi: RefundApi = { list: async () => existing, create };
      return { refundApi, create };
    };
    const payment = { sessionId: "cs_1", payments: [{ id: "pi_1", amountPaid: 9700 }] };

    it("reports the state Stripe gives for a new refund instead of assuming it is done", async () => {
      for (const [status, expected] of [["succeeded", "succeeded"], ["pending", "pending"], ["requires_action", "pending"], ["failed", "failed"], ["canceled", "failed"]] as const) {
        const { refundApi, create } = api([], { id: "re_1", status });
        expect(await settleDuplicateRefund(refundApi, payment)).toEqual({ status: expected, refundId: "re_1" });
        // The refund names the reservation it is for, and the first request keeps the key it always had.
        expect(create).toHaveBeenCalledExactlyOnceWith("pi_1", "duplicate-checkout-refund:cs_1", { refund_for: "cs_1" });
      }
    });
    it("asks for no second refund while one is on its way, or when the payment is already returned", async () => {
      const waiting = api([{ id: "re_wait", status: "pending", amount: 9700 }]);
      expect(await settleDuplicateRefund(waiting.refundApi, payment)).toEqual({ status: "pending", refundId: "re_wait" });
      expect(waiting.create).not.toHaveBeenCalled();
      const done = api([{ id: "re_done", status: "succeeded", amount: 9700 }]);
      expect(await settleDuplicateRefund(done.refundApi, payment)).toEqual({ status: "succeeded", refundId: "re_done" });
      expect(done.create).not.toHaveBeenCalled();
    });
    it("after a failed refund it asks again under a new key, and stops after the limit", async () => {
      const once = api([{ id: "re_bad", status: "failed", amount: 9700 }], { id: "re_second", status: "pending" });
      expect(await settleDuplicateRefund(once.refundApi, payment)).toEqual({ status: "pending", refundId: "re_second" });
      expect(once.create).toHaveBeenCalledExactlyOnceWith("pi_1", "duplicate-checkout-refund:cs_1:retry-1", { refund_for: "cs_1" });
      const spent = api(Array.from({ length: MAX_REFUND_ATTEMPTS }, (_, i) => ({ id: `re_bad_${i}`, status: "failed", amount: 9700 })));
      expect(await settleDuplicateRefund(spent.refundApi, payment)).toEqual({ status: "failed", refundId: "re_bad_0" });
      expect(spent.create).not.toHaveBeenCalled();
    });
    it("a payment Stripe says is already refunded counts as returned; any other error is raised", async () => {
      const gone = api([], Object.assign(new Error("already refunded"), { code: "charge_already_refunded" }));
      expect(await settleDuplicateRefund(gone.refundApi, payment)).toEqual({ status: "succeeded", refundId: null });
      const down = api([], new Error("stripe is down"));
      await expect(settleDuplicateRefund(down.refundApi, payment)).rejects.toThrow("stripe is down");
    });
    it("the real adapter returns the state, and records it on the reservation", async () => {
      mocks.stripe.subscriptions.retrieve.mockResolvedValue({ status: "canceled" });
      mocks.stripe.invoicePayments.list.mockImplementation(() => listOf([]));   // the payment intent belongs to no invoice
      mocks.stripe.refunds.list.mockReturnValue(listOf([]));
      mocks.stripe.refunds.create.mockResolvedValue({ id: "re_1", status: "pending" });
      expect(await realDeps().refundDuplicateCheckout({ sessionId: "cs_1", subscriptionId: "sub_1", invoiceId: null, paymentIntentId: "pi_1", amountTotal: 9700 })).toEqual({ status: "pending", refundId: "re_1" });
      // Nothing was charged: there is no refund to wait for.
      expect(await realDeps().refundDuplicateCheckout({ sessionId: "cs_2", subscriptionId: null, invoiceId: null, paymentIntentId: null, amountTotal: 0 })).toEqual({ status: "none", refundId: null });

      mocks.rpc.mockResolvedValue({ data: { session: "cs_1", user_id: "u1", subscription_id: "sub_1", refund_reason: "founding_over_capacity", refund_status: "succeeded", announce: true, reopened: false }, error: null });
      expect(await realDeps().recordDuplicateRefund!({ sessionId: "cs_1", refundId: "re_1", status: "succeeded" }))
        .toEqual({ sessionId: "cs_1", userId: "u1", subscriptionId: "sub_1", reason: "founding_over_capacity", announce: true, reopened: false, refundStatus: "succeeded" });
      // Migration 35: the refund's age and the event that announces go with it (the Loop 3 tests cover both).
      // Since migration 36 the news is a list, one entry per payment (Loop 3b, Medium 4).
      expect(rpcCalls("note_duplicate_refund")).toEqual([{ p_session: "cs_1", p_news: [{ refund: "re_1", status: "succeeded", created: null, payment: null }], p_claim: null }]);
      mocks.rpc.mockResolvedValue({ data: null, error: null });
      expect(await realDeps().recordDuplicateRefund!({ sessionId: null, refundId: "re_unknown", status: "failed" })).toBeNull();
    });
    it("a failed refund of a retired payment is put in front of a person", async () => {
      mocks.from.mockReturnValue({ insert: async () => ({ data: null, error: null }) });
      await realDeps().log("duplicate_refund_failed", { userId: "u1", sessionId: "cs_1" });
      expect(mocks.reportError).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({ message: "The refund of a canceled duplicate payment failed" }), "billing", { action: "duplicate_refund_failed", userId: "u1" });
    });
  });
});

describe("finding 8: a failed checkout gives back its claim and its hold in one step", () => {
  function checkout(opts: { stripeFails?: boolean; claimStillOurs?: boolean } = {}) {
    const state = { holds: new Map<string, string | null>(), abandoned: [] as { token: string; releaseHold: boolean }[] };
    const deps: CheckoutDeps = {
      hasPaidPlan: async () => false, hasFoundingGrace: async () => false, openReservation: async () => null,
      sessionStatus: async () => "expired", expireSession: async () => {},
      claimCheckout: async () => "pending:1",
      // One database step. The hold goes back only with a claim that was still this request's, and only while it
      // belongs to no Stripe session.
      abandonCheckout: async (userId, token, releaseHold) => {
        state.abandoned.push({ token, releaseHold });
        if (opts.claimStillOurs === false) return false;
        if (releaseHold && state.holds.get(userId) === null) state.holds.delete(userId);
        return true;
      },
      claimSeat: async (userId) => { state.holds.set(userId, null); return "founding"; },
      priceIdFor: () => "price_f_m",
      createSession: async () => { if (opts.stripeFails) throw new Error("stripe down"); return { id: "cs_1", url: "https://checkout.example/cs_1", expiresAt: t0 + 2100 }; },
      recordReservation: async () => true,
    };
    return { deps, state };
  }
  const go = (deps: CheckoutDeps) => createPlanCheckoutWith(deps, "member", "member@example.com", "monthly", "https://example.com");

  it("asks for the hold back in the same call that gives the claim back", async () => {
    const { deps, state } = checkout({ stripeFails: true });
    await expect(go(deps)).rejects.toThrow("stripe down");
    expect(state.abandoned).toEqual([{ token: "pending:1", releaseHold: true }]);
    expect(state.holds.size).toBe(0);
  });
  it("a claim that another request has taken over keeps its hold: the newer checkout owns it now", async () => {
    const { deps, state } = checkout({ stripeFails: true, claimStillOurs: false });
    await expect(go(deps)).rejects.toThrow("stripe down");
    expect(state.abandoned).toEqual([{ token: "pending:1", releaseHold: true }]);
    expect(state.holds.has("member")).toBe(true);
  });
  it("there is no separate release by member any more, and the data layer makes one database call", async () => {
    expect(checkout().deps).not.toHaveProperty("releaseHold");
    expect(realCheckoutDeps()).not.toHaveProperty("releaseHold");
    mocks.rpc.mockResolvedValue({ data: true, error: null });
    expect(await realCheckoutDeps().abandonCheckout("member", "pending:1", true)).toBe(true);
    expect(mocks.rpc).toHaveBeenCalledExactlyOnceWith("give_back_plan_checkout", { p_user: "member", p_token: "pending:1", p_release_hold: true });
    expect(rpcCalls("release_founding_hold")).toEqual([]);
  });
});

describe("finding 13: each refund is booked on the day Stripe made it", () => {
  const december = Date.UTC(2026, 11, 20) / 1000, january = Date.UTC(2027, 0, 5) / 1000;
  const refunds = [
    { id: "re_jan", status: "succeeded", amount: 300, created: january },
    { id: "re_dec", status: "succeeded", amount: 400, created: december },
    { id: "re_wait", status: "pending", amount: 900, created: january },
    { id: "re_bad", status: "failed", amount: 250, created: december },
  ];

  it("keeps the id, the amount and the date of every succeeded refund, and nothing else", () => {
    expect(datedRefunds(refunds)).toEqual([
      { id: "re_jan", amount: 300, refunded_at: "2027-01-05T00:00:00.000Z" },
      { id: "re_dec", amount: 400, refunded_at: "2026-12-20T00:00:00.000Z" },
    ]);
  });
  it("a delayed December event sends both refunds with their own dates, not one total dated by the event", async () => {
    mocks.stripe.refunds.list.mockReturnValue(listOf(refunds));
    mocks.stripe.invoicePayments.list.mockReturnValue(listOf([]));
    // The December refund's event arrives late, after January's refund has also succeeded.
    await realDeps().recordRefund({ chargeId: "ch_1", invoiceId: "in_1", paymentIntentId: "pi_1", amountRefunded: 400, refundedAt: new Date(december * 1000) });
    expect(mocks.stripe.refunds.list).toHaveBeenCalledWith({ charge: "ch_1", limit: 100 });
    expect(rpcCalls("record_payment_refunds")).toEqual([{ p_invoice: "in_1", p_payment_intent: "pi_1", p_refunds: [
      { id: "re_jan", amount: 300, refunded_at: "2027-01-05T00:00:00.000Z" },
      { id: "re_dec", amount: 400, refunded_at: "2026-12-20T00:00:00.000Z" },
    ], p_listed_at: expect.any(String) }]);   // when the list was read (migration 35)
    // The total-and-one-date call is not used when the charge's own refunds can be read.
    expect(rpcCalls("record_payment_refund")).toEqual([]);
  });
  it("without a charge to read, the event's own amount and time are recorded as before", async () => {
    mocks.stripe.invoicePayments.list.mockReturnValue(listOf([]));
    await realDeps().recordRefund({ invoiceId: "in_1", paymentIntentId: "pi_1", amountRefunded: 400, refundedAt: new Date(december * 1000) });
    expect(rpcCalls("record_payment_refund")).toEqual([{ p_invoice: "in_1", p_payment_intent: "pi_1", p_amount: 400, p_refunded_at: "2026-12-20T00:00:00.000Z" }]);
    expect(rpcCalls("record_payment_refunds")).toEqual([]);
  });
  it("the webhook passes the refund's own creation time when it has to fall back on the event", async () => {
    const { deps, state } = billing();
    await handleStripeEvent(ev("evt_re_late", "refund.updated", { id: "re_dec", status: "succeeded", amount: 400, charge: "ch_1", created: december }, january + 3600), deps);
    expect(state.recordedRefunds).toEqual([{ chargeId: "ch_1", invoiceId: "in_1", paymentIntentId: "pi_1", amountRefunded: 400, refundedAt: new Date(december * 1000) }]);
  });
});
