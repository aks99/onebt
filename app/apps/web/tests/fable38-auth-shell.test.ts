import { existsSync, readFileSync, statSync } from "node:fs";
import { resolve } from "node:path";
import { beforeEach, describe, expect, it, vi } from "vitest";

const hoisted = vi.hoisted(() => ({
  afterFns: [] as Array<() => unknown>,
  verifyOtp: vi.fn(),
  exchange: vi.fn(),
  getUser: vi.fn(),
  tables: {} as Record<string, unknown>,
  limitOk: { current: true },
  limitCalls: [] as string[],
  redirectTo: { current: "" },
  cookieStore: new Map<string, string>(),
  setCookies: [] as Array<[string, string]>,
}));

vi.mock("next/server", async (orig) => ({ ...(await orig<typeof import("next/server")>()), after: (fn: () => unknown) => { hoisted.afterFns.push(fn); } }));
vi.mock("@/lib/supabase/admin", () => ({ supabaseAdmin: () => ({ from: () => ({ select: () => ({ eq: () => ({ maybeSingle: async () => ({ data: null }) }) }) }) }) }));
vi.mock("@/lib/email/notify", () => ({ notifyMember: vi.fn(async () => ({ sent: false })) }));
vi.mock("@/lib/analytics/server", () => ({ track: vi.fn() }));
vi.mock("@/lib/preview/server", () => ({ activePreviewRole: async () => null }));
vi.mock("@/lib/security/rateLimit", async (orig) => ({
  ...(await orig<typeof import("@/lib/security/rateLimit")>()),
  underLimit: async (_db: unknown, bucket: string) => { hoisted.limitCalls.push(bucket); return hoisted.limitOk.current; },
}));
vi.mock("next/navigation", () => ({ redirect: (to: string) => { hoisted.redirectTo.current = to; throw new Error("NEXT_REDIRECT"); } }));
vi.mock("next/headers", () => ({
  cookies: async () => ({
    get: (n: string) => (hoisted.cookieStore.has(n) ? { value: hoisted.cookieStore.get(n) } : undefined),
    getAll: () => [...hoisted.cookieStore.keys()].map((name) => ({ name })),
    set: (n: string, v: string) => { hoisted.setCookies.push([n, v]); },
  }),
  headers: async () => new Headers({ "x-forwarded-for": "203.0.113.9" }),
}));

function client() {
  const query = (table: string) => ({ select: () => ({ eq: () => ({ maybeSingle: async () => ({ data: hoisted.tables[table] ?? null }) }) }) });
  return { auth: { verifyOtp: hoisted.verifyOtp, exchangeCodeForSession: hoisted.exchange, getUser: hoisted.getUser }, from: query };
}
vi.mock("@/lib/supabase/server", () => ({ supabaseServer: async () => client() }));

import { NextRequest } from "next/server";
import { GET as callbackGet } from "@/app/auth/callback/route";
import { GET as confirmGet, POST as confirmPost } from "@/app/auth/confirm/route";
import { verifyLoginCode } from "@/app/(auth)/login/actions";
import { newAccountLanding } from "@/lib/auth/afterLogin";
import { loginCode, loginOtpType, loginTokenHash } from "@/lib/auth/otp";
import { MEMBER_SECTIONS, isMemberPath, isNoTalkExempt } from "@/lib/routes/member";

const ROOT = resolve(__dirname, "..");
const read = (f: string) => readFileSync(resolve(ROOT, f), "utf8");
const ORIGIN = "https://obt.example";
const TOKEN = "pkce_0123456789abcdef";

beforeEach(() => {
  hoisted.afterFns.length = 0;
  hoisted.verifyOtp.mockReset().mockResolvedValue({ error: null });
  hoisted.exchange.mockReset().mockResolvedValue({ error: null });
  hoisted.getUser.mockReset().mockResolvedValue({ data: { user: { id: "u1" } } });
  hoisted.tables = {};
  hoisted.limitOk.current = true;
  hoisted.limitCalls.length = 0;
  hoisted.redirectTo.current = "";
  hoisted.cookieStore.clear();
  hoisted.setCookies.length = 0;
  process.env.NEXT_PUBLIC_SITE_URL = ORIGIN;
});

const post = (fields: Record<string, string>, origin: string | null = ORIGIN) => {
  const body = new URLSearchParams(fields);
  return confirmPost(new NextRequest(`${ORIGIN}/auth/confirm`, { method: "POST", body, headers: { "content-type": "application/x-www-form-urlencoded", ...(origin ? { origin } : {}) } }));
};

describe("P1-H2: /auth/confirm", () => {
  it("a GET shows a Log in button and never spends the token", async () => {
    const res = await confirmGet(new NextRequest(`${ORIGIN}/auth/confirm?token_hash=${TOKEN}&type=email&next=%2Ffind%2Fevents`));
    expect(hoisted.verifyOtp).not.toHaveBeenCalled();
    expect(hoisted.exchange).not.toHaveBeenCalled();
    expect(res.status).toBe(200);
    const html = await res.text();
    expect(html).toContain('method="post"');
    expect(html).toContain(`name="token_hash" value="${TOKEN}"`);
    expect(html).toContain('name="next" value="/find/events"');
    expect(html).toContain(">Log in<");
    expect(html).not.toContain("<script");
  });

  it("the page is never stored and its address goes to nobody, but the button's Origin still does", async () => {
    const res = await confirmGet(new NextRequest(`${ORIGIN}/auth/confirm?token_hash=${TOKEN}&type=email`));
    expect(res.headers.get("cache-control")).toContain("no-store");
    // Not "no-referrer": browsers then send "Origin: null" with the form and the POST would refuse every real press.
    expect(res.headers.get("referrer-policy")).toBe("strict-origin");
    expect(res.headers.get("x-robots-tag")).toContain("noindex");
    expect(res.headers.get("content-security-policy")).toContain("frame-ancestors 'none'");
    expect(await res.text()).toContain('name="referrer" content="strict-origin"');
  });

  it("escapes what it puts in the page and refuses odd token text", async () => {
    const res = await confirmGet(new NextRequest(`${ORIGIN}/auth/confirm?token_hash=${encodeURIComponent('"><img src=x>')}&type=email`));
    expect(res.status).toBe(303);
    expect(res.headers.get("location")).toContain("/login?error=expired");
  });

  it("a GET with a missing or refused type goes to login and spends nothing", async () => {
    for (const q of ["token_hash=" + TOKEN, `token_hash=${TOKEN}&type=recovery`, `token_hash=${TOKEN}&type=invite`, `token_hash=${TOKEN}&type=email_change`]) {
      const res = await confirmGet(new NextRequest(`${ORIGIN}/auth/confirm?${q}`));
      expect(res.status).toBe(303);
    }
    expect(hoisted.verifyOtp).not.toHaveBeenCalled();
  });

  it("the press verifies the token hash with no cookie from the asking browser and goes on with 303", async () => {
    hoisted.tables.profiles = { expectation_acknowledged_at: "2026-01-01T00:00:00Z" };
    const res = await post({ token_hash: TOKEN, type: "magiclink", next: "/find/events" });
    expect(hoisted.verifyOtp).toHaveBeenCalledWith({ token_hash: TOKEN, type: "magiclink" });
    expect(res.status).toBe(303);
    expect(res.headers.get("location")).toBe(`${ORIGIN}/find/events`);
  });

  it("allows email, magiclink and signup and refuses every other type", async () => {
    for (const type of ["email", "magiclink", "signup"]) { expect(loginOtpType(type)).toBe(type); }
    for (const type of ["recovery", "invite", "email_change", "sms", "", "EMAIL", undefined, ["email"]]) expect(loginOtpType(type)).toBeNull();
    const res = await post({ token_hash: TOKEN, type: "recovery" });
    expect(hoisted.verifyOtp).not.toHaveBeenCalled();
    expect(res.headers.get("location")).toContain("/login?error=expired");
  });

  it("refuses a press that did not come from this site (login CSRF)", async () => {
    for (const origin of ["https://evil.example", null, "null"]) {
      const res = await post({ token_hash: TOKEN, type: "email", next: "/today" }, origin);
      expect(res.status).toBe(403);
    }
    expect(hoisted.verifyOtp).not.toHaveBeenCalled();
  });

  it("a failed check returns to login with the next path kept", async () => {
    hoisted.verifyOtp.mockResolvedValue({ error: { message: "Token has expired or is invalid" } });
    const res = await post({ token_hash: TOKEN, type: "email", next: "/pricing" });
    const to = new URL(res.headers.get("location")!);
    expect(to.pathname).toBe("/login");
    expect(to.searchParams.get("error")).toBe("expired");
    expect(to.searchParams.get("next")).toBe("/pricing");
  });

  it("an unsafe next path falls back to the default", async () => {
    hoisted.tables.profiles = { expectation_acknowledged_at: "x" };
    for (const next of ["//evil.example", "https://evil.example", "/\\evil"]) {
      const res = await post({ token_hash: TOKEN, type: "email", next });
      expect(res.headers.get("location")).toBe(`${ORIGIN}/today`);
    }
  });

  it("does the same after-login work as the callback: new accounts to onboarding, welcome mail, staff, pricing", async () => {
    const confirm = async () => (await post({ token_hash: TOKEN, type: "email", next: "/today" })).headers.get("location");
    const callback = async () => (await callbackGet(new NextRequest(`${ORIGIN}/auth/callback?code=abc&next=%2Ftoday`))).headers.get("location");
    for (const go of [confirm, callback]) {
      hoisted.afterFns.length = 0;
      hoisted.tables = {};
      expect(await go()).toBe(`${ORIGIN}/onboarding`);
      expect(hoisted.afterFns.length).toBe(1);   // the welcome email, once the response is sent
      hoisted.tables = { profiles: { expectation_acknowledged_at: "x" } };
      hoisted.afterFns.length = 0;
      expect(await go()).toBe(`${ORIGIN}/today`);
      expect(hoisted.afterFns.length).toBe(0);
      hoisted.tables = { user_roles: { role: "admin", access: "active" } };
      expect(await go()).toBe(`${ORIGIN}/admin`);
    }
  });
});

describe("P1-H2: the callback", () => {
  it("still exchanges a code", async () => {
    hoisted.tables.profiles = { expectation_acknowledged_at: "x" };
    const res = await callbackGet(new NextRequest(`${ORIGIN}/auth/callback?code=abc&next=%2Fjourney`));
    expect(hoisted.exchange).toHaveBeenCalledWith("abc");
    expect(res.headers.get("location")).toBe(`${ORIGIN}/journey`);
  });
  it("hands a token_hash link to /auth/confirm without spending it", async () => {
    const res = await callbackGet(new NextRequest(`${ORIGIN}/auth/callback?next=%2Fpricing&token_hash=${TOKEN}&type=email`));
    expect(hoisted.verifyOtp).not.toHaveBeenCalled();
    const to = new URL(res.headers.get("location")!);
    expect(to.pathname).toBe("/auth/confirm");
    expect(to.searchParams.get("token_hash")).toBe(TOKEN);
    expect(to.searchParams.get("next")).toBe("/pricing");
    expect(to.searchParams.get("type")).toBe("email");
  });
  it("a failed exchange returns to login and keeps next", async () => {
    hoisted.exchange.mockResolvedValue({ error: { message: "bad" } });
    const to = new URL((await callbackGet(new NextRequest(`${ORIGIN}/auth/callback?code=abc&next=%2Ffind%2Fevents`))).headers.get("location")!);
    expect(to.searchParams.get("error")).toBe("expired");
    expect(to.searchParams.get("next")).toBe("/find/events");
  });
});

describe("P1-M3: new accounts and next=/pricing", () => {
  it("honours /pricing (with its query) only; everything else goes to onboarding", () => {
    expect(newAccountLanding("/pricing")).toBe("/pricing");
    expect(newAccountLanding("/pricing?canceled=1")).toBe("/pricing?canceled=1");
    for (const next of ["/today", "/pricingx", "/pricing/x", "/me/plan", "/find/events"]) expect(newAccountLanding(next)).toBe("/onboarding");
  });
  it("a new account that came from pricing lands on pricing through both routes", async () => {
    const viaConfirm = await post({ token_hash: TOKEN, type: "email", next: "/pricing" });
    expect(viaConfirm.headers.get("location")).toBe(`${ORIGIN}/pricing`);
    const viaCallback = await callbackGet(new NextRequest(`${ORIGIN}/auth/callback?code=abc&next=%2Fpricing`));
    expect(viaCallback.headers.get("location")).toBe(`${ORIGIN}/pricing`);
  });
  it("exempts /me from the no-talk redirect, and nothing else", () => {
    expect(isNoTalkExempt("/me/plan")).toBe(true);
    expect(isNoTalkExempt("/me")).toBe(true);
    for (const p of ["/meet", "/today", "/me2", "/journey"]) expect(isNoTalkExempt(p)).toBe(false);
    const layout = read("app/(app)/layout.tsx");
    expect(layout).toMatch(/!talk && !staff && !isNoTalkExempt\(here\)/);
  });
  it("onboarding has a way out to My account", () => {
    expect(read("app/onboarding/page.tsx")).toContain('href="/me/plan"');
  });
});

describe("P1-H2: typed code", () => {
  it("accepts 6 to 10 digits and ignores spaces and dashes", () => {
    for (const ok of ["123456", "1234567890", "123 456", "123-456"]) expect(loginCode(ok)).toMatch(/^\d{6,10}$/);
    for (const bad of ["12345", "12345678901", "12a456", "", undefined, 123456]) expect(loginCode(bad)).toBe("");
  });
  it("token hashes are one plain run of characters", () => {
    expect(loginTokenHash(TOKEN)).toBe(TOKEN);
    for (const bad of ["short", "a b c d e f g h", "x".repeat(300), undefined]) expect(loginTokenHash(bad)).toBe("");
  });
  const form = (f: Record<string, string>) => { const d = new FormData(); for (const [k, v] of Object.entries(f)) d.set(k, v); return d; };
  const run = async (f: Record<string, string>) => { try { await verifyLoginCode(form(f)); } catch { /* the redirect */ } return hoisted.redirectTo.current; };

  it("verifies with the pending address and goes on", async () => {
    hoisted.cookieStore.set("obt_login_email_abcdefgh12345678", "me@example.com");
    hoisted.tables.profiles = { expectation_acknowledged_at: "x" };
    expect(await run({ code: "123 456", p: "abcdefgh12345678", next: "/find/events" })).toBe("/find/events");
    expect(hoisted.verifyOtp).toHaveBeenCalledWith({ email: "me@example.com", token: "123456", type: "email" });
    expect(hoisted.limitCalls).toEqual(["login_code", "login_code:ip"]);
  });
  it("is refused when rate limited, and the code is not tried", async () => {
    hoisted.limitOk.current = false;
    hoisted.cookieStore.set("obt_login_email_abcdefgh12345678", "me@example.com");
    const to = await run({ code: "123456", p: "abcdefgh12345678", next: "/pricing" });
    expect(to).toContain("error=codelimit");
    expect(to).toContain("next=%2Fpricing");
    expect(hoisted.verifyOtp).not.toHaveBeenCalled();
  });
  it("a wrong or malformed code returns to the same screen with next kept", async () => {
    hoisted.cookieStore.set("obt_login_email_abcdefgh12345678", "me@example.com");
    hoisted.verifyOtp.mockResolvedValue({ error: { message: "bad" } });
    const to = await run({ code: "123456", p: "abcdefgh12345678", next: "/pricing" });
    expect(to).toMatch(/error=code(&|$)/);
    expect(to).toContain("sent=1");
    expect(to).toContain("next=%2Fpricing");
    expect(await run({ code: "12", p: "abcdefgh12345678" })).toContain("error=code");
  });
  it("uses a typed address when this browser holds none", async () => {
    hoisted.tables.profiles = { expectation_acknowledged_at: "x" };
    await run({ code: "654321", email: " Me@Example.com " });
    expect(hoisted.verifyOtp).toHaveBeenCalledWith({ email: "me@example.com", token: "654321", type: "email" });
  });
  it("the check your email screen words the code line so it is true before the template changes", () => {
    const page = read("app/(auth)/login/page.tsx");
    expect(page).toContain("If your email shows a code, type it here");
    expect(page).toContain('autoComplete="one-time-code"');
    expect(page).not.toMatch(/The email contains a code|we sent you a code/i);
  });
  it("the login error does not blame the link's age alone", () => {
    const page = read("app/(auth)/login/page.tsx");
    expect(page).not.toContain("That link has expired or was already used");
    expect(page).toContain("different device or browser");
  });
  it("keeps next in emailRedirectTo and the resend path", () => {
    const actions = read("app/(auth)/login/actions.ts");
    expect(actions).toMatch(/emailRedirectTo: `\$\{site\}\/auth\/callback\?next=\$\{encodeURIComponent\(next \|\| "\/today"\)\}`/);
  });
  it("the limiter rule exists and the route stays public in the middleware", () => {
    expect(read("lib/security/rateLimit.ts")).toContain("loginCodePerEmail");
    expect(isMemberPath("/auth/confirm")).toBe(false);
    expect(isMemberPath("/auth/callback")).toBe(false);
    expect(isMemberPath("/login")).toBe(false);
  });
});

describe("P1-L8: one list, one rule", () => {
  it("matches the section or a slash below it, never a longer word", () => {
    for (const p of MEMBER_SECTIONS) { expect(isMemberPath(p)).toBe(true); expect(isMemberPath(p + "/x")).toBe(true); }
    for (const p of ["/meet", "/findings", "/writer", "/todayx", "/reviewsx", "/medal", "/administrator", "/curated", "/onboardingx", "/"]) expect(isMemberPath(p)).toBe(false);
  });
  it("the middleware and the layout both use it and carry no list of their own", () => {
    for (const f of ["middleware.ts", "app/(app)/layout.tsx"]) {
      const src = read(f);
      expect(src).toContain('from "@/lib/routes/member"');
      expect(src).toContain("isMemberPath(");
      expect(src).not.toMatch(/memberPrefixes|MEMBER_SECTIONS/);
      expect(src).not.toMatch(/\.startsWith\(p\)/);
    }
  });
});

describe("P1-L5: self-hosted brand fonts", () => {
  const files = ["inter", "newsreader", "fraunces", "geist-mono"];
  it("commits a woff2 and a licence for each face, small enough", () => {
    for (const f of files) {
      const font = resolve(ROOT, `app/fonts/${f}-latin-wght-normal.woff2`);
      expect(existsSync(font)).toBe(true);
      expect(statSync(font).size).toBeLessThan(80_000);
      expect(read(`app/fonts/LICENSE-${f}.txt`)).toContain("SIL OPEN FONT LICENSE Version 1.1");
    }
  });
  it("loads them with next/font/local (no network) and no Google fetch", () => {
    const fonts = read("app/fonts.ts");
    expect(fonts).toContain('from "next/font/local"');
    expect(fonts).not.toMatch(/next\/font\/google|fonts\.googleapis/);
    expect(fonts.match(/^\s+display: "swap",/gm)?.length).toBe(4);
    expect(fonts.match(/^\s+preload: true,/gm)?.length).toBe(2);   // Inter and the heading face only
    expect(fonts).toMatch(/inter = localFont[\s\S]*?preload: true[\s\S]*?export const fraunces[\s\S]*?preload: true/);
    for (const v of ["inter", "fraunces", "newsreader", "geist-mono"]) expect(fonts).toContain(`--font-face-${v}`);
  });
  it("puts the variable classes on <html> and the tokens read the same variables, with fallbacks", () => {
    expect(read("app/layout.tsx")).toMatch(/<html lang="en" className=\{`dark \$\{FONT_VARIABLE_CLASSES\}`\}/);
    const tokens = read("app/styles/tokens.css");
    expect(tokens).toMatch(/--font-ui: var\(--font-face-inter\),[^;]*system-ui, sans-serif;/);
    expect(tokens).toMatch(/--font-editorial: var\(--font-face-newsreader\),[^;]*serif;/);
    expect(tokens).toMatch(/--font-display: var\(--font-face-fraunces\),[^;]*serif;/);
    expect(tokens).toMatch(/--font-mono: var\(--font-face-geist-mono\),[^;]*monospace;/);
  });
});

describe("P1-L6: landing and pricing links scale with the text size", () => {
  it("uses text-base, which is 1rem in this Tailwind theme, and no px text sizes", () => {
    for (const f of ["app/page.tsx", "app/pricing/page.tsx"]) {
      expect(read(f)).not.toMatch(/text-\[\d+px\]/);
      expect(read(f)).toContain("text-base");
    }
    const theme = readFileSync(resolve(ROOT, "../../node_modules/.pnpm/tailwindcss@4.1.11/node_modules/tailwindcss/theme.css"), "utf8");
    expect(theme).toContain("--text-base: 1rem;");
    expect(read("app/styles/globals.css")).not.toMatch(/--text-base/);
  });
});
