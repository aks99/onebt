import { describe, it, expect } from "vitest";
import { CheckoutError, createPlanCheckoutWith, type CheckoutDeps } from "@/lib/billing/checkout";
import { safeNextPath } from "@/lib/security/safePath";
import { clientAddress, subjectHash, underLimit } from "@/lib/security/rateLimit";
import { cronAuthorized } from "@/lib/security/cron";
import { pipelineCsv } from "@/lib/pipeline/rules";

// Build step 14: the security rules, each one tested without Stripe, a database or a network.

function checkoutFake(opts: Partial<{ paid: boolean; foundingGrace: boolean; open: Record<string, "open" | "complete" | "expired" | "unknown">; seats: number; sold: number; stripeFails: boolean; held: string[] }> = {}) {
  const state = { holds: new Set<string>(opts.held ?? []), sold: opts.sold ?? 0, total: opts.seats ?? 30, expired: [] as string[], released: [] as string[], reservations: [] as { id: string; userId: string; tier: string; seatHeld: boolean }[], sessions: 0 };
  const deps: CheckoutDeps = {
    hasPaidPlan: async () => !!opts.paid,
    hasFoundingGrace: async () => !!opts.foundingGrace,
    openReservations: async () => Object.keys(opts.open ?? {}),
    sessionStatus: async (id) => opts.open?.[id] ?? "unknown",
    expireSession: async (id) => { state.expired.push(id); },
    markReservationReleased: async (id) => { state.released.push(id); },
    claimSeat: async (userId) => {
      if (state.holds.has(userId)) return "founding";
      if (state.sold + state.holds.size < state.total) { state.holds.add(userId); return "founding"; }
      if (state.sold >= state.total) return "regular";
      throw new Error("FOUNDING_SEATS_HELD: every remaining founding seat is in a checkout right now");
    },
    releaseHold: async (userId) => { state.holds.delete(userId); },
    priceIdFor: (tier, period) => `price_${tier}_${period}`,
    createSession: async ({ priceId }) => { if (opts.stripeFails) throw new Error("stripe down"); state.sessions++; return { id: `cs_${state.sessions}`, url: `https://checkout.example/${priceId}` }; },
    recordReservation: async (id, userId, tier, seatHeld) => { state.reservations.push({ id, userId, tier, seatHeld }); },
  };
  return { deps, state };
}

describe("founding seats at checkout", () => {
  it("holds one seat for a member and records the checkout", async () => {
    const { deps, state } = checkoutFake();
    const r = await createPlanCheckoutWith(deps, "u1", "a@example.com", "six_month", "https://onebigtalk.com");
    expect(r).toMatchObject({ tier: "founding", period: "six_month" });
    expect(state.holds.size).toBe(1); expect(state.reservations).toEqual([{ id: "cs_1", userId: "u1", tier: "founding", seatHeld: true }]);
  });
  it("a second click closes the earlier checkout and reuses the same hold", async () => {
    const { deps, state } = checkoutFake({ open: { cs_old: "open" }, held: ["u1"] });
    await createPlanCheckoutWith(deps, "u1", "a@example.com", "monthly", "https://onebigtalk.com");
    expect(state.expired).toEqual(["cs_old"]); expect(state.released).toEqual(["cs_old"]); expect(state.holds.size).toBe(1);
  });
  it("gives the hold back at once when Stripe refuses to create the checkout", async () => {
    const { deps, state } = checkoutFake({ stripeFails: true });
    await expect(createPlanCheckoutWith(deps, "u1", "a@example.com", "monthly", "https://onebigtalk.com")).rejects.toThrow("stripe down");
    expect(state.holds.size).toBe(0); expect(state.reservations).toHaveLength(0);
  });
  it("refuses a second plan for a member who already has one, and one whose payment is being confirmed", async () => {
    const paid = checkoutFake({ paid: true });
    await expect(createPlanCheckoutWith(paid.deps, "u1", "a@example.com", "monthly", "https://onebigtalk.com")).rejects.toMatchObject({ code: "ALREADY_MEMBER" });
    const confirming = checkoutFake({ open: { cs_done: "complete" } });
    await expect(createPlanCheckoutWith(confirming.deps, "u1", "a@example.com", "monthly", "https://onebigtalk.com")).rejects.toMatchObject({ code: "ALREADY_MEMBER" });
    expect(paid.state.sessions + confirming.state.sessions).toBe(0); expect(paid.state.holds.size).toBe(0);
  });
  it("never charges the regular price while an unsold founding seat is only held", async () => {
    const { deps, state } = checkoutFake({ seats: 2, held: ["u8", "u9"] });
    const err = await createPlanCheckoutWith(deps, "u1", "a@example.com", "monthly", "https://onebigtalk.com").catch((e) => e);
    expect(err).toBeInstanceOf(CheckoutError); expect(err.code).toBe("FOUNDING_SEATS_HELD"); expect(state.sessions).toBe(0);
  });
  it("sells the regular monthly price once every founding seat is sold, whatever period was asked for", async () => {
    const { deps } = checkoutFake({ seats: 30, sold: 30 });
    const r = await createPlanCheckoutWith(deps, "u31", "b@example.com", "twelve_month", "https://onebigtalk.com");
    expect(r).toMatchObject({ tier: "regular", period: "monthly" }); expect(r.url).toContain("price_regular_monthly");
  });
  it("honours the founding price during the grace period without claiming another seat", async () => {
    const { deps, state } = checkoutFake({ foundingGrace: true, seats: 30, sold: 30 });
    const r = await createPlanCheckoutWith(deps, "returning-founder", "founder@example.com", "six_month", "https://onebigtalk.com");
    expect(r).toMatchObject({ tier: "founding", period: "six_month" });
    expect(state.holds.size).toBe(0);
    expect(state.reservations).toEqual([{ id: "cs_1", userId: "returning-founder", tier: "founding", seatHeld: false }]);
  });
});

describe("where login may send someone", () => {
  it("keeps paths on this site", () => {
    expect(safeNextPath("/find/events?tab=open#top")).toBe("/find/events?tab=open#top");
    expect(safeNextPath(null)).toBe("/today"); expect(safeNextPath("", "")).toBe("");
  });
  it("refuses other sites however they are spelled", () => {
    for (const bad of ["https://evil.example", "//evil.example", "/\\evil.example", "javascript:alert(1)", "evil.example/path", "/ok\n/evil", "http:/evil.example"]) expect(safeNextPath(bad), bad).toBe("/today");
  });
});

describe("rate limit helpers", () => {
  it("reads the visitor address and never stores it raw", () => {
    const req = new Request("https://onebigtalk.com/x", { headers: { "x-forwarded-for": "203.0.113.9, 10.0.0.1" } });
    expect(clientAddress(req)).toBe("203.0.113.9");
    const h = subjectHash("203.0.113.9");
    expect(h).toHaveLength(40); expect(h).not.toContain("203"); expect(subjectHash("203.0.113.9")).toBe(h); expect(subjectHash("203.0.113.10")).not.toBe(h);
  });
  it("refuses the request when the limiter cannot be reached", async () => {
    const failing = { rpc: async () => ({ data: null, error: { message: "down" } }) } as any;
    const throwing = { rpc: async () => { throw new Error("network"); } } as any;
    const ok = { rpc: async () => ({ data: true, error: null }) } as any;
    const over = { rpc: async () => ({ data: false, error: null }) } as any;
    const rule = { limit: 5, windowSeconds: 3600 };
    expect(await underLimit(failing, "b", "s", rule)).toBe(false); expect(await underLimit(throwing, "b", "s", rule)).toBe(false);
    expect(await underLimit(ok, "b", "s", rule)).toBe(true); expect(await underLimit(over, "b", "s", rule)).toBe(false);
  });
});

describe("scheduled routes", () => {
  it("accept only the exact bearer secret, and nothing when no secret is set", () => {
    const req = (h?: string) => new Request("https://onebigtalk.com/api/cron/reminders", { headers: h ? { authorization: h } : {} });
    const before = process.env.CRON_SECRET;
    process.env.CRON_SECRET = "s3cret-value";
    expect(cronAuthorized(req("Bearer s3cret-value"))).toBe(true);
    expect(cronAuthorized(req("Bearer s3cret-valuX"))).toBe(false); expect(cronAuthorized(req("Bearer s3cret"))).toBe(false); expect(cronAuthorized(req())).toBe(false);
    delete process.env.CRON_SECRET;
    expect(cronAuthorized(req("Bearer undefined"))).toBe(false); expect(cronAuthorized(req("Bearer "))).toBe(false);
    if (before !== undefined) process.env.CRON_SECRET = before;
  });
});

describe("pipeline export", () => {
  it("keeps a cell that looks like a formula as text", () => {
    const csv = pipelineCsv([{ event: "=HYPERLINK(\"https://evil.example\")", city: "+1", status: "applied", applied_at: "", follow_up_at: "", follow_up_sent: "", outcome: "", outcome_at: "", event_date: "", deadline: "", readiness: "", counts_toward_100: "", notes: "@cmd" } as any]);
    const row = csv.split("\r\n")[1];
    expect(row.startsWith("\"'=HYPERLINK")).toBe(true); expect(row).toContain(",'+1,"); expect(row.endsWith(",'@cmd")).toBe(true);
  });
});
