import { beforeEach, describe, expect, it, vi } from "vitest";

// Fable 5.2 audit, billing: M5 (a real pause) and M6 (a delayed payment that failed). The rules run on fakes; the
// route, deps.ts and the webhook are the real ones over a replaced Stripe and database.

const mocks = vi.hoisted(() => ({
  user: { current: { id: "u1", email: "u1@example.com" } as { id: string; email: string } | null },
  from: vi.fn(), rpc: vi.fn(), reportError: vi.fn(), subscriptions: { retrieve: vi.fn(), update: vi.fn() },
}));
vi.mock("stripe", () => ({ default: class { subscriptions = mocks.subscriptions; } }));
vi.mock("@/lib/supabase/admin", () => ({ supabaseAdmin: () => ({ from: mocks.from, rpc: mocks.rpc }) }));
vi.mock("@/lib/supabase/server", () => ({ currentUser: async () => mocks.user.current }));
vi.mock("@/lib/errors/report", () => ({ reportError: mocks.reportError }));
vi.mock("@/lib/analytics/server", () => ({ track: vi.fn(), trackLater: vi.fn() }));
vi.mock("@/lib/email/notify", () => ({ notifyMember: vi.fn() }));

import { POST } from "@/app/api/billing/pause/route";
import { realDeps } from "@/lib/billing/deps";
import { PauseError, pausePlanWith, resumePlanWith, type PauseDeps } from "@/lib/billing/pause";
import { addMonths, isPaused, nextPauseAt, pausedUntilText } from "@/lib/billing/pause-rules";
import { PAUSED_WITHOUT_END, handleStripeEvent, pausedUntilOf, type BillingDeps, type SubscriptionMirror } from "@/lib/billing/webhook";

const now = new Date("2026-12-24T12:00:00Z");
const mirror = (over: Partial<SubscriptionMirror> = {}): SubscriptionMirror => ({ id: "sub_1", user_id: "u1", stripe_customer_id: "cus_1", status: "active", plan: "regular", billing_period: "monthly", founding_price: false,
  price_id: "price_r_m", amount_cents: 9700, current_period_end: "2027-01-10T00:00:00.000Z", cancel_at: null, canceled_at: null, last_event_created: null, paused_until: null, ...over });

function fake(over: Partial<{ live: Partial<SubscriptionMirror>; none: boolean; claim: { status: string; next_at?: string }; stripeFails: "refused" | "answer lost" | "all down"; storeFails: boolean }> = {}) {
  const state = { stripe: mirror(over.live), calls: [] as string[], stored: [] as SubscriptionMirror[], problems: [] as string[], resumesAt: null as Date | null };
  const deps: PauseDeps = {
    storedSubscription: async () => (over.none ? null : { id: "sub_1", founding: false }),
    readSubscription: async () => { state.calls.push("read"); if (over.stripeFails === "all down" && state.calls.includes("set")) throw new Error("down"); return { ...state.stripe }; },
    claimPause: async (_u, _s, at) => { state.calls.push("claim"); state.resumesAt = at; return over.claim ?? { status: "ok" }; },
    releaseClaim: async () => { state.calls.push("release"); },
    setPause: async (sub, at) => {
      state.calls.push("set");
      if (over.stripeFails === "refused" || over.stripeFails === "all down") throw new Error("stripe");
      state.stripe = { ...sub, paused_until: at?.toISOString() ?? null };
      if (over.stripeFails === "answer lost") throw new Error("timeout");
      return state.stripe;
    },
    project: async (sub) => { if (over.storeFails) throw new Error("database down"); state.stored.push(sub); },
    reportProblem: (_e, step) => { state.problems.push(step); },
  };
  return { deps, state };
}
const code = async (p: Promise<unknown>) => { try { await p; return "ok"; } catch (e) { return e instanceof PauseError ? e.code : `unexpected ${e}`; } };

describe("M5: the rules the screens share", () => {
  it("months keep the day, or the last day of a shorter month", () => {
    expect(addMonths(now, 1).toISOString()).toBe("2027-01-24T12:00:00.000Z");
    expect(addMonths(new Date("2026-11-30T08:00:00Z"), 3).toISOString()).toBe("2027-02-28T08:00:00.000Z");
    expect(addMonths(new Date("2026-08-31T08:00:00Z"), 1).toISOString()).toBe("2026-09-30T08:00:00.000Z");
  });
  it("the next pause is 365 days after the last one began", () => {
    expect(nextPauseAt("2026-06-01T00:00:00Z", now)?.toISOString()).toBe("2027-06-01T00:00:00.000Z");
    expect(nextPauseAt("2025-12-24T12:00:00Z", now)).toBeNull();
    expect(nextPauseAt(null, now)).toBeNull();
  });
  it("says until when, and copes with a pause that has no end", () => {
    expect(pausedUntilText("2027-02-24T12:00:00Z")).toBe("until February 24, 2027");
    expect(pausedUntilText(PAUSED_WITHOUT_END)).toBe("until you resume it");
    expect(isPaused(PAUSED_WITHOUT_END, now)).toBe(true); expect(isPaused("2026-12-01T00:00:00Z", now)).toBe(false); expect(isPaused(null, now)).toBe(false);
  });
});

describe("M5: pausing", () => {
  it.each([1, 2, 3] as const)("%i months: asks the database first, then Stripe, then stores what Stripe says", async (months) => {
    const { deps, state } = fake();
    const until = addMonths(now, months).toISOString();
    expect(await pausePlanWith(deps, "u1", months, now)).toEqual({ pausedUntil: until });
    expect(state.calls).toEqual(["read", "claim", "set"]);
    expect(state.resumesAt?.toISOString()).toBe(until);
    expect(state.stored.at(-1)).toMatchObject({ id: "sub_1", paused_until: until });
  });
  it.each([
    ["no subscription", { none: true }, "NO_SUBSCRIPTION"], ["past due", { live: { status: "past_due" } }, "PAST_DUE"], ["ended", { live: { status: "canceled" } }, "NOT_ACTIVE"],
    ["set to end", { live: { cancel_at: "2027-01-10T00:00:00.000Z" } }, "ENDING"], ["paused already", { live: { paused_until: "2027-01-10T00:00:00.000Z" } }, "ALREADY_PAUSED"],
    ["used this year", { claim: { status: "PAUSE_LIMIT", next_at: "2027-06-01T00:00:00Z" } }, "PAUSE_LIMIT"], ["another request", { claim: { status: "PAUSE_IN_PROGRESS" } }, "PAUSE_IN_PROGRESS"],
    ["the database says no plan", { claim: { status: "NOT_ACTIVE" } }, "NOT_ACTIVE"],
  ] as const)("%s: refused, and Stripe is not asked to pause", async (_name, over, expected) => {
    const { deps, state } = fake(over as never);
    expect(await code(pausePlanWith(deps, "u1", 1, now))).toBe(expected);
    expect(state.calls).not.toContain("set");
  });
  it("the yearly limit says when the next pause can start", async () => {
    await expect(pausePlanWith(fake({ claim: { status: "PAUSE_LIMIT", next_at: "2027-06-01T00:00:00Z" } }).deps, "u1", 1, now)).rejects.toThrow("June 1, 2027");
  });
  it("four months is not a choice", async () => { expect(await code(pausePlanWith(fake().deps, "u1", 4 as never, now))).toBe("INVALID_LENGTH"); });
  it("when Stripe refuses, the claim goes back and nothing is stored as paused", async () => {
    const { deps, state } = fake({ stripeFails: "refused" });
    expect(await code(pausePlanWith(deps, "u1", 1, now))).toBe("PAUSE_FAILED");
    expect(state.calls).toEqual(["read", "claim", "set", "read", "release"]);
    expect(state.stored.every((s) => !s.paused_until)).toBe(true);
  });
  it("when only Stripe's answer is lost, the pause counts", async () => {
    const { deps, state } = fake({ stripeFails: "answer lost" });
    expect(await pausePlanWith(deps, "u1", 2, now)).toEqual({ pausedUntil: addMonths(now, 2).toISOString() });
    expect(state.calls).not.toContain("release"); expect(state.stored.at(-1)?.paused_until).toBeTruthy();
  });
  it("when Stripe cannot be reached at all, the member can ask again", async () => {
    const { deps, state } = fake({ stripeFails: "all down" });
    expect(await code(pausePlanWith(deps, "u1", 1, now))).toBe("PAUSE_FAILED"); expect(state.calls.at(-1)).toBe("release");
  });
  it("a pause Stripe took but the database could not store is still a pause: the webhook brings it", async () => {
    const { deps, state } = fake({ storeFails: true });
    expect((await pausePlanWith(deps, "u1", 1, now)).pausedUntil).toBeTruthy(); expect(state.problems).toContain("pause_mirror");
  });
});

describe("M5: resuming early", () => {
  it("takes the pause off at Stripe and stores it", async () => {
    const { deps, state } = fake({ live: { paused_until: "2027-02-01T00:00:00.000Z" } });
    expect(await resumePlanWith(deps, "u1")).toEqual({ pausedUntil: null });
    expect(state.stripe.paused_until).toBeNull(); expect(state.stored.at(-1)?.paused_until).toBeNull();
  });
  it("already running at Stripe: only the stored copy is put right", async () => {
    const { deps, state } = fake();
    await resumePlanWith(deps, "u1"); expect(state.calls).toEqual(["read"]); expect(state.stored).toHaveLength(1);
  });
  it("says so when Stripe fails", async () => { expect(await code(resumePlanWith(fake({ live: { paused_until: "2027-02-01T00:00:00.000Z" }, stripeFails: "refused" }).deps, "u1"))).toBe("RESUME_FAILED"); });
});

describe("M5: POST /api/billing/pause", () => {
  const post = (body: unknown) => POST(new Request("https://onebigtalk.com/api/billing/pause", { method: "POST", body: typeof body === "string" ? body : JSON.stringify(body) }));
  const stripeSub = (over: Record<string, unknown> = {}) => ({ id: "sub_1", status: "active", customer: "cus_1", cancel_at: null, canceled_at: null, pause_collection: null, items: { data: [{ price: { id: "price_r_m" }, current_period_end: 1799539200 }] }, ...over });
  beforeEach(() => {
    vi.resetAllMocks();
    process.env.STRIPE_SECRET_KEY = "sk"; process.env.STRIPE_PRICE_REGULAR_MONTHLY = "price_r_m";
    mocks.user.current = { id: "u1", email: "u1@example.com" };
    const q: any = { then: (ok: any) => Promise.resolve({ data: [{ id: "sub_1", status: "active", founding_price: false }], error: null }).then(ok) };
    for (const m of ["select", "eq", "order"]) q[m] = () => q;
    mocks.from.mockReturnValue(q);
    mocks.rpc.mockImplementation(async (name: string) => ({ data: name === "claim_subscription_pause" ? { status: "ok" } : { accepted: true }, error: null }));
    mocks.subscriptions.retrieve.mockResolvedValue(stripeSub());
    mocks.subscriptions.update.mockImplementation(async (_id: string, args: any) => stripeSub({ pause_collection: args.pause_collection || null }));
  });
  const projected = () => mocks.rpc.mock.calls.filter(([n]) => n === "project_subscription_snapshot").map(([, a]) => a.p_subscription);

  it("pauses at Stripe without collecting, with the day it ends, and mirrors it", async () => {
    const res = await post({ action: "pause", months: 2 });
    expect(res.status).toBe(200);
    const { pausedUntil } = await res.json();
    const [id, args] = mocks.subscriptions.update.mock.calls[0];
    expect(id).toBe("sub_1"); expect(args).toEqual({ pause_collection: { behavior: "void", resumes_at: expect.any(Number) } });
    expect(new Date(args.pause_collection.resumes_at * 1000).toISOString()).toBe(pausedUntil);
    expect(mocks.rpc).toHaveBeenCalledWith("claim_subscription_pause", { p_user: "u1", p_subscription: "sub_1", p_resumes_at: expect.any(String) });
    expect(projected().at(-1)).toMatchObject({ id: "sub_1", user_id: "u1", paused_until: pausedUntil, observed_at: expect.any(String) });
  });
  it("resumes by clearing pause_collection", async () => {
    mocks.subscriptions.retrieve.mockResolvedValue(stripeSub({ pause_collection: { behavior: "void", resumes_at: 1899539200 } }));
    const res = await post({ action: "resume" });
    expect(res.status).toBe(200); expect(await res.json()).toEqual({ ok: true, pausedUntil: null });
    expect(mocks.subscriptions.update.mock.calls[0][1]).toEqual({ pause_collection: "" });
    expect(projected().at(-1)).toMatchObject({ paused_until: null });
  });
  it("the yearly limit is a 409 in words", async () => {
    mocks.rpc.mockImplementation(async (name: string) => ({ data: name === "claim_subscription_pause" ? { status: "PAUSE_LIMIT", next_at: "2027-06-01T00:00:00Z" } : {}, error: null }));
    const res = await post({ action: "pause", months: 1 });
    expect(res.status).toBe(409); expect(await res.json()).toMatchObject({ error: "PAUSE_LIMIT", message: expect.stringContaining("once a year") });
    expect(mocks.subscriptions.update).not.toHaveBeenCalled();
  });
  it("refuses a visitor, a bad body and a length that is not offered", async () => {
    expect((await post("{")).status).toBe(400); expect((await post([])).status).toBe(400); expect((await post({ action: "stop" })).status).toBe(400);
    for (const months of [0, 4, "3", null, undefined]) expect((await post({ action: "pause", months })).status).toBe(400);
    mocks.user.current = null; expect((await post({ action: "pause", months: 1 })).status).toBe(401);
    expect(mocks.subscriptions.update).not.toHaveBeenCalled();
  });
  it("an unexpected failure is reported and changes nothing", async () => {
    mocks.subscriptions.retrieve.mockRejectedValue(new Error("stripe down"));
    const res = await post({ action: "pause", months: 1 });
    expect(res.status).toBe(500); expect(mocks.reportError).toHaveBeenCalled(); expect(mocks.subscriptions.update).not.toHaveBeenCalled();
  });
  it("the webhook's reading of a subscription carries the pause as well", async () => {
    mocks.subscriptions.retrieve.mockResolvedValue(stripeSub({ pause_collection: { behavior: "void", resumes_at: 1899539200 } }));
    expect(await realDeps().refreshSubscription(mirror())).toMatchObject({ paused_until: new Date(1899539200 * 1000).toISOString() });
    mocks.subscriptions.retrieve.mockResolvedValue(stripeSub());
    expect(await realDeps().refreshSubscription(mirror())).toMatchObject({ paused_until: null });
  });
});

describe("the webhook", () => {
  function hook(reservation: { user_id: string; claimed_tier: string; resolution: string | null } | null = null) {
    const seen = { projected: [] as SubscriptionMirror[], released: [] as string[], resolved: [] as string[], settled: 0 };
    const deps = {
      claimEvent: async () => true, releaseEvent: async () => {}, completeEvent: async () => {}, log: async () => {}, notify: async () => {},
      priceToPlan: () => ({ tier: "regular", period: "monthly", amountCents: 9700 }), isDuplicateSubscription: async () => false, getSubscription: async () => null,
      refreshSubscription: async (s: SubscriptionMirror) => s, projectSubscription: async (s: SubscriptionMirror) => { seen.projected.push(s); return { accepted: true }; },
      findReservation: async () => reservation, settlePlanCheckout: async () => { seen.settled++; return "paid"; },
      releaseFoundingHold: async (_u: string, id: string) => { seen.released.push(id); }, resolveReservation: async (id: string) => { seen.resolved.push(id); if (reservation) reservation.resolution = "expired"; },
    } as unknown as BillingDeps;
    let n = 0;
    return { seen, send: (type: string, object: Record<string, unknown>) => handleStripeEvent({ id: `evt_${++n}`, type, created: 1798000000, data: { object } }, deps) };
  }
  const sub = (pause: unknown) => ({ id: "sub_1", status: "active", customer: "cus_1", metadata: { user_id: "u1" }, items: { data: [{ price: { id: "p" }, current_period_end: 1799539200 }] }, pause_collection: pause });

  it("M5: mirrors the end of a pause, and clears it when the pause is gone", async () => {
    const { seen, send } = hook();
    await send("customer.subscription.updated", sub({ behavior: "void", resumes_at: 1799000000 }));
    await send("customer.subscription.updated", sub(null));
    await send("customer.subscription.updated", sub({ behavior: "void", resumes_at: null }));
    expect(seen.projected.map((s) => s.paused_until)).toEqual([new Date(1799000000 * 1000).toISOString(), null, PAUSED_WITHOUT_END]);
    expect(pausedUntilOf(undefined)).toBeNull();
  });
  it("M6: a failed delayed payment releases the seat and closes the reservation, once", async () => {
    const { seen, send } = hook({ user_id: "u2", claimed_tier: "founding", resolution: null });
    // The checkout completes unpaid first: nothing is settled and the reservation stays open.
    expect((await send("checkout.session.completed", { id: "cs_d", mode: "subscription", payment_status: "unpaid", metadata: { user_id: "u2", price_id: "p" } })).note).toContain("not settled");
    expect((await send("checkout.session.async_payment_failed", { id: "cs_d", payment_status: "unpaid" })).note).toContain("hold released");
    expect((await send("checkout.session.async_payment_failed", { id: "cs_d", payment_status: "unpaid" })).note).toBe("no open reservation");
    expect(seen).toMatchObject({ released: ["cs_d"], resolved: ["cs_d"], settled: 0 });
  });
  it("M6: a regular checkout holds no seat, and a paid one is left alone", async () => {
    const regular = hook({ user_id: "u2", claimed_tier: "regular", resolution: null });
    await regular.send("checkout.session.async_payment_failed", { id: "cs_r" });
    expect(regular.seen).toMatchObject({ released: [], resolved: ["cs_r"] });
    const paid = hook({ user_id: "u2", claimed_tier: "founding", resolution: "paid" });
    await paid.send("checkout.session.async_payment_failed", { id: "cs_p" });
    expect(paid.seen).toMatchObject({ released: [], resolved: [] });
  });
});
