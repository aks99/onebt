import { beforeEach, describe, expect, it, vi } from "vitest";
import { CheckoutError, STALE_CHECKOUTS_PER_REQUEST, createPlanCheckoutWith, realCheckoutDeps, reconcileStaleCheckouts, type CheckoutDeps } from "@/lib/billing/checkout";
import { realDeps } from "@/lib/billing/deps";
import { OVERLAP_REFUND_PENDING, OVERLAP_REFUNDED } from "@/lib/billing/webhook";
import { LIMITS } from "@/lib/security/rateLimit";
import { POST as billingCheckout } from "@/app/api/billing/checkout/route";
import { POST as reviewCheckout } from "@/app/api/reviews/checkout/route";

// ASTRA audit 1, Batch 2 (billing): ASTRA-3 duplicate subscriptions, ASTRA-4 founding seats, ASTRA-31 the shared
// checkout limit. Stripe and the database are replaced; the routes, checkout.ts and deps.ts are the real ones.

const mocks = vi.hoisted(() => ({
  from: vi.fn(), rpc: vi.fn(), reportError: vi.fn(), user: { current: { id: "member", email: "member@example.com" } as { id: string; email?: string } | null },
  stripe: {
    checkout: { sessions: { create: vi.fn(), retrieve: vi.fn(), expire: vi.fn() } },
    subscriptions: { retrieve: vi.fn(), update: vi.fn(), cancel: vi.fn() },
    invoicePayments: { list: vi.fn() },
    refunds: { create: vi.fn(), list: vi.fn() },
  },
}));
vi.mock("stripe", () => ({ default: class { constructor() { return mocks.stripe; } } }));
vi.mock("@/lib/supabase/admin", () => ({ supabaseAdmin: () => ({ from: mocks.from, rpc: mocks.rpc }) }));
vi.mock("@/lib/supabase/server", () => ({ currentUser: async () => mocks.user.current }));
vi.mock("@/lib/errors/report", () => ({ reportError: mocks.reportError }));
vi.mock("@/lib/analytics/server", () => ({ track: vi.fn(), trackLater: vi.fn() }));

type DbError = { message: string; code?: string } | null;
function query(data: unknown = null, error: DbError = null) {
  const result = { data, error };
  const q: Record<string, any> = { then: (resolve: (value: typeof result) => unknown) => Promise.resolve(result).then(resolve) };
  for (const m of ["select", "eq", "neq", "in", "is", "not", "or", "lt", "gte", "order", "limit", "update", "insert"]) q[m] = vi.fn(() => q);
  q.maybeSingle = vi.fn(async () => result); q.single = vi.fn(async () => result);
  return q;
}
const rpcCalls = (name: string) => mocks.rpc.mock.calls.filter(([n]) => n === name);

beforeEach(() => {
  vi.resetAllMocks();
  mocks.user.current = { id: "member", email: "member@example.com" };
  mocks.from.mockImplementation(() => query([]));
  mocks.rpc.mockResolvedValue({ data: null, error: null });
  Object.assign(process.env, {
    STRIPE_SECRET_KEY: "sk_test", STRIPE_PRICE_FOUNDING_MONTHLY: "price_f_m", STRIPE_PRICE_REGULAR_MONTHLY: "price_r_m",
    STRIPE_PRICE_ADDON_APPLICATION_REVIEW: "price_app", STRIPE_PRICE_ADDON_SCRIPT_REVIEW: "price_script",
  });
});

// A small in-memory checkout: seats, holds and Stripe session states.
type Status = "open" | "complete" | "expired";
function checkoutFake(opts: Partial<{ seats: number; sold: number; held: string[]; stale: { userId: string; sessionId: string }[]; stripe: Record<string, Status | "unknown">; claim: () => Promise<string | null>; record: boolean; paidAfter: boolean; foundingGrace: boolean; expireRefused: string[]; staleFails: boolean }> = {}) {
  const state = {
    holds: new Set<string>(opts.held ?? []), sold: opts.sold ?? 0, total: opts.seats ?? 30, order: [] as string[],
    stripe: { ...(opts.stripe ?? {}) } as Record<string, Status | "unknown">, expiredAtStripe: [] as string[], released: [] as string[], sessions: 0, problems: [] as string[], paidChecks: 0,
  };
  const deps: CheckoutDeps = {
    hasPaidPlan: async () => { state.paidChecks++; return state.paidChecks > 1 && !!opts.paidAfter; },
    hasFoundingGrace: async () => !!opts.foundingGrace,
    openReservation: async () => null,
    sessionStatus: async (id) => { state.order.push(`status:${id}`); const v = state.stripe[id] ?? "unknown"; if (v === "unknown") throw new Error("stripe lookup failed"); return v; },
    expireSession: async (id) => { if (opts.expireRefused?.includes(id)) throw new Error("stripe refused to expire"); state.stripe[id] = "expired"; state.expiredAtStripe.push(id); },
    claimCheckout: async () => { state.order.push("claim"); return opts.claim ? opts.claim() : "pending:1"; },
    // One step, as in the database: the hold goes back with the claim when the request asks for it.
    abandonCheckout: async (userId, _token, releaseHold) => { if (releaseHold) state.holds.delete(userId); return true; },
    claimSeat: async (userId) => {
      state.order.push("seat");
      if (state.holds.has(userId)) return "founding";
      if (state.sold + state.holds.size < state.total) { state.holds.add(userId); return "founding"; }
      if (state.sold >= state.total) return "regular";
      throw new Error("FOUNDING_SEATS_HELD: every remaining founding seat is in a checkout right now");
    },
    priceIdFor: (tier, period) => `price_${tier}_${period}`,
    createSession: async () => { state.sessions++; const id = `cs_${state.sessions}`; state.stripe[id] = "open"; return { id, url: `https://checkout.example/${id}`, expiresAt: Math.floor(Date.now() / 1000) + 2100 }; },
    recordReservation: async () => opts.record ?? true,
    staleReservations: async () => { state.order.push("stale"); if (opts.staleFails) throw new Error("database down"); return opts.stale ?? []; },
    expireReservation: async (userId, sessionId) => { state.holds.delete(userId); state.released.push(sessionId); },
    reportProblem: (_e, where) => { state.problems.push(where); },
  };
  return { deps, state };
}
const go = (deps: CheckoutDeps, userId = "u1") => createPlanCheckoutWith(deps, userId, "a@example.com", "monthly", "https://onebigtalk.com");

describe("ASTRA-3: a payment being confirmed blocks a second purchase", () => {
  it("stops with ALREADY_MEMBER and opens no Stripe session when the claim is refused", async () => {
    const { deps, state } = checkoutFake({ claim: async () => { throw new CheckoutError("ALREADY_MEMBER", "Your payment is being confirmed. Your plan will show under My account in a moment."); } });
    const err = await go(deps).catch((e) => e);
    expect(err).toBeInstanceOf(CheckoutError); expect(err.code).toBe("ALREADY_MEMBER"); expect(err.message).toContain("being confirmed");
    expect(state.sessions).toBe(0); expect(state.order).not.toContain("seat"); expect(state.holds.size).toBe(0);
  });

  it("the database refusal inside the claim lock becomes ALREADY_MEMBER, and Stripe is never called", async () => {
    mocks.rpc.mockImplementation(async (name: string) => name === "claim_plan_checkout"
      ? { data: null, error: { message: "ALREADY_MEMBER: this member has a plan, or a payment that is being confirmed", code: "23514" } }
      : { data: name === "has_paid_plan" ? false : null, error: null });
    const err = await createPlanCheckoutWith(realCheckoutDeps(), "member", "member@example.com", "monthly", "https://example.com").catch((e) => e);
    expect(err).toBeInstanceOf(CheckoutError);
    expect(err).toMatchObject({ code: "ALREADY_MEMBER", message: "Your payment is being confirmed. Your plan will show under My account in a moment." });
    expect(mocks.stripe.checkout.sessions.create).not.toHaveBeenCalled();
    expect(rpcCalls("claim_founding_seat")).toHaveLength(0);
  });

  it("any other claim failure is still an error, not a refusal", async () => {
    mocks.rpc.mockImplementation(async (name: string) => name === "claim_plan_checkout" ? { data: null, error: { message: "connection reset" } } : { data: false, error: null });
    const err = await createPlanCheckoutWith(realCheckoutDeps(), "member", "member@example.com", "monthly", "https://example.com").catch((e) => e);
    expect(err).not.toBeInstanceOf(CheckoutError); expect(err.message).toContain("Could not claim checkout");
  });

  it("says ALREADY_MEMBER, not 'in progress', when the plan arrived while Stripe was being called", async () => {
    const { deps, state } = checkoutFake({ record: false, paidAfter: true });
    const err = await go(deps).catch((e) => e);
    expect(err).toMatchObject({ code: "ALREADY_MEMBER" });
    expect(state.expiredAtStripe).toEqual(["cs_1"]);   // the session that was not recorded is closed
    expect(state.holds.size).toBe(0);                  // and its seat goes back
  });

  it("still says 'in progress' when the record was lost to another request and there is no plan", async () => {
    const { deps, state } = checkoutFake({ record: false });
    await expect(go(deps)).rejects.toMatchObject({ code: "CHECKOUT_IN_PROGRESS" });
    expect(state.expiredAtStripe).toEqual(["cs_1"]);
  });
});

describe("ASTRA-4: a held founding seat is given back only when Stripe confirms the checkout is closed", () => {
  const stale = (...ids: string[]) => ids.map((sessionId, i) => ({ userId: `holder${i}`, sessionId }));

  it("releases an expired session and leaves a completed one held", async () => {
    const { deps, state } = checkoutFake({ stale: stale("cs_expired", "cs_paid"), stripe: { cs_expired: "expired", cs_paid: "complete" }, held: ["holder0", "holder1"] });
    expect(await reconcileStaleCheckouts(deps)).toEqual(["cs_expired"]);
    expect(state.released).toEqual(["cs_expired"]);
    expect([...state.holds]).toEqual(["holder1"]);   // the paid checkout keeps its seat until the webhook settles it
    expect(state.expiredAtStripe).toEqual([]);
  });

  it("closes a session Stripe still shows open before releasing it", async () => {
    const { deps, state } = checkoutFake({ stale: stale("cs_open"), stripe: { cs_open: "open" }, held: ["holder0"] });
    expect(await reconcileStaleCheckouts(deps)).toEqual(["cs_open"]);
    expect(state.expiredAtStripe).toEqual(["cs_open"]); expect(state.released).toEqual(["cs_open"]); expect(state.holds.size).toBe(0);
  });

  it("never releases when Stripe cannot say, or refuses to close the session", async () => {
    const { deps, state } = checkoutFake({ stale: stale("cs_unknown", "cs_stuck"), stripe: { cs_stuck: "open" }, expireRefused: ["cs_stuck"], held: ["holder0", "holder1"] });
    expect(await reconcileStaleCheckouts(deps)).toEqual([]);
    expect(state.released).toEqual([]); expect(state.holds.size).toBe(2);
    expect(state.problems).toEqual(["stale_checkout_release", "stale_checkout_release"]);   // seen, not swallowed
  });

  it("checks at most five sessions a request and never the member's own", async () => {
    const ids = Array.from({ length: 8 }, (_, i) => `cs_${i}`);
    const { deps, state } = checkoutFake({ stale: [{ userId: "u1", sessionId: "cs_mine" }, ...stale(...ids)], stripe: Object.fromEntries([["cs_mine", "expired"], ...ids.map((id) => [id, "expired"])]) as Record<string, Status> });
    const released = await reconcileStaleCheckouts(deps, "u1");
    expect(STALE_CHECKOUTS_PER_REQUEST).toBe(5);
    expect(released).toEqual(ids.slice(0, 5)); expect(state.order).not.toContain("status:cs_mine");
  });

  it("is best effort: a failed read is reported and the checkout carries on", async () => {
    const { deps, state } = checkoutFake({ staleFails: true });
    const r = await go(deps);
    expect(r.tier).toBe("founding"); expect(state.problems).toEqual(["stale_checkouts_read"]);
  });

  it("runs before the claim and the seat, and frees the last seat for the next member", async () => {
    const { deps, state } = checkoutFake({ seats: 1, held: ["holder0"], stale: stale("cs_gone"), stripe: { cs_gone: "expired" } });
    const r = await go(deps);
    expect(r.tier).toBe("founding");
    expect(state.order.slice(0, 4)).toEqual(["stale", "status:cs_gone", "claim", "seat"]);
    expect([...state.holds]).toEqual(["u1"]);
  });

  it("with the last seat in a paid checkout, the next member is told to wait and is not charged", async () => {
    const { deps, state } = checkoutFake({ seats: 1, held: ["holder0"], stale: stale("cs_paid"), stripe: { cs_paid: "complete" } });
    await expect(go(deps)).rejects.toMatchObject({ code: "FOUNDING_SEATS_HELD" });
    expect(state.sessions).toBe(0); expect([...state.holds]).toEqual(["holder0"]);
  });

  it("looks nothing up for a returning founder, who needs no seat", async () => {
    const { deps, state } = checkoutFake({ foundingGrace: true, stale: stale("cs_gone"), stripe: { cs_gone: "expired" } });
    await go(deps);
    expect(state.order).not.toContain("stale"); expect(state.released).toEqual([]);
  });

  it("the data layer reads only recorded, unresolved, overdue checkouts and closes exactly the one it was given", async () => {
    const overdue = query([{ checkout_session_id: "cs_old", user_id: "holder" }]);
    const closing = query(null);
    mocks.from.mockReturnValueOnce(overdue).mockReturnValueOnce(closing);
    const d = realCheckoutDeps();
    expect(await d.staleReservations!()).toEqual([{ userId: "holder", sessionId: "cs_old" }]);
    expect(overdue.is).toHaveBeenCalledWith("resolution", null);
    expect(overdue.not).toHaveBeenCalledWith("checkout_session_id", "like", "pending:%");
    const [column, cutoff] = overdue.lt.mock.calls[0];
    expect(column).toBe("expires_at");
    expect(Date.now() - Date.parse(cutoff)).toBeGreaterThanOrEqual(2 * 60_000);   // not until two minutes after Stripe's expiry
    expect(Date.now() - Date.parse(cutoff)).toBeLessThan(3 * 60_000);
    await d.expireReservation!("holder", "cs_old");
    // The hold is released by session id, so a newer checkout of the same member keeps its hold.
    expect(mocks.rpc).toHaveBeenCalledWith("release_founding_hold", { p_user: "holder", p_session: "cs_old" });
    expect(closing.update).toHaveBeenCalledWith(expect.objectContaining({ resolution: "expired" }));
    expect(closing.eq).toHaveBeenCalledWith("checkout_session_id", "cs_old"); expect(closing.is).toHaveBeenCalledWith("resolution", null);
  });
});

describe("ASTRA-3 and ASTRA-4: the billing data layer over the new database functions", () => {
  it("accepts the over_capacity verdict and refuses one it does not know", async () => {
    const settle = { userId: "u1", sessionId: "cs_1", sessionCreated: new Date("2026-12-01T00:00:00Z"), tier: "founding" as const, subscriptionId: "sub_1" };
    mocks.rpc.mockResolvedValueOnce({ data: "over_capacity", error: null });
    expect(await realDeps().settlePlanCheckout(settle)).toBe("over_capacity");
    expect(mocks.rpc).toHaveBeenCalledWith("settle_plan_checkout", { p_user: "u1", p_session: "cs_1", p_created: "2026-12-01T00:00:00.000Z", p_tier: "founding", p_subscription: "sub_1" });
    mocks.rpc.mockResolvedValueOnce({ data: "maybe", error: null });
    await expect(realDeps().settlePlanCheckout(settle)).rejects.toThrow("unexpected checkout verdict");
  });

  it("lists running extras with what Stripe says about them, plus any refund still owed", async () => {
    mocks.rpc.mockImplementation(async (name: string) => ({ data: name === "overlapping_plan_subscriptions" ? ["sub_new", "sub_ended"] : null, error: null }));
    mocks.from.mockImplementation(() => query([{ subscription_id: "sub_owed" }]));
    mocks.stripe.subscriptions.retrieve.mockImplementation(async (id: string) => ({
      sub_new: { status: "active", created: 1_767_225_600, metadata: { user_id: "u1" }, latest_invoice: { id: "in_new", amount_paid: 9700 } },
      sub_ended: { status: "canceled", created: 1_767_000_000, metadata: { user_id: "u1" }, latest_invoice: "in_ended" },
      sub_owed: { status: "canceled", created: 1_767_100_000, metadata: {}, latest_invoice: "in_owed" },
    }[id]));
    const found = await realDeps().overlappingSubscriptions!("u1");
    expect(mocks.rpc).toHaveBeenCalledWith("overlapping_plan_subscriptions", { p_user: "u1" });
    expect(mocks.stripe.subscriptions.retrieve).toHaveBeenCalledWith("sub_new", { expand: ["latest_invoice"] });
    expect(found).toEqual([
      // Retired on an earlier delivery: listed even though Stripe has canceled it, so its refund is finished.
      { id: "sub_owed", created: new Date(1_767_100_000_000), metadataUserId: null, latestInvoiceId: "in_owed", amountPaidCents: 0, refundPending: true, ended: true },
      { id: "sub_new", created: new Date(1_767_225_600_000), metadataUserId: "u1", latestInvoiceId: "in_new", amountPaidCents: 9700, refundPending: false, ended: false },
      // sub_ended is left out: the stored copy was behind Stripe, and nothing is being charged.
    ]);
  });

  it("marks a subscription as a duplicate with its reason", async () => {
    mocks.rpc.mockResolvedValue({ data: true, error: null });
    expect(await realDeps().markSubscriptionDuplicate!("u1", "sub_b", OVERLAP_REFUND_PENDING)).toBe(true);
    expect(mocks.rpc).toHaveBeenCalledWith("mark_subscription_duplicate", { p_user: "u1", p_subscription: "sub_b", p_reason: "overlapping_plan" });
    expect(OVERLAP_REFUNDED).not.toBe(OVERLAP_REFUND_PENDING);
    mocks.rpc.mockResolvedValue({ data: false, error: null });
    expect(await realDeps().markSubscriptionDuplicate!("u1", "sub_other", OVERLAP_REFUND_PENDING)).toBe(false);
  });

  it("refunds an overlapping subscription from its latest invoice, with no checkout session to go by", async () => {
    mocks.stripe.subscriptions.retrieve.mockResolvedValue({ status: "active" });
    // Every paid payment of the invoice is read, with what it took (Loop 3, High 3).
    mocks.stripe.invoicePayments.list.mockReturnValue((async function* () { yield { invoice: "in_b", status: "paid", amount_paid: 9700, payment: { type: "payment_intent", payment_intent: "pi_b" } }; })());
    mocks.stripe.refunds.list.mockReturnValue((async function* () {})());
    mocks.stripe.refunds.create.mockResolvedValue({ id: "re_b", status: "succeeded", amount: 9700 });
    const refund = await realDeps().refundDuplicateCheckout({ sessionId: "sub:sub_b", subscriptionId: "sub_b", invoiceId: "in_b", paymentIntentId: null, amountTotal: 9700 });
    expect(mocks.stripe.subscriptions.update).toHaveBeenCalledWith("sub_b", { metadata: { duplicate_checkout: "1" } });
    expect(mocks.stripe.subscriptions.cancel).toHaveBeenCalledWith("sub_b", { invoice_now: false, prorate: false });
    expect(mocks.stripe.refunds.list).toHaveBeenCalledWith({ payment_intent: "pi_b", limit: 100 });
    // The refund names the reservation it is for, so its later events find it again.
    expect(mocks.stripe.refunds.create).toHaveBeenCalledWith({ payment_intent: "pi_b", reason: "duplicate", metadata: { refund_for: "sub:sub_b" } }, { idempotencyKey: "duplicate-checkout-refund:sub:sub_b" });
    expect(refund).toEqual({ status: "succeeded", refundId: "re_b" });
  });

  describe("ending the plan an over-capacity payment's own subscription granted", () => {
    const tables = (over: unknown[], plan: string | null, held: { id: string }[]) => {
      let reservationReads = 0;
      mocks.from.mockImplementation((table: string) => {
        if (table === "founding_seat_reservations") return query(reservationReads++ === 0 ? over : []);
        if (table === "memberships") return query(plan ? { plan } : null);
        return query(held);
      });
    };
    const now = new Date("2026-12-23T10:00:00Z");
    it("ends it, without the founding price, when nothing else holds the plan", async () => {
      tables([{ checkout_session_id: "cs_late" }], "founding", [{ id: "sub_late" }]);
      expect(await realDeps().endRefundedPlan!("u1", "sub_late", now)).toBe(true);
      expect(mocks.rpc).toHaveBeenCalledExactlyOnceWith("end_plan_as_of", { p_user: "u1", p_founding: false, p_ended_at: now.toISOString() });
    });
    it("leaves the plan when another running subscription holds it", async () => {
      tables([{ checkout_session_id: "cs_late" }], "regular", [{ id: "sub_late" }, { id: "sub_other" }]);
      expect(await realDeps().endRefundedPlan!("u1", "sub_late", now)).toBe(false);
      expect(mocks.rpc).not.toHaveBeenCalled();
    });
    it("has nothing to end for a member who never got a plan", async () => {
      tables([{ checkout_session_id: "cs_late" }], "spark", []);
      expect(await realDeps().endRefundedPlan!("u1", "sub_late", now)).toBe(false);
      expect(mocks.rpc).not.toHaveBeenCalled();
    });
    it("does not apply to an ordinary duplicate, which always has a kept plan", async () => {
      tables([], "regular", []);
      expect(await realDeps().endRefundedPlan!("u1", "sub_dup", now)).toBeNull();
      expect(mocks.rpc).not.toHaveBeenCalled();
    });
  });

  it("writes an overlap it did not refund to the audit log and to error tracking", async () => {
    const audit = query(null);
    mocks.from.mockReturnValue(audit);
    await realDeps().log("overlapping_subscriptions_detected", { userId: "u1", subscriptionIds: ["sub_b"] });
    expect(audit.insert).toHaveBeenCalledWith({ action: "overlapping_subscriptions_detected", resource_type: "billing", details: { userId: "u1", subscriptionIds: ["sub_b"] } });
    expect(mocks.reportError).toHaveBeenCalledExactlyOnceWith(expect.any(Error), "billing", { action: "overlapping_subscriptions_detected", userId: "u1" });
    await realDeps().log("overlapping_subscription_refunded", { userId: "u1" });
    expect(mocks.reportError).toHaveBeenCalledTimes(1);   // a refund that went through is not an error
  });
});

describe("ASTRA-31: one checkout limit for every way of starting a checkout", () => {
  const post = (body: unknown) => new Request("https://onebigtalk.com/api", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(body) });
  // Reviews are sold to paying members only (Fable audit, L8), and a plan only to someone without one. Each request
  // below is made as the member who may make it, so what is counted here is the limit and nothing else.
  const paid = { current: true };
  const asPlanBuyer = (body: unknown) => { paid.current = false; return billingCheckout(post(body)); };
  const asMember = (route: typeof reviewCheckout, body: unknown) => { paid.current = true; return route(post(body)); };
  beforeEach(() => { paid.current = true; });
  // The database counter: one count per bucket and subject, true while it is within the limit.
  function limiter() {
    const counts = new Map<string, number>();
    mocks.rpc.mockImplementation(async (name: string, args: any) => {
      if (name === "rate_limit_hit") {
        const key = `${args.p_bucket}|${args.p_subject}`;
        counts.set(key, (counts.get(key) ?? 0) + 1);
        return { data: counts.get(key)! <= args.p_limit, error: null };
      }
      return { data: ({ has_paid_plan: paid.current, claim_plan_checkout: "pending:one", claim_founding_seat: "founding", record_plan_checkout: true, abandon_plan_checkout: true } as Record<string, unknown>)[name] ?? null, error: null };
    });
    mocks.from.mockImplementation((table: string) => table === "memberships" ? query(null) : query([]));
    mocks.stripe.checkout.sessions.create.mockImplementation(async () => ({ id: "cs_new", url: "https://checkout.stripe.test/cs_new", expires_at: Math.floor(Date.now() / 1000) + 2100 }));
    return counts;
  }

  it("the seventh review checkout in an hour through /api/reviews/checkout is refused with 429", async () => {
    limiter();
    expect(LIMITS.checkoutPerMember).toEqual({ limit: 6, windowSeconds: 3600 });
    for (let i = 0; i < 6; i++) {
      const ok = await reviewCheckout(post({ kind: i % 2 ? "script_review" : "application_review" }));
      expect(ok.status).toBe(200); expect(await ok.json()).toEqual({ url: "https://checkout.stripe.test/cs_new" });
    }
    const refused = await reviewCheckout(post({ kind: "application_review" }));
    expect(refused.status).toBe(429);
    expect(await refused.json()).toEqual({ error: "RATE_LIMITED", message: "That is a lot of checkouts in one hour. Try again later. Nothing was charged." });
    expect(mocks.stripe.checkout.sessions.create).toHaveBeenCalledTimes(6);   // no seventh Stripe session
  });

  it("plan and review checkouts through either route share one bucket, counted once per request", async () => {
    const counts = limiter();
    const requests = [
      () => asPlanBuyer({ period: "monthly" }), () => asMember(reviewCheckout, { kind: "script_review" }),
      () => asMember(billingCheckout, { kind: "application_review" }), () => asPlanBuyer({ period: "monthly" }),
      () => asMember(reviewCheckout, { kind: "application_review" }), () => asMember(billingCheckout, { kind: "script_review" }),
    ];
    for (const send of requests) expect((await send()).status).toBe(200);
    expect(rpcCalls("rate_limit_hit")).toHaveLength(6);   // once per request, on either route
    expect([...counts.entries()]).toEqual([["checkout|member", 6]]);
    for (const [, args] of rpcCalls("rate_limit_hit")) expect(args).toEqual({ p_bucket: "checkout", p_subject: "member", p_limit: 6, p_window_seconds: 3600 });
    // The seventh is refused whichever route and kind it uses.
    for (const send of [() => asPlanBuyer({ period: "monthly" }), () => asMember(billingCheckout, { kind: "script_review" }), () => asMember(reviewCheckout, { kind: "script_review" })]) {
      const refused = await send();
      expect(refused.status).toBe(429); expect((await refused.json()).error).toBe("RATE_LIMITED");
    }
    expect(mocks.stripe.checkout.sessions.create).toHaveBeenCalledTimes(6);
  });

  it("another member has their own count", async () => {
    const counts = limiter();
    for (let i = 0; i < 6; i++) await reviewCheckout(post({ kind: "script_review" }));
    mocks.user.current = { id: "other", email: "other@example.com" };
    expect((await reviewCheckout(post({ kind: "script_review" }))).status).toBe(200);
    expect(counts.get("checkout|other")).toBe(1);
  });

  it("refuses when the limiter cannot be reached, so an outage never opens spending", async () => {
    mocks.rpc.mockImplementation(async (name: string) => (name === "has_paid_plan" ? { data: true, error: null } : { data: null, error: { message: "limiter down" } }));
    for (const res of [await reviewCheckout(post({ kind: "script_review" })), await billingCheckout(post({ period: "monthly" }))]) expect(res.status).toBe(429);
    expect(mocks.stripe.checkout.sessions.create).not.toHaveBeenCalled();
  });

  it("requests that never reach a checkout do not use up the limit", async () => {
    limiter();
    expect((await reviewCheckout(post({ kind: "plan" }))).status).toBe(400);
    mocks.user.current = null;
    expect((await reviewCheckout(post({ kind: "script_review" }))).status).toBe(401);
    expect((await billingCheckout(post({ period: "monthly" }))).status).toBe(401);
    expect(rpcCalls("rate_limit_hit")).toHaveLength(0);
  });

  it("the review route reports an unexpected failure and tells the member nothing was charged", async () => {
    limiter();
    const failure = new Error("stripe unavailable");
    mocks.stripe.checkout.sessions.create.mockRejectedValue(failure);
    const res = await reviewCheckout(post({ kind: "script_review" }));
    expect(res.status).toBe(500); expect(await res.json()).toMatchObject({ error: "CHECKOUT_FAILED", message: expect.stringContaining("Nothing was charged") });
    expect(mocks.reportError).toHaveBeenCalledWith(failure, "checkout", { kind: "script_review" });
  });
});
