import { describe, it, expect } from "vitest";
import { CheckoutError, createPlanCheckoutWith, type CheckoutDeps } from "@/lib/billing/checkout";
import { safeNextPath } from "@/lib/security/safePath";
import { clientAddress, subjectHash, underLimit } from "@/lib/security/rateLimit";
import { cronAuthorized } from "@/lib/security/cron";
import { pipelineCsv } from "@/lib/pipeline/rules";

// Build step 14: the security rules, each one tested without Stripe, a database or a network.

// An in-memory model of migration 0024: one unresolved reservation per member, claimed before Stripe is called.
type Status = "open" | "complete" | "expired";
function checkoutFake(opts: Partial<{ paid: boolean; foundingGrace: boolean; open: Record<string, Status | "unknown">; pendingAgeMs: number; seats: number; sold: number; stripeFails: boolean; expireFails: boolean; statusAfterFailedExpire: Status | "unknown"; recordFails: boolean; loseClaimDuringCreate: boolean; held: string[] }> = {}) {
  type Row = { id: string; userId: string; tier: string; seatHeld: boolean; resolution: string | null; createdAt: number };
  const now = Date.now();
  const rows: Row[] = Object.keys(opts.open ?? {}).map((id) => ({ id, userId: "u1", tier: "founding", seatHeld: true, resolution: null, createdAt: now - 60_000 }));
  if (opts.pendingAgeMs !== undefined) rows.push({ id: "pending:old", userId: "u1", tier: "regular", seatHeld: false, resolution: null, createdAt: now - opts.pendingAgeMs });
  const stripeStatus: Record<string, Status | "unknown"> = { ...(opts.open ?? {}) };
  const state = { holds: new Set<string>(opts.held ?? []), sold: opts.sold ?? 0, total: opts.seats ?? 30, expired: [] as string[], released: [] as string[], rows, stripeStatus, sessions: 0, tokens: 0, idempotencyKeys: [] as string[],
    get reservations() { return rows.filter((r) => !r.id.startsWith("pending:") && r.resolution === null).map(({ id, userId, tier, seatHeld }) => ({ id, userId, tier, seatHeld })); },
    get payable() { return Object.entries(stripeStatus).filter(([, v]) => v === "open" || v === "unknown").map(([k]) => k); } };
  const tick = () => new Promise((r) => setTimeout(r, 0));
  const deps: CheckoutDeps = {
    hasPaidPlan: async () => !!opts.paid,
    hasFoundingGrace: async () => !!opts.foundingGrace,
    openReservation: async (userId) => {
      await tick();
      const r = rows.find((x) => x.userId === userId && x.resolution === null);
      return r ? { id: r.id, pending: r.id.startsWith("pending:"), ageMs: Date.now() - r.createdAt } : null;
    },
    sessionStatus: async (id) => {
      await tick();
      const v = stripeStatus[id] ?? "unknown";
      if (v === "unknown") throw new Error("stripe lookup failed");
      return v;
    },
    expireSession: async (id) => {
      await tick();
      if (opts.expireFails) { if (opts.statusAfterFailedExpire) stripeStatus[id] = opts.statusAfterFailedExpire; throw new Error("stripe refused to expire"); }
      stripeStatus[id] = "expired"; state.expired.push(id);
    },
    // Synchronous body: the real one is a single locked transaction.
    claimCheckout: async (userId, replace) => {
      if (replace) {
        const r = rows.find((x) => x.id === replace && x.userId === userId && x.resolution === null);
        if (r && (!r.id.startsWith("pending:") || Date.now() - r.createdAt >= 120_000)) { r.resolution = "released"; state.released.push(replace); }
      }
      if (rows.some((x) => x.userId === userId && x.resolution === null)) return null;
      const token = `pending:${++state.tokens}`;
      rows.push({ id: token, userId, tier: "regular", seatHeld: false, resolution: null, createdAt: Date.now() });
      return token;
    },
    // One step, as in the database: the hold goes back only when the claim was still this request's.
    abandonCheckout: async (userId, token, releaseHold) => {
      const i = rows.findIndex((x) => x.id === token && x.userId === userId && x.resolution === null);
      if (i < 0) return false;
      rows.splice(i, 1); if (releaseHold) state.holds.delete(userId); return true;
    },
    claimSeat: async (userId) => {
      if (state.holds.has(userId)) return "founding";
      if (state.sold + state.holds.size < state.total) { state.holds.add(userId); return "founding"; }
      if (state.sold >= state.total) return "regular";
      throw new Error("FOUNDING_SEATS_HELD: every remaining founding seat is in a checkout right now");
    },
    priceIdFor: (tier, period) => `price_${tier}_${period}`,
    createSession: async ({ priceId, idempotencyKey }) => {
      await tick();
      if (opts.stripeFails) throw new Error("stripe down");
      state.sessions++; state.idempotencyKeys.push(idempotencyKey);
      const id = `cs_${state.sessions}`; stripeStatus[id] = "open";
      if (opts.loseClaimDuringCreate) for (const r of rows) if (r.id.startsWith("pending:") && r.resolution === null) r.resolution = "released";
      return { id, url: `https://checkout.example/${priceId}/${id}`, expiresAt: Math.floor(Date.now() / 1000) + 35 * 60 };
    },
    recordReservation: async (token, sessionId, userId, tier, seatHeld) => {
      if (opts.recordFails) throw new Error("database down");
      const r = rows.find((x) => x.id === token && x.userId === userId && x.resolution === null);
      if (!r) return false;
      Object.assign(r, { id: sessionId, tier, seatHeld }); return true;
    },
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
    expect(state.rows.filter((r) => r.resolution === null)).toHaveLength(0);
  });
  it("sells the regular monthly price once every founding seat is sold, and refuses a longer period asked for (A1-M3)", async () => {
    const { deps, state } = checkoutFake({ seats: 30, sold: 30 });
    const r = await createPlanCheckoutWith(deps, "u31", "b@example.com", "monthly", "https://onebigtalk.com");
    expect(r).toMatchObject({ tier: "regular", period: "monthly" }); expect(r.url).toContain("price_regular_monthly");
    const longer = checkoutFake({ seats: 30, sold: 30 });
    await expect(createPlanCheckoutWith(longer.deps, "u32", "c@example.com", "twelve_month", "https://onebigtalk.com")).rejects.toMatchObject({ code: "TERMS_CHANGED" });
    expect(longer.state.sessions).toBe(0); expect(state.sessions).toBe(1);
  });
  it("honours the founding price during the grace period without claiming another seat", async () => {
    const { deps, state } = checkoutFake({ foundingGrace: true, seats: 30, sold: 30 });
    const r = await createPlanCheckoutWith(deps, "returning-founder", "founder@example.com", "six_month", "https://onebigtalk.com");
    expect(r).toMatchObject({ tier: "founding", period: "six_month" });
    expect(state.holds.size).toBe(0);
    expect(state.reservations).toEqual([{ id: "cs_1", userId: "returning-founder", tier: "founding", seatHeld: false }]);
  });
});

// Codex audit C1: a member must never be left with two payable checkouts.
describe("one payable checkout per member", () => {
  const go = (deps: CheckoutDeps) => createPlanCheckoutWith(deps, "u1", "a@example.com", "monthly", "https://onebigtalk.com");
  it("two requests at the same moment create one Stripe session, not two", async () => {
    const { deps, state } = checkoutFake();
    const results = await Promise.allSettled([go(deps), go(deps), go(deps)]);
    const ok = results.filter((r) => r.status === "fulfilled");
    const refused = results.filter((r) => r.status === "rejected") as PromiseRejectedResult[];
    expect(ok).toHaveLength(1); expect(refused).toHaveLength(2);
    for (const r of refused) expect(r.reason).toMatchObject({ code: "CHECKOUT_IN_PROGRESS" });
    expect(state.sessions).toBe(1); expect(state.payable).toEqual(["cs_1"]);
    expect(state.reservations).toEqual([{ id: "cs_1", userId: "u1", tier: "founding", seatHeld: true }]); expect(state.holds.size).toBe(1);
  });
  it("two requests replacing the same earlier checkout leave exactly one payable session", async () => {
    const { deps, state } = checkoutFake({ open: { cs_old: "open" }, held: ["u1"] });
    const results = await Promise.allSettled([go(deps), go(deps)]);
    expect(results.filter((r) => r.status === "fulfilled")).toHaveLength(1);
    expect(state.sessions).toBe(1); expect(state.payable).toEqual(["cs_1"]); expect(state.released).toEqual(["cs_old"]);
  });
  it("stops, and keeps the earlier checkout on record, when Stripe cannot say whether it is closed", async () => {
    const { deps, state } = checkoutFake({ open: { cs_old: "unknown" }, held: ["u1"] });
    await expect(go(deps)).rejects.toMatchObject({ code: "CHECKOUT_UNCONFIRMED" });
    expect(state.sessions).toBe(0); expect(state.released).toEqual([]);
    expect(state.reservations.map((r) => r.id)).toEqual(["cs_old"]); expect(state.holds.size).toBe(1);
  });
  it("stops when Stripe refuses to expire the earlier checkout and it is still open", async () => {
    const { deps, state } = checkoutFake({ open: { cs_old: "open" }, held: ["u1"], expireFails: true });
    await expect(go(deps)).rejects.toMatchObject({ code: "CHECKOUT_UNCONFIRMED" });
    expect(state.sessions).toBe(0); expect(state.released).toEqual([]); expect(state.reservations.map((r) => r.id)).toEqual(["cs_old"]);
  });
  it("stops when the expire call fails and the follow-up lookup fails too", async () => {
    const { deps, state } = checkoutFake({ open: { cs_old: "open" }, held: ["u1"], expireFails: true, statusAfterFailedExpire: "unknown" });
    await expect(go(deps)).rejects.toMatchObject({ code: "CHECKOUT_UNCONFIRMED" });
    expect(state.sessions).toBe(0); expect(state.released).toEqual([]);
  });
  it("treats an expire call that failed because the checkout was just paid as a payment being confirmed", async () => {
    const { deps, state } = checkoutFake({ open: { cs_old: "open" }, held: ["u1"], expireFails: true, statusAfterFailedExpire: "complete" });
    await expect(go(deps)).rejects.toMatchObject({ code: "ALREADY_MEMBER" });
    expect(state.sessions).toBe(0); expect(state.released).toEqual([]);
  });
  it("carries on when the expire call failed only because the checkout had already expired", async () => {
    const { deps, state } = checkoutFake({ open: { cs_old: "open" }, held: ["u1"], expireFails: true, statusAfterFailedExpire: "expired" });
    const r = await go(deps);
    expect(r.url).toContain("cs_1"); expect(state.released).toEqual(["cs_old"]); expect(state.payable).toEqual(["cs_1"]);
  });
  it("replaces an earlier checkout that Stripe reports expired without calling expire", async () => {
    const { deps, state } = checkoutFake({ open: { cs_old: "expired" }, held: ["u1"] });
    await go(deps);
    expect(state.expired).toEqual([]); expect(state.released).toEqual(["cs_old"]); expect(state.sessions).toBe(1);
  });
  it("waits for a fresh claim by another request, and takes over one whose request died", async () => {
    const fresh = checkoutFake({ pendingAgeMs: 5_000 });
    await expect(go(fresh.deps)).rejects.toMatchObject({ code: "CHECKOUT_IN_PROGRESS" });
    expect(fresh.state.sessions).toBe(0);
    const stale = checkoutFake({ pendingAgeMs: 10 * 60_000 });
    await go(stale.deps);
    expect(stale.state.released).toEqual(["pending:old"]); expect(stale.state.sessions).toBe(1);
  });
  it("never returns the address of a session it could not record, and closes that session", async () => {
    const lost = checkoutFake({ loseClaimDuringCreate: true, held: ["u1"] });
    await expect(go(lost.deps)).rejects.toMatchObject({ code: "CHECKOUT_IN_PROGRESS" });
    expect(lost.state.expired).toEqual(["cs_1"]); expect(lost.state.payable).toEqual([]);
    expect(lost.state.holds.size).toBe(1);   // the hold now belongs to whoever took the claim over
    const down = checkoutFake({ recordFails: true });
    await expect(go(down.deps)).rejects.toThrow("database down");
    expect(down.state.expired).toEqual(["cs_1"]); expect(down.state.payable).toEqual([]); expect(down.state.holds.size).toBe(0);
    expect(down.state.rows.filter((r) => r.resolution === null)).toHaveLength(0);
  });
  it("gives the claim back when Stripe refuses to create the session, and ties the Stripe call to the claim", async () => {
    const failed = checkoutFake({ stripeFails: true });
    await expect(go(failed.deps)).rejects.toThrow("stripe down");
    expect(failed.state.rows).toHaveLength(0);
    const ok = checkoutFake();
    await go(ok.deps);
    expect(ok.state.idempotencyKeys).toEqual(["plan-checkout:pending:1"]);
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
  it("refuses paths that only become another site once dot segments are resolved", () => {
    for (const bad of ["/.//evil.example", "/today/..//evil.example", "/%2e%2e//evil.example", "/%2E//evil.example", "/..//evil.example?x=1#y", "/a/b/../..//evil.example"]) {
      const out = safeNextPath(bad);
      expect(out, bad).toBe("/today");
      expect(new URL(out, "https://onebigtalk.com").origin, bad).toBe("https://onebigtalk.com");
    }
    // Every accepted value must still resolve to this site.
    for (const ok of ["/today//x", "/find/../today", "/%2fevil.example", "/me/plan?next=//evil.example"]) expect(new URL(safeNextPath(ok), "https://onebigtalk.com").origin, ok).toBe("https://onebigtalk.com");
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
