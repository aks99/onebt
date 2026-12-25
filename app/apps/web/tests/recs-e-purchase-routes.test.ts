import { beforeEach, describe, expect, it, vi } from "vitest";

// The routes in the pre-onboarding purchase journey: a person who chose a plan, logged in by the emailed link (two
// kinds) or by the typed code, and may have been logged out or cancelled on the way. Each goes back to where it
// started, with the plan kept. Fakes only.

const hoisted = vi.hoisted(() => ({
  verifyOtp: vi.fn(), exchange: vi.fn(), getUser: vi.fn(), tables: {} as Record<string, unknown>, redirectTo: { current: "" }, cookieStore: new Map<string, string>(),
}));
vi.mock("next/server", async (orig) => ({ ...(await orig<typeof import("next/server")>()), after: () => undefined }));
vi.mock("@/lib/supabase/admin", () => ({ supabaseAdmin: () => ({ from: () => ({ select: () => ({ eq: () => ({ maybeSingle: async () => ({ data: null }) }) }) }) }) }));
vi.mock("@/lib/email/notify", () => ({ notifyMember: vi.fn(async () => ({ sent: false })) }));
vi.mock("@/lib/analytics/server", () => ({ track: vi.fn() }));
vi.mock("@/lib/preview/server", () => ({ activePreviewRole: async () => null }));
vi.mock("@/lib/security/rateLimit", async (orig) => ({ ...(await orig<typeof import("@/lib/security/rateLimit")>()), underLimit: async () => true }));
vi.mock("next/navigation", () => ({ redirect: (to: string) => { hoisted.redirectTo.current = to; throw new Error("NEXT_REDIRECT"); } }));
vi.mock("next/headers", () => ({
  cookies: async () => ({ get: (n: string) => (hoisted.cookieStore.has(n) ? { value: hoisted.cookieStore.get(n) } : undefined), getAll: () => [], set: () => undefined }),
  headers: async () => new Headers({ "x-forwarded-for": "203.0.113.9" }),
}));
vi.mock("@/lib/supabase/server", () => ({
  supabaseServer: async () => ({
    auth: { verifyOtp: hoisted.verifyOtp, exchangeCodeForSession: hoisted.exchange, getUser: hoisted.getUser },
    from: (table: string) => ({ select: () => ({ eq: () => ({ maybeSingle: async () => ({ data: hoisted.tables[table] ?? null }) }) }) }),
  }),
}));

import { NextRequest } from "next/server";
import { GET as callbackGet } from "@/app/auth/callback/route";
import { POST as confirmPost } from "@/app/auth/confirm/route";
import { verifyLoginCode } from "@/app/(auth)/login/actions";

const ORIGIN = "https://obt.example";
const PLAN = "/pricing?plan=six_month";
const TOKEN = "pkce_0123456789abcdef";
beforeEach(() => {
  hoisted.verifyOtp.mockReset().mockResolvedValue({ error: null });
  hoisted.exchange.mockReset().mockResolvedValue({ error: null });
  hoisted.getUser.mockReset().mockResolvedValue({ data: { user: { id: "u1" } } });
  hoisted.tables = {}; hoisted.redirectTo.current = ""; hoisted.cookieStore.clear();
  process.env.NEXT_PUBLIC_SITE_URL = ORIGIN;
});

const viaCallback = (next: string) => callbackGet(new NextRequest(`${ORIGIN}/auth/callback?code=abc&next=${encodeURIComponent(next)}`));
const viaConfirm = (next: string) => confirmPost(new NextRequest(`${ORIGIN}/auth/confirm`, { method: "POST", body: new URLSearchParams({ token_hash: TOKEN, type: "email", next }), headers: { "content-type": "application/x-www-form-urlencoded", origin: ORIGIN } }));
const viaCode = async (next: string, extra: Record<string, string> = {}) => {
  hoisted.cookieStore.set("obt_login_email_abcdefgh12345678", "me@example.com");
  const d = new FormData(); for (const [k, v] of Object.entries({ code: "123456", p: "abcdefgh12345678", next, ...extra })) d.set(k, v);
  try { await verifyLoginCode(d); } catch { /* the redirect */ }
  return hoisted.redirectTo.current;
};

describe("both login methods keep the chosen plan", () => {
  it("a new account that chose a plan lands back on pricing with it, by link, by the same-browser link and by typed code", async () => {
    expect((await viaCallback(PLAN)).headers.get("location")).toBe(`${ORIGIN}${PLAN}`);
    expect((await viaConfirm(PLAN)).headers.get("location")).toBe(`${ORIGIN}${PLAN}`);
    expect(await viaCode(PLAN)).toBe(PLAN);
  });

  it("someone who has onboarded before goes to the same page", async () => {
    hoisted.tables.profiles = { expectation_acknowledged_at: "2026-01-01" };
    expect((await viaCallback(PLAN)).headers.get("location")).toBe(`${ORIGIN}${PLAN}`);
    expect(await viaCode(PLAN)).toBe(PLAN);
  });

  it("a new account is not sent past onboarding to any other page by a crafted link", async () => {
    expect((await viaCallback("/today")).headers.get("location")).toBe(`${ORIGIN}/onboarding`);
    expect((await viaConfirm("/find/events?plan=six_month")).headers.get("location")).toBe(`${ORIGIN}/onboarding`);
  });
});

describe("a session that ran out on the way", () => {
  it("an expired emailed link goes back to login and keeps the plan to come back to", async () => {
    hoisted.exchange.mockResolvedValue({ error: { message: "expired" } });
    const loc = new URL((await viaCallback(PLAN)).headers.get("location")!);
    expect(loc.pathname).toBe("/login");
    expect(loc.searchParams.get("error")).toBe("expired");
    expect(loc.searchParams.get("next")).toBe(PLAN);
  });

  it("a wrong typed code returns to the code screen with the plan kept", async () => {
    hoisted.verifyOtp.mockResolvedValue({ error: { message: "bad" } });
    const to = await viaCode(PLAN);
    expect(to).toContain("error=code");
    expect(decodeURIComponent(to)).toContain(`next=${PLAN}`);
  });

  it("the return from a finished payment, with the session gone, still lands on the purchase confirmation", async () => {
    expect(await viaCode("/me/plan?purchased=1")).toBe("/me/plan?purchased=1");
    expect(await viaCode("/me/plan?other=1")).toBe("/onboarding");
  });

  it("the return from a cancelled checkout lands on pricing, not on onboarding", async () => {
    expect((await viaCallback("/pricing?canceled=1")).headers.get("location")).toBe(`${ORIGIN}/pricing?canceled=1`);
    expect(await viaCode("/pricing?canceled=1")).toBe("/pricing?canceled=1");
  });
});
