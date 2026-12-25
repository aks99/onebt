import { beforeEach, describe, expect, it, vi } from "vitest";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { POST as portal } from "@/app/api/billing/portal/route";

// Astra 6.3 audit, group A. A1-M6 (the app part): the database's list of actions that draw on the named monthly
// allowances is the registry's. A1-M1: the billing portal for a plan whose last renewal was not charged.

const root = join(__dirname, "../../..");
const registry = JSON.parse(readFileSync(join(root, "packages/prompts/registry.json"), "utf8")).actions as Record<string, { credits: number; allowance?: string; fairUse?: { key: string; cap: number } }>;
const migration = (n: string) => readFileSync(join(root, "packages/db/supabase/migrations", n), "utf8");
const m39 = migration("0039_astra_phase1_2_fixes.sql");

describe("A1-M6: the named allowances and the credit ceiling", () => {
  const body = m39.match(/function public\.uses_named_allowance\([^)]*\)[\s\S]*?array\[([\s\S]*?)\]\)/)?.[1] ?? "";
  const listed = [...body.matchAll(/'([a-z_]+)'/g)].map((x) => x[1]).sort();
  const named = Object.entries(registry).filter(([, a]) => a.allowance || a.fairUse).map(([k]) => k).sort();

  it("the function names exactly the actions that have an allowance or a fair-use limit in the registry", () => {
    expect(listed.length).toBeGreaterThan(0);
    expect(listed).toEqual(named);
  });
  it("everything a member can use from the named allowances in a month fits under monthly_credit_ceiling", () => {
    // allowance_defaults for members: idea batches 10, tailored 15, outlines 5, drafts 3, passes 30.
    const perMonth: Record<string, number> = { idea_batch: 10, tailored_application: 15, outline: 5, script_draft: 3, editing_pass: 30 };
    let total = 0;
    for (const [key, count] of Object.entries(perMonth)) {
      const cost = Math.max(...Object.values(registry).filter((a) => a.allowance === key).map((a) => a.credits));
      total += count * cost;
    }
    // A fair-use cap counts uses of one key. Its actions share it, so the dearest one prices every use.
    for (const key of new Set(Object.values(registry).map((a) => a.fairUse?.key).filter((k): k is string => !!k))) {
      const sharing = Object.values(registry).filter((a) => a.fairUse?.key === key);
      total += sharing[0].fairUse!.cap * Math.max(...sharing.map((a) => a.credits));
    }
    const ceiling = Number([m39, migration("0038_fable_phase1_2_fixes.sql")].map((s) => s.match(/function public\.monthly_credit_ceiling\(\) returns integer\s+language sql[^$]*\$\$ select (\d+)/)?.[1]).find(Boolean));
    expect(ceiling).toBeGreaterThan(0);
    expect(total).toBeLessThanOrEqual(ceiling);
  });
});

const mocks = vi.hoisted(() => ({
  rows: [] as Record<string, unknown>[], portal: vi.fn(),
}));
vi.mock("stripe", () => ({ default: class { billingPortal = { sessions: { create: mocks.portal } }; } }));
vi.mock("@/lib/supabase/admin", () => ({ supabaseAdmin: () => ({ from: () => { const q: Record<string, any> = { select: () => q, eq: () => q, order: async () => ({ data: mocks.rows }) }; return q; } }) }));
vi.mock("@/lib/supabase/server", () => ({ currentUser: async () => ({ id: "u1", email: "m@example.com" }) }));
vi.mock("@/lib/errors/report", () => ({ reportError: vi.fn() }));

const ask = (body?: unknown) => portal(new Request("https://onebigtalk.com/api/billing/portal", { method: "POST", ...(body ? { headers: { "content-type": "application/json" }, body: JSON.stringify(body) } : {}) }));
beforeEach(() => {
  mocks.portal.mockReset(); mocks.portal.mockResolvedValue({ url: "https://billing.example/p" });
  process.env.STRIPE_SECRET_KEY = "sk_test";
  mocks.rows = [{ id: "sub_1", stripe_customer_id: "cus_1", status: "active", paused_until: null, cancel_at: null, unpaid_period_end: "2027-01-01T00:00:00Z" }];
});

describe("A1-M1: the billing portal when the last renewal was not charged", () => {
  it("Cancel opens the cancel flow of that subscription, not the whole portal (no change of period)", async () => {
    expect((await (await ask()).json()).url).toBe("https://billing.example/p");
    expect(mocks.portal.mock.calls[0][0].flow_data).toMatchObject({ type: "subscription_cancel", subscription_cancel: { subscription: "sub_1" } });
  });
  it("Update card opens the card flow", async () => {
    await ask({ task: "card" });
    expect(mocks.portal.mock.calls[0][0].flow_data).toEqual({ type: "payment_method_update" });
  });
  it("a plan in good standing still gets the whole portal", async () => {
    mocks.rows = [{ ...mocks.rows[0], unpaid_period_end: null }];
    await ask();
    expect(mocks.portal.mock.calls[0][0].flow_data).toBeUndefined();
  });
});
