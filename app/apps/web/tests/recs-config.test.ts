import { execFileSync } from "node:child_process";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import React from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { Button } from "@onebigtalk/ui";
import tokens from "../../../packages/ui/tokens/tokens.json";

// Audit recommendations: settings that fail loudly on the live site only, Stripe prices that match what is sold, the
// preview lock on Vercel, the admin page for matters that wait, and the design tokens.

const m = vi.hoisted(() => ({
  user: { id: "u1", email: "m@example.com" } as { id: string; email: string } | null,
  paid: true, report: vi.fn(), price: vi.fn(), create: vi.fn(), construct: vi.fn(), handled: vi.fn(), otp: vi.fn(), rpc: {} as Record<string, { data: unknown; error: unknown }>, preview: null as string | null,
}));
vi.mock("stripe", () => ({ default: class { prices = { retrieve: m.price }; checkout = { sessions: { create: m.create } }; webhooks = { constructEvent: m.construct }; } }));
vi.mock("@/lib/errors/report", () => ({ reportError: m.report }));
vi.mock("@/lib/supabase/server", () => ({ currentUser: async () => m.user, supabaseServer: async () => ({ rpc: async (n: string) => m.rpc[n] ?? { data: null, error: null }, auth: { signInWithOtp: m.otp } }) }));
vi.mock("@/lib/supabase/admin", () => ({ supabaseAdmin: () => ({ rpc: async (n: string) => (n === "has_paid_plan" ? { data: m.paid, error: null } : { data: true, error: null }) }) }));
vi.mock("@/lib/roles", () => ({ requireAdmin: async () => ({ userId: "u1", role: "admin", access: "active" }) }));
vi.mock("@/lib/preview/server", () => ({ activePreviewRole: async () => m.preview }));
vi.mock("next/headers", () => ({ cookies: async () => ({ get: () => undefined, getAll: () => [], set: () => undefined }), headers: async () => new Headers() }));
vi.mock("next/navigation", () => ({ redirect: (to: string) => { throw new Error(`REDIRECT ${to}`); } }));
vi.mock("@/lib/billing/webhook", async (original) => ({ ...(await original<object>()), handleStripeEvent: m.handled }));

import { duplicatePriceSettings, missingForCheckout, missingSettings, REQUIRED_SETTINGS, siteUrl } from "@/lib/config/env";
import { PRICE_ENV, priceProblem, priceSettingProblems, priceToPlan } from "@/lib/billing/deps";
import { isPreviewEnabled } from "@/lib/preview/gate";
import { subjectHash } from "@/lib/security/rateLimit";
import AttentionPage from "@/app/(app)/admin/attention/page";

const ALL = Object.fromEntries(REQUIRED_SETTINGS.map((s, i) => [s.name, s.name === "NEXT_PUBLIC_SITE_URL" ? "https://site.test" : `v${i}`]));
const live = (over: Record<string, string> = {}) => { for (const [k, v] of Object.entries({ ...ALL, VERCEL_ENV: "production", ...over })) vi.stubEnv(k, v); };
const post = (url: string, body: unknown, headers = {}) => new Request(`https://site.test${url}`, { method: "POST", body: JSON.stringify(body), headers });
const goodPrice = (cents: number, recurring: unknown = null) => ({ active: true, currency: "usd", unit_amount: cents, recurring });

beforeEach(() => {
  vi.stubGlobal("React", React);
  m.user = { id: "u1", email: "m@example.com" }; m.paid = true; m.rpc = {}; m.preview = null;
  for (const f of [m.report, m.price, m.create, m.construct, m.handled, m.otp]) f.mockReset();
  m.create.mockResolvedValue({ id: "cs", url: "https://checkout.test/cs" });
  m.handled.mockResolvedValue({ applied: true });
  m.otp.mockResolvedValue({ error: null });
});
afterEach(() => { vi.unstubAllEnvs(); vi.unstubAllGlobals(); });

describe("the settings list", () => {
  it("is satisfied by a full set and names what is missing, never a value", () => {
    expect(missingSettings(ALL)).toEqual([]);
    expect(missingSettings({ ...ALL, RESEND_API_KEY: "  ", STRIPE_WEBHOOK_SECRET: undefined }).map((s) => s.name)).toEqual(["STRIPE_WEBHOOK_SECRET", "RESEND_API_KEY"]);
  });
  it("covers every price the checkout can sell and every name in .env.example it depends on", () => {
    const names = REQUIRED_SETTINGS.map((s) => s.name);
    for (const k of Object.keys(PRICE_ENV)) expect(names).toContain(k);
    const example = readFileSync(join(process.cwd(), "../../.env.example"), "utf8");
    for (const n of names) expect(example).toMatch(new RegExp(`^${n}=`, "m"));
  });
  it("finds two products on one Stripe price", () => {
    expect(duplicatePriceSettings(ALL)).toEqual([]);
    expect(duplicatePriceSettings({ ...ALL, STRIPE_PRICE_REGULAR_MONTHLY: "same", STRIPE_PRICE_FOUNDING_MONTHLY: "same" })).toEqual([["STRIPE_PRICE_FOUNDING_MONTHLY", "STRIPE_PRICE_REGULAR_MONTHLY"]]);
  });
  it("closes checkout on the live site only", () => {
    expect(missingForCheckout({})).toEqual([]);
    expect(missingForCheckout({ VERCEL_ENV: "preview" })).toEqual([]);
    expect(missingForCheckout({ VERCEL_ENV: "production", STRIPE_SECRET_KEY: "x", SUPABASE_SERVICE_ROLE_KEY: "x" })).toEqual(["STRIPE_WEBHOOK_SECRET"]);
  });
});

describe("the site's own address", () => {
  it("is the configured one, then Vercel's, and never localhost on the live site", () => {
    expect(siteUrl({ NEXT_PUBLIC_SITE_URL: "https://a.test/" })).toBe("https://a.test");
    expect(siteUrl({})).toBe("http://localhost:3000");
    expect(siteUrl({ VERCEL_ENV: "production", VERCEL_PROJECT_PRODUCTION_URL: "b.test" })).toBe("https://b.test");
    expect(() => siteUrl({ VERCEL_ENV: "production" })).toThrow("NEXT_PUBLIC_SITE_URL");
    expect(() => siteUrl({ VERCEL_ENV: "production", NEXT_PUBLIC_SITE_URL: "not an address" })).toThrow("NEXT_PUBLIC_SITE_URL");
  });
  it("stops the login email instead of sending a localhost link", async () => {
    const { sendMagicLink } = await import("@/app/(auth)/login/actions");
    const form = new FormData(); form.set("email", "m@example.com");
    live({ NEXT_PUBLIC_SITE_URL: "", VERCEL_PROJECT_PRODUCTION_URL: "" });
    await expect(sendMagicLink(form)).rejects.toThrow(/REDIRECT \/login\?error=1/);
    expect(m.otp).not.toHaveBeenCalled();
    expect(m.report).toHaveBeenCalledWith(expect.any(Error), "login_link");
    live();
    await expect(sendMagicLink(form)).rejects.toThrow(/REDIRECT \/login\?sent=1/);
    expect(m.otp.mock.calls[0][0].options.emailRedirectTo).toMatch(/^https:\/\/site\.test\/auth\/callback/);
  });
});

describe("the rate-limit salt", () => {
  it("falls back to a real secret on the live site and never to the word in the source", () => {
    for (const k of ["RATE_LIMIT_SALT", "CRON_SECRET", "SUPABASE_SERVICE_ROLE_KEY", "VERCEL_ENV"]) vi.stubEnv(k, "");
    const known = subjectHash("1.2.3.4");
    vi.stubEnv("VERCEL_ENV", "production");
    expect(() => subjectHash("1.2.3.4")).toThrow("RATE_LIMIT_SALT");
    vi.stubEnv("SUPABASE_SERVICE_ROLE_KEY", "secret");
    expect(subjectHash("1.2.3.4")).not.toBe(known);
  });
});

describe("the webhook", () => {
  it("answers 500 and alerts when its secret is missing, so Stripe sends the event again", async () => {
    const { POST } = await import("@/app/api/stripe/webhook/route");
    vi.stubEnv("STRIPE_SECRET_KEY", "sk"); vi.stubEnv("STRIPE_WEBHOOK_SECRET", "");
    const res = await POST(post("/api/stripe/webhook", {}, { "stripe-signature": "t=1" }));
    expect(res.status).toBe(500);
    expect(m.construct).not.toHaveBeenCalled();
    expect(m.report).toHaveBeenCalledWith(expect.any(Error), "stripe_webhook");
  });
  it("still answers 400 to a bad signature", async () => {
    const { POST } = await import("@/app/api/stripe/webhook/route");
    vi.stubEnv("STRIPE_SECRET_KEY", "sk"); vi.stubEnv("STRIPE_WEBHOOK_SECRET", "whsec");
    m.construct.mockImplementation(() => { throw new Error("bad"); });
    expect((await POST(post("/api/stripe/webhook", {}, { "stripe-signature": "t=1" }))).status).toBe(400);
  });
});

describe("Stripe prices", () => {
  it("recognises a replaced price for its members, with the amount they pay, and never sells it", () => {
    vi.stubEnv("STRIPE_PRICE_FOUNDING_MONTHLY", "price_now"); vi.stubEnv("STRIPE_PRICE_FOUNDING_MONTHLY_PREVIOUS", "price_old:1900, price_older");
    expect(priceToPlan("price_now")).toEqual({ tier: "founding", period: "monthly", amountCents: 1700 });
    expect(priceToPlan("price_old")).toEqual({ tier: "founding", period: "monthly", amountCents: 1900 });
    expect(priceToPlan("price_older")).toEqual({ tier: "founding", period: "monthly", amountCents: 1700 });
    expect(priceToPlan("price_other")).toBeNull();
    expect(priceToPlan("")).toBeNull();
  });
  it("names what does not match the product", () => {
    const month = (n: number, interval = "month") => ({ interval, interval_count: n });
    const problem = (price: object, key: string) => priceProblem(price as never, PRICE_ENV[key]);
    expect(problem(goodPrice(1700, month(1)), "STRIPE_PRICE_FOUNDING_MONTHLY")).toBeNull();
    expect(problem(goodPrice(14700, month(1, "year")), "STRIPE_PRICE_FOUNDING_TWELVE_MONTH")).toBeNull();
    expect(problem(goodPrice(14700, month(12)), "STRIPE_PRICE_FOUNDING_TWELVE_MONTH")).toBeNull();
    expect(problem(goodPrice(49700), "STRIPE_PRICE_ADDON_SCRIPT_REVIEW")).toBeNull();
    expect(problem(goodPrice(9700, month(1)), "STRIPE_PRICE_FOUNDING_MONTHLY")).toMatch(/9700 cents, not 1700/);
    expect(problem(goodPrice(7700, month(1)), "STRIPE_PRICE_FOUNDING_SIX_MONTH")).toMatch(/every 6 months/);
    expect(problem(goodPrice(49700, month(1)), "STRIPE_PRICE_ADDON_SCRIPT_REVIEW")).toMatch(/single payment/);
    expect(problem({ ...goodPrice(1700, month(1)), active: false }, "STRIPE_PRICE_FOUNDING_MONTHLY")).toMatch(/archived/);
    expect(problem({ ...goodPrice(1700, month(1)), currency: "eur" }, "STRIPE_PRICE_FOUNDING_MONTHLY")).toMatch(/EUR/);
  });
  it("checks every price setting for the admin page", async () => {
    live({ STRIPE_PRICE_REGULAR_MONTHLY: "", STRIPE_PRICE_FOUNDING_MONTHLY: "gone", STRIPE_PRICE_FOUNDING_SIX_MONTH: "offline" });
    m.price.mockImplementation(async (id: string) => {
      if (id === "gone") throw Object.assign(new Error("no"), { code: "resource_missing" });
      if (id === "offline") throw new Error("network");
      return id === process.env.STRIPE_PRICE_FOUNDING_TWELVE_MONTH ? goodPrice(14700, { interval: "year", interval_count: 1 }) : goodPrice(49700);
    });
    expect(await priceSettingProblems()).toEqual([
      { name: "STRIPE_PRICE_FOUNDING_MONTHLY", problem: "is not a price in this Stripe account" },
      { name: "STRIPE_PRICE_FOUNDING_SIX_MONTH", problem: "could not be checked with Stripe just now" },
      { name: "STRIPE_PRICE_REGULAR_MONTHLY", problem: "is not set" },
    ]);
  });
});

describe("buying a review", () => {
  const buy = async (body: unknown = { kind: "script_review" }) => (await import("@/app/api/reviews/checkout/route")).POST(post("/api/reviews/checkout", body));
  it("sends the buyer back to Reviews, not to the account page", async () => {
    live({ STRIPE_PRICE_ADDON_SCRIPT_REVIEW: "price_ok" }); m.price.mockResolvedValue(goodPrice(49700));
    expect((await buy()).status).toBe(200);
    expect(m.create.mock.calls[0][0]).toMatchObject({ success_url: "https://site.test/reviews?bought=script_review", cancel_url: "https://site.test/reviews" });
  });
  it("opens no checkout for a price that charges something else", async () => {
    live({ STRIPE_PRICE_ADDON_SCRIPT_REVIEW: "price_wrong" }); m.price.mockResolvedValue(goodPrice(1700));
    const res = await buy();
    expect(res.status).toBe(500);
    expect((await res.json()).message).toMatch(/Nothing was charged/);
    expect(m.create).not.toHaveBeenCalled();
    expect(String(m.report.mock.calls[0][0])).toMatch(/STRIPE_PRICE_ADDON_SCRIPT_REVIEW charges 1700 cents/);
  });
  it("still opens one when Stripe cannot say what the price is", async () => {
    live({ STRIPE_PRICE_ADDON_SCRIPT_REVIEW: "price_unknown" }); m.price.mockRejectedValue(new Error("timeout"));
    expect((await buy()).status).toBe(200);
  });
  it("takes no payment the site could not record, and says so kindly", async () => {
    live({ STRIPE_WEBHOOK_SECRET: "" });
    const res = await buy();
    expect(res.status).toBe(503);
    expect((await res.json()).message).toMatch(/not available right now. Nothing was charged. Write to \S+@\S+/);
    expect(m.create).not.toHaveBeenCalled();
    const plan = await (await import("@/app/api/billing/checkout/route")).POST(post("/api/billing/checkout", { period: "monthly" }));
    expect(plan.status).toBe(503);
  });
  it("shows a member no setup instructions when Stripe is not set up", async () => {
    vi.stubEnv("STRIPE_SECRET_KEY", "");
    const res = await buy(); const body = await res.json();
    expect(res.status).toBe(503);
    expect(body.error).toBe("stripe_not_configured");
    expect(body.message).not.toMatch(/key|environment|configured|stripe/i);
  });
});

describe("the preview lock", () => {
  it("needs Vercel to say preview or development, and only the flag away from Vercel", () => {
    const on = { ENABLE_DEV_PREVIEW: "1" };
    expect(isPreviewEnabled({ ...on, VERCEL: "1", VERCEL_ENV: "preview" })).toBe(true);
    expect(isPreviewEnabled({ ...on, VERCEL: "1", VERCEL_ENV: "development" })).toBe(true);
    expect(isPreviewEnabled({ ...on })).toBe(true);
    expect(isPreviewEnabled({ ...on, VERCEL: "1" })).toBe(false);
    expect(isPreviewEnabled({ ...on, VERCEL: "1", VERCEL_ENV: "staging" })).toBe(false);
    expect(isPreviewEnabled({ ...on, VERCEL_ENV: "staging" })).toBe(false);
  });
});

describe("the page for matters that wait", () => {
  const html = async () => renderToStaticMarkup(await AttentionPage());
  it("lists settings, money and stopped work", async () => {
    live({ RESEND_API_KEY: "" });
    m.price.mockImplementation(async () => goodPrice(1));
    m.rpc = {
      admin_billing_open_items: { error: null, data: {
        unmatched_invoices: [{ id: "in_1", email: "a@x.test", status: "paid", amount_paid_cents: 1700, stripe_subscription_id: "sub_9", created_at: "2026-12-20T00:00:00Z" }],
        stuck_seat_holds: [{ user_id: "u", email: "b@x.test", checkout: "cs_9", since: "2026-12-20T00:00:00Z" }],
        owed_refunds: [{ id: "cs_8", email: "c@x.test", subscription_id: "sub_8", refund_status: "failed", reason: null, since: "2026-12-20T00:00:00Z" }] } },
      admin_workflow_health: { error: null, data: { reviews: { overdue: 2 }, organizer_requests: { count: 3, oldest: "2026-12-01T00:00:00Z" }, ai_refusals_7d: [{ action: "outline", code: "OUTPUT_REFUSED", times: 4, members: 2 }], failed_emails_7d: [{ template: "welcome", times: 5 }] } },
    };
    const page = await html();
    for (const text of ["RESEND_API_KEY", "No email is sent", "This price charges 1 cents, not 1700.", "in_1", "sub_9", "cs_9", "sub_8", "oldest from 1 Dec 2026", "Outline draft", "OUTPUT REFUSED", "welcome"]) expect(page).toContain(text);
    expect(page).not.toContain("https://site.test");
  });
  it("says so when nothing waits, and shows a preview none of this server's settings", async () => {
    m.preview = "admin"; vi.stubEnv("STRIPE_SECRET_KEY", "sk");
    const page = await html();
    expect(page).toContain("Nothing is waiting.");
    expect(page).toContain("A preview does not show this site&#x27;s settings.");
    expect(m.price).not.toHaveBeenCalled();
  });
  it("shows an error, not an empty page, when the database does not answer", async () => {
    m.rpc = { admin_workflow_health: { data: null, error: { message: "down" } } };
    expect(await html()).toContain("Could not load this page.");
  });
});

describe("the design tokens", () => {
  it("keep the self-hosted fonts when the stylesheet is generated again", () => {
    // Fails when apps/web/app/styles/tokens.css is not what tokens.json produces.
    execFileSync("node", [join(process.cwd(), "../../packages/ui/scripts/build-tokens.mjs"), "--check"], { stdio: "pipe" });
    const css = readFileSync(join(process.cwd(), "app/styles/tokens.css"), "utf8");
    const fonts = readFileSync(join(process.cwd(), "app/fonts.ts"), "utf8");
    const variables = [...fonts.matchAll(/variable: "(--font-face-[\w-]+)"/g)].map((x) => x[1]);
    expect(variables).toHaveLength(4);
    for (const v of variables) expect(css).toContain(`var(${v})`);
  });
  it("draw card edges that can be seen", () => {
    execFileSync("node", [join(process.cwd(), "../../packages/ui/scripts/check-contrast.mjs")], { stdio: "pipe" });
    expect(tokens.dark["border-subtle"]).not.toBe(tokens.dark.border);
  });
  it("let a long button label wrap: a minimum height, never a fixed one", () => {
    for (const size of ["sm", "md", "lg"] as const) {
      const cls = /class="([^"]*)"/.exec(renderToStaticMarkup(React.createElement(Button, { size }, "Continue to Step 2: Share your background")))![1].split(" ");
      expect(cls.some((c) => /^min-h-/.test(c)) && cls.some((c) => /^py-/.test(c))).toBe(true);
      expect(cls.filter((c) => /^h-/.test(c))).toEqual([]);
    }
  });
});
