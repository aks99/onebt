// @vitest-environment jsdom
import React from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { PlanButtons, PortalButton } from "@/components/PlanButtons";
import { SUPPORT_EMAIL } from "@/lib/legal/content";

// Astra 6.3 audit, group A: the screens. A1-M3 (the buttons), A1-M1 (My account), A1-M7 (the free plan's one set).

const h = React.createElement;
const mocks = vi.hoisted(() => ({
  refresh: vi.fn(), tables: {} as Record<string, unknown>, paid: false, allowances: {} as Record<string, unknown>,
}));
vi.mock("next/navigation", () => ({ useRouter: () => ({ refresh: mocks.refresh, push: vi.fn() }), redirect: vi.fn() }));
vi.mock("@/lib/supabase/server", () => {
  const query = (data: unknown) => { const q: Record<string, any> = { then: (r: (v: unknown) => unknown) => Promise.resolve({ data, error: null }).then(r) };
    for (const m of ["select", "eq", "not", "gt", "order", "limit", "in", "is"]) q[m] = () => q;
    q.single = async () => ({ data, error: null }); q.maybeSingle = async () => ({ data, error: null }); return q; };
  return { currentUser: async () => ({ id: "u1", email: "m@example.com" }),
    supabaseServer: async () => ({ from: (t: string) => query(mocks.tables[t] ?? null), rpc: async (n: string) => ({ data: n === "has_paid_plan" ? mocks.paid : n === "ready_applications_sent" ? 0 : null, error: null }) }) };
});
vi.mock("@/lib/allowances", () => ({ readAllowances: async () => mocks.allowances }));
vi.mock("@/lib/talks", () => ({ currentTalk: async () => null }));
vi.mock("@/lib/phase2-server", () => ({ safeSelect: async () => null }));
vi.mock("@/app/(auth)/login/actions", () => ({ signOut: async () => {} }));
vi.mock("@/components/me/UiModeToggle", () => ({ UiModeToggle: () => null }));
vi.mock("@/components/me/TextSizeControl", () => ({ TextSizeControl: () => null }));

const fetchSpy = vi.fn();
beforeEach(() => { vi.stubGlobal("React", React); vi.stubGlobal("fetch", fetchSpy); fetchSpy.mockReset(); mocks.refresh.mockReset(); });
afterEach(() => { cleanup(); vi.unstubAllGlobals(); });

describe("A1-M3: the buttons send the price they showed and react to TERMS_CHANGED", () => {
  it("sends tier founding with the founding buttons, and tier regular with the regular one", async () => {
    fetchSpy.mockResolvedValue({ json: async () => ({}) });
    const { unmount } = render(h(PlanButtons, { seatsRemaining: 3, signedIn: true }));
    fireEvent.click(screen.getByRole("button", { name: /\$77 for six months/ }));
    await waitFor(() => expect(fetchSpy).toHaveBeenCalled());
    expect(JSON.parse(fetchSpy.mock.calls[0][1].body)).toEqual({ period: "six_month", tier: "founding" });
    unmount();
    render(h(PlanButtons, { seatsRemaining: 0, signedIn: true }));
    fireEvent.click(screen.getByRole("button", { name: /\$97 a month/ }));
    await waitFor(() => expect(fetchSpy).toHaveBeenCalledTimes(2));
    expect(JSON.parse(fetchSpy.mock.calls[1][1].body)).toEqual({ period: "monthly", tier: "regular" });
  });
  it("on TERMS_CHANGED shows the message, reads the page again and offers only what is on sale now", async () => {
    fetchSpy.mockResolvedValue({ json: async () => ({ error: "TERMS_CHANGED", message: "The last founding seat was just taken, so that price is no longer available. Nothing was charged." }) });
    render(h(PlanButtons, { seatsRemaining: 1, signedIn: true }));
    fireEvent.click(screen.getByRole("button", { name: /\$147 for twelve months/ }));
    expect((await screen.findByRole("alert")).textContent).toContain("last founding seat was just taken");
    expect(mocks.refresh).toHaveBeenCalled();
    expect(screen.queryByRole("button", { name: /twelve months/ })).toBeNull();
    expect(screen.getByRole("button", { name: /\$97 a month/ })).toBeTruthy();
  });
});

describe("A1-M1: the Update card button asks for the card task", () => {
  it("sends it in the request body", async () => {
    fetchSpy.mockResolvedValue({ json: async () => ({}) });
    render(h(PortalButton, { label: "Update card", task: "card" }));
    fireEvent.click(screen.getByRole("button", { name: "Update card" }));
    await waitFor(() => expect(fetchSpy).toHaveBeenCalled());
    expect(JSON.parse(fetchSpy.mock.calls[0][1].body)).toEqual({ task: "card" });
  });
});

const PlanPage = async () => (await import("@/app/(app)/me/plan/page")).default;
async function page() {
  const Page = await PlanPage();
  return renderToStaticMarkup(await Page({ searchParams: Promise.resolve({}) }));
}
const future = new Date(Date.now() + 40 * 86400000).toISOString();
const past = new Date(Date.now() - 5 * 86400000).toISOString();
const sub = (extra: Record<string, unknown> = {}) => ({ id: "sub_1", status: "active", billing_period: "twelve_month", stripe_customer_id: "cus_1", unpaid_period_end: future, covered_until: past, cancel_at: null, canceled_at: null, paused_until: null, ...extra });
const rows = [{ key: "idea_batch", label: "Sets of ideas", used: 1, allowed: 1 }, { key: "outline", label: "Outlines", used: 0, allowed: 0 }, { key: "editing_pass", label: "Editing passes", used: 2, allowed: 30 }];

describe("A1-M1: My account when the last renewal was not charged", () => {
  beforeEach(() => { mocks.allowances = { rows, resetsOn: "Feb 1", freePlan: true, snap: null }; });

  it("access over: a status card with Cancel and Update card, the way to reach support, and no buttons to buy a plan", async () => {
    mocks.paid = false;
    mocks.tables = { memberships: { plan: "spark", billing_period: null }, subscriptions: [sub()], public_counts: { founding_seats_remaining: 4 } };
    const html = await page();
    expect(html).toContain("Your last renewal was not charged");
    expect(html).toContain("Your access ended on");
    expect(html).toContain(SUPPORT_EMAIL);
    expect(html).toContain("Update card");
    expect(html).toContain("Cancel");
    expect(html).not.toContain("a month</button>");
    expect(html).not.toContain("for six months");
    expect(html).not.toContain("Free");
  });
  it("access still ahead: the notice sits in the plan card instead of Renews", async () => {
    mocks.paid = true;
    mocks.tables = { memberships: { plan: "founding", founding_price: true, billing_period: "twelve_month", plan_ends_at: future }, subscriptions: [sub({ covered_until: future })], public_counts: { founding_seats_remaining: 4 } };
    const html = await page();
    expect(html).toContain("Your last renewal was not charged");
    expect(html).toContain("Your access runs until");
    expect(html).not.toContain("Renews ");
    expect(html).toContain("Update card");
    expect(html).not.toContain(">Pause<");
  });
  it("a normal paid plan still says Renews, and a free member with no subscription still sees the plans", async () => {
    mocks.paid = true; mocks.allowances = { rows, resetsOn: "Feb 1", freePlan: false, snap: null };
    mocks.tables = { memberships: { plan: "founding", founding_price: true, billing_period: "monthly", plan_ends_at: future }, subscriptions: [sub({ unpaid_period_end: null, covered_until: null, billing_period: "monthly" })], public_counts: { founding_seats_remaining: 4 } };
    expect(await page()).toContain("Renews ");
    mocks.paid = false;
    mocks.tables = { memberships: { plan: "spark" }, subscriptions: [], public_counts: { founding_seats_remaining: 4 } };
    expect(await page()).toContain("$17 a month");
  });
});

describe("A1-M7: the free plan's one set of ideas does not reset", () => {
  it("says one set in all, shows no reset date for it or for locked tools, and drops it from the heading", async () => {
    mocks.paid = false;
    mocks.allowances = { rows: [rows[0], rows[1], { ...rows[2], used: 0, allowed: 0 }], resetsOn: "Feb 1", freePlan: true, snap: null };
    mocks.tables = { memberships: { plan: "spark" }, subscriptions: [], public_counts: { founding_seats_remaining: 4 } };
    const html = await page();
    expect(html).toContain("Your free plan included one set of ideas. You have used it.");
    expect(html).toContain("It is one set in all. It does not reset.");
    expect(html).not.toContain("Resets Feb 1");
    expect(html).not.toContain("(reset Feb 1)");
  });
  it("a member's meters still show the reset date", async () => {
    mocks.paid = true;
    mocks.allowances = { rows, resetsOn: "Feb 1", freePlan: false, snap: null };
    mocks.tables = { memberships: { plan: "founding", plan_ends_at: future, billing_period: "monthly" }, subscriptions: [], public_counts: { founding_seats_remaining: 4 } };
    const html = await page();
    expect(html).toContain("(reset Feb 1)");
    expect(html).toContain("Resets Feb 1.");
  });
});
