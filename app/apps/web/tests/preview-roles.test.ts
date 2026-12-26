import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import React from "react";
import { existsSync, readFileSync, readdirSync, statSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { NextRequest } from "next/server";

// No-login preview roles (?a=admin, ?a=trial, ?a=paid, ?a=off). These tests hold the security gate shut: with
// ENABLE_DEV_PREVIEW off, or on a production deployment, the parameter, the cookie and the internal header do
// nothing at all, and normal authentication runs as it always has.

// The request the server code sees. Each test sets the headers it wants.
const request = vi.hoisted(() => ({ headers: {} as Record<string, string> }));
vi.mock("next/headers", () => ({
  headers: async () => new Headers(request.headers),
  cookies: async () => ({ getAll: () => [], get: () => undefined, set: vi.fn(), delete: vi.fn() }),
}));
vi.mock("next/navigation", () => ({
  redirect: (to: string) => { throw new Error(`REDIRECT ${to}`); },
  notFound: () => { throw new Error("NOT_FOUND"); },
}));
vi.mock("next/cache", () => ({ revalidatePath: vi.fn() }));
vi.mock("next/server", async (importOriginal) => ({ ...(await importOriginal<typeof import("next/server")>()), after: (fn: () => unknown) => { void fn(); } }));

// The real Supabase clients. A signed-out visitor: no user. Tests count how often each is built.
const realClient = vi.hoisted(() => ({
  built: 0,
  make: () => ({ auth: { getUser: async () => ({ data: { user: null } }) }, from: () => ({ select: () => ({ eq: () => ({ maybeSingle: async () => ({ data: null }) }) }) }) }),
}));
vi.mock("@supabase/ssr", () => ({ createServerClient: vi.fn(() => { realClient.built++; return realClient.make(); }) }));
const serviceRole = vi.hoisted(() => ({ built: 0 }));
vi.mock("@/lib/supabase/admin", () => ({ supabaseAdmin: vi.fn(() => { serviceRole.built++; throw new Error("service role client must not be built here"); }) }));

import { middleware } from "@/middleware";
import {
  PREVIEW_API_READS, PREVIEW_API_READ_PREFIXES, PREVIEW_COOKIE, PREVIEW_COOKIE_MAX_AGE, PREVIEW_HEADER, PREVIEW_ROLES, isNormalAuthPath, isPreviewBlockedRequest,
  isPreviewEnabled, isPreviewReadableApi, isPreviewUserId, parsePreviewRole, previewAppliesTo, resolvePreview, type PreviewRole,
} from "@/lib/preview/gate";
import { PREVIEW_IDS, previewDataset, previewProfile, previewUser } from "@/lib/preview/data";
import { previewClient } from "@/lib/preview/client";
import { activePreviewRole, orPreview, previewSupabase } from "@/lib/preview/server";
import { currentUser, supabaseServer } from "@/lib/supabase/server";
import { supabaseAdmin } from "@/lib/supabase/admin";
import { assertAdmin, currentRole, requireAdmin, requireCurator } from "@/lib/roles";
import { currentTalk, loadJourneyState } from "@/lib/talks";
import { readAllowances } from "@/lib/allowances";
import { loadDeliver } from "@/lib/deliver/load";
import { loadFinder } from "@/lib/catalogue/load";
import { PREVIEW_AI_MESSAGE, runActionForUser } from "@/lib/ai/server";
import { PreviewBanner } from "@/components/preview/PreviewBanner";

const read = (rel: string) => readFileSync(fileURLToPath(new URL(`../${rel}`, import.meta.url)), "utf8");
/** Every file under a directory of the web app, as paths relative to the app. */
function filesUnder(rel: string): string[] {
  const abs = fileURLToPath(new URL(`../${rel}`, import.meta.url));
  return readdirSync(abs).flatMap((name) => (statSync(`${abs}/${name}`).isDirectory() ? filesUnder(`${rel}/${name}`) : [`${rel}/${name}`]));
}
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;

function env(flag: string | undefined, vercel: string | undefined) {
  // undefined removes the variable, so "unset" here really is unset.
  vi.stubEnv("ENABLE_DEV_PREVIEW", flag);
  vi.stubEnv("VERCEL_ENV", vercel);
}
const previewOn = () => env("1", "preview");

// Every way the gate can be closed.
const CLOSED: [string, string | undefined, string | undefined][] = [
  ["the flag is unset", undefined, "preview"],
  ["the flag is 0", "0", "preview"],
  ["the flag is false", "false", "preview"],
  ["the flag is an unknown word", "yes", "preview"],
  ["production, flag 1", "1", "production"],
  ["production, flag true", "true", "production"],
  ["production, flag unset", undefined, "production"],
];

function req(path: string, init: { cookie?: string; headers?: Record<string, string>; method?: string } = {}) {
  const headers: Record<string, string> = { ...(init.headers ?? {}) };
  if (init.cookie) headers.cookie = init.cookie;
  return new NextRequest(`http://localhost${path}`, { headers, method: init.method ?? "GET" });
}
/** The value of a request header as the middleware forwards it to the page, or null when it is not forwarded. */
function forwarded(res: Response, name: string): string | null {
  const names = (res.headers.get("x-middleware-override-headers") ?? "").split(",").map((n) => n.trim());
  return names.includes(name) ? res.headers.get(`x-middleware-request-${name}`) : null;
}
const previewCookie = (res: Response) => (res as unknown as { cookies: { get: (n: string) => { value: string; maxAge?: number; httpOnly?: boolean; sameSite?: string; path?: string } | undefined } }).cookies.get(PREVIEW_COOKIE);
const isLoginRedirect = (res: Response) => res.status === 307 && new URL(res.headers.get("location") ?? "http://x/").pathname === "/login";

beforeEach(() => { request.headers = {}; realClient.built = 0; serviceRole.built = 0; vi.stubGlobal("React", React); });
afterEach(() => { vi.unstubAllEnvs(); vi.unstubAllGlobals(); });

describe("the security gate", () => {
  it("is open only when ENABLE_DEV_PREVIEW is 1 or true and VERCEL_ENV is not production", () => {
    expect(isPreviewEnabled({ ENABLE_DEV_PREVIEW: "1", VERCEL_ENV: "preview" })).toBe(true);
    expect(isPreviewEnabled({ ENABLE_DEV_PREVIEW: "true", VERCEL_ENV: "development" })).toBe(true);
    expect(isPreviewEnabled({ ENABLE_DEV_PREVIEW: "1", VERCEL_ENV: undefined })).toBe(true);
    expect(isPreviewEnabled({ ENABLE_DEV_PREVIEW: "1", VERCEL_ENV: "production" })).toBe(false);
    expect(isPreviewEnabled({ ENABLE_DEV_PREVIEW: "true", VERCEL_ENV: "production" })).toBe(false);
    for (const flag of [undefined, "", "0", "false", "TRUE", "yes", "on", " 1", "2"]) {
      expect(isPreviewEnabled({ ENABLE_DEV_PREVIEW: flag, VERCEL_ENV: "preview" })).toBe(false);
      expect(isPreviewEnabled({ ENABLE_DEV_PREVIEW: flag, VERCEL_ENV: undefined })).toBe(false);
    }
  });

  it("reads the real environment when none is passed", () => {
    env("1", "preview"); expect(isPreviewEnabled()).toBe(true);
    env("1", "production"); expect(isPreviewEnabled()).toBe(false);
    env(undefined, undefined); expect(isPreviewEnabled()).toBe(false);
  });

  it("accepts exactly the three role names", () => {
    expect(PREVIEW_ROLES).toEqual(["admin", "trial", "paid"]);
    for (const r of PREVIEW_ROLES) expect(parsePreviewRole(r)).toBe(r);
    for (const bad of ["", "off", "Admin", "ADMIN", "admin ", "superuser", "curator", "member", null, undefined, 1, ["admin"], { role: "admin" }]) expect(parsePreviewRole(bad)).toBeNull();
  });

  describe.each(CLOSED)("when %s", (_name, flag, vercel) => {
    const closed = { ENABLE_DEV_PREVIEW: flag, VERCEL_ENV: vercel };

    it("resolves no role from ?a=, from the cookie, or from both, and leaves the cookie alone", () => {
      for (const role of PREVIEW_ROLES) {
        expect(resolvePreview({ param: role, cookie: null }, closed)).toEqual({ role: null, cookie: "keep" });
        expect(resolvePreview({ param: null, cookie: role }, closed)).toEqual({ role: null, cookie: "keep" });
        expect(resolvePreview({ param: role, cookie: role }, closed)).toEqual({ role: null, cookie: "keep" });
      }
      expect(resolvePreview({ param: "off", cookie: "admin" }, closed)).toEqual({ role: null, cookie: "keep" });
    });

    it.each(PREVIEW_ROLES)("the middleware ignores ?a=%s: a signed-out visitor is sent to log in and no cookie is written", async (role) => {
      env(flag, vercel);
      const res = await middleware(req(`/today?a=${role}`));
      expect(isLoginRedirect(res)).toBe(true);
      expect(res.headers.get("set-cookie") ?? "").not.toContain(PREVIEW_COOKIE);
      expect(realClient.built).toBe(1); // normal authentication ran
    });

    it("the middleware ignores the preview cookie", async () => {
      env(flag, vercel);
      for (const role of PREVIEW_ROLES) {
        const res = await middleware(req("/admin", { cookie: `${PREVIEW_COOKIE}=${role}` }));
        expect(isLoginRedirect(res)).toBe(true);
        expect(res.headers.get("set-cookie") ?? "").not.toContain(PREVIEW_COOKIE);
      }
    });

    it("the middleware strips a spoofed internal header and never forwards one", async () => {
      env(flag, vercel);
      // A member screen: signed out, so a redirect. Nothing reaches the page at all.
      expect(isLoginRedirect(await middleware(req("/admin", { headers: { [PREVIEW_HEADER]: "admin" } })))).toBe(true);
      // A public page and an API route: the request goes through, without the header.
      for (const path of ["/pricing?a=admin", "/api/reviews", "/"]) {
        const res = await middleware(req(path, { headers: { [PREVIEW_HEADER]: "admin" }, cookie: `${PREVIEW_COOKIE}=admin` }));
        expect(res.status).toBe(200);
        expect(forwarded(res, PREVIEW_HEADER)).toBeNull();
        expect(forwarded(res, "x-pathname")).toBe(new URL(`http://x${path}`).pathname);
      }
    });

    it("a write to an API route is not answered by the preview block", async () => {
      env(flag, vercel);
      const res = await middleware(req("/api/billing/checkout", { method: "POST", cookie: `${PREVIEW_COOKIE}=paid`, headers: { [PREVIEW_HEADER]: "paid" } }));
      expect(res.status).toBe(200);
      expect(forwarded(res, PREVIEW_HEADER)).toBeNull();
    });

    it("server code sees no role, even with the header and the cookie present", async () => {
      env(flag, vercel);
      for (const role of PREVIEW_ROLES) {
        request.headers = { [PREVIEW_HEADER]: role, cookie: `${PREVIEW_COOKIE}=${role}` };
        expect(await activePreviewRole()).toBeNull();
        expect(await previewSupabase()).toBeNull();
        expect(await currentUser()).toBeNull();     // the real client answered: nobody is signed in
        expect(await currentRole()).toBeNull();
        await expect(requireAdmin()).rejects.toThrow("REDIRECT /login?next=/admin");
        await expect(assertAdmin()).rejects.toThrow("permission denied");
        expect(await PreviewBanner()).toBeNull();
      }
      expect(realClient.built).toBeGreaterThan(0);
    });

    it("the service-role client is the real one", async () => {
      env(flag, vercel);
      request.headers = { [PREVIEW_HEADER]: "admin" };
      const real = vi.fn(() => "real client");
      expect(await orPreview(real)).toBe("real client");
      expect(real).toHaveBeenCalledTimes(1);
    });
  });
});

describe("the middleware with preview on", () => {
  beforeEach(previewOn);

  it.each([["/today", "paid"], ["/today", "trial"], ["/admin", "admin"], ["/journey", "paid"], ["/admin/members", "admin"], ["/onboarding", "trial"], ["/find/events/abc", "paid"]] as [string, PreviewRole][])(
    "the first request to %s?a=%s goes straight through: no redirect, role forwarded, cookie set", async (path, role) => {
      const res = await middleware(req(`${path}?a=${role}`));
      expect(res.status).toBe(200);
      expect(res.headers.get("location")).toBeNull();
      expect(forwarded(res, PREVIEW_HEADER)).toBe(role);
      expect(forwarded(res, "x-pathname")).toBe(path);
      const cookie = previewCookie(res);
      expect(cookie).toMatchObject({ value: role, httpOnly: true, sameSite: "lax", path: "/", maxAge: 28800 });
      expect(PREVIEW_COOKIE).toBe("obt_preview_role");
      expect(PREVIEW_COOKIE_MAX_AGE).toBe(28800);
      // No Supabase session is read for a preview request.
      expect(realClient.built).toBe(0);
    });

  it("the page is rendered without the ?a= parameter and keeps its other parameters", async () => {
    const res = await middleware(req("/find/events?country=GB&a=trial"));
    const rewritten = new URL(res.headers.get("x-middleware-rewrite") ?? "");
    expect(rewritten.pathname).toBe("/find/events");
    expect(rewritten.searchParams.has("a")).toBe(false);
    expect(rewritten.searchParams.get("country")).toBe("GB");
    expect(forwarded(res, PREVIEW_HEADER)).toBe("trial");
  });

  it("with no ?a= the cookie keeps the visitor in the role, on member and admin screens alike", async () => {
    for (const [path, role] of [["/journey", "paid"], ["/write/script", "paid"], ["/admin/billing", "admin"], ["/me/plan", "trial"], ["/onboarding", "trial"]] as [string, PreviewRole][]) {
      const res = await middleware(req(path, { cookie: `${PREVIEW_COOKIE}=${role}` }));
      expect(res.status).toBe(200);
      expect(res.headers.get("location")).toBeNull();
      expect(forwarded(res, PREVIEW_HEADER)).toBe(role);
      expect(res.headers.get("set-cookie")).toBeNull(); // nothing to rewrite: the cookie is already right
    }
    expect(realClient.built).toBe(0);
  });

  it("a new ?a= switches the role at once and overwrites the cookie", async () => {
    const res = await middleware(req("/today?a=trial", { cookie: `${PREVIEW_COOKIE}=paid` }));
    expect(forwarded(res, PREVIEW_HEADER)).toBe("trial");
    expect(previewCookie(res)).toMatchObject({ value: "trial", maxAge: 28800 });
    const admin = await middleware(req("/admin?a=admin", { cookie: `${PREVIEW_COOKIE}=trial` }));
    expect(forwarded(admin, PREVIEW_HEADER)).toBe("admin");
    expect(previewCookie(admin)?.value).toBe("admin");
  });

  it("?a=off clears the cookie and normal authentication resumes", async () => {
    const res = await middleware(req("/today?a=off", { cookie: `${PREVIEW_COOKIE}=admin` }));
    expect(isLoginRedirect(res)).toBe(true);                 // signed out, so the usual redirect
    expect(previewCookie(res)).toMatchObject({ value: "", maxAge: 0 });
    expect(forwarded(res, PREVIEW_HEADER)).toBeNull();
    expect(realClient.built).toBe(1);
    // On a public page the request goes through, still with no role.
    const pub = await middleware(req("/pricing?a=off", { cookie: `${PREVIEW_COOKIE}=paid`, headers: { [PREVIEW_HEADER]: "paid" } }));
    expect(pub.status).toBe(200);
    expect(forwarded(pub, PREVIEW_HEADER)).toBeNull();
    expect(previewCookie(pub)).toMatchObject({ value: "", maxAge: 0 });
  });

  it("a spoofed header is never a source: without ?a= or the cookie there is no role", async () => {
    const res = await middleware(req("/admin", { headers: { [PREVIEW_HEADER]: "admin" } }));
    expect(isLoginRedirect(res)).toBe(true);
    const pub = await middleware(req("/pricing", { headers: { [PREVIEW_HEADER]: "admin" } }));
    expect(pub.status).toBe(200);
    expect(forwarded(pub, PREVIEW_HEADER)).toBeNull();
  });

  it("a spoofed header cannot raise the role the cookie or the parameter gives", async () => {
    const byCookie = await middleware(req("/today", { cookie: `${PREVIEW_COOKIE}=trial`, headers: { [PREVIEW_HEADER]: "admin" } }));
    expect(forwarded(byCookie, PREVIEW_HEADER)).toBe("trial");
    const byParam = await middleware(req("/today?a=paid", { headers: { [PREVIEW_HEADER]: "admin" } }));
    expect(forwarded(byParam, PREVIEW_HEADER)).toBe("paid");
  });

  it("an unknown ?a= value or cookie value is no role", async () => {
    for (const value of ["superuser", "Admin", "curator", "1", ""]) {
      expect(isLoginRedirect(await middleware(req(`/today?a=${value}`)))).toBe(true);
      expect(isLoginRedirect(await middleware(req("/today", { cookie: `${PREVIEW_COOKIE}=${value}` })))).toBe(true);
    }
    // An unknown ?a= leaves a valid cookie in charge.
    const res = await middleware(req("/today?a=superuser", { cookie: `${PREVIEW_COOKIE}=paid` }));
    expect(forwarded(res, PREVIEW_HEADER)).toBe("paid");
  });

  it("the login form and the auth callback always run on normal authentication", async () => {
    expect(isNormalAuthPath("/login")).toBe(true);
    expect(isNormalAuthPath("/auth/callback")).toBe(true);
    expect(isNormalAuthPath("/today")).toBe(false);
    expect(isNormalAuthPath("/loginx")).toBe(false);
    for (const path of ["/login?a=admin", "/login", "/auth/callback?code=abc"]) {
      const res = await middleware(req(path, { cookie: `${PREVIEW_COOKIE}=admin`, headers: { [PREVIEW_HEADER]: "admin" } }));
      expect(forwarded(res, PREVIEW_HEADER)).toBeNull();
      expect(res.status).toBe(200);
    }
    expect(realClient.built).toBe(3);
    // A real sign-in ends the preview.
    const callback = await middleware(req("/auth/callback?code=abc", { cookie: `${PREVIEW_COOKIE}=paid` }));
    expect(previewCookie(callback)).toMatchObject({ value: "", maxAge: 0 });
  });

  it("preview is read-only: a write to an API route is refused, a read goes through as the role", async () => {
    expect(isPreviewBlockedRequest("/api/billing/checkout", "POST")).toBe(true);
    expect(isPreviewBlockedRequest("/api/reviews", "GET")).toBe(false);
    expect(isPreviewBlockedRequest("/today", "POST")).toBe(false);
    for (const method of ["POST", "PUT", "PATCH", "DELETE"]) {
      const res = await middleware(req("/api/ai/idea_spark", { method, cookie: `${PREVIEW_COOKIE}=paid` }));
      expect(res.status).toBe(403);
      expect(await res.json()).toMatchObject({ error: "PREVIEW_READ_ONLY" });
    }
    const get = await middleware(req("/api/reviews", { cookie: `${PREVIEW_COOKIE}=paid` }));
    expect(get.status).toBe(200);
    expect(forwarded(get, PREVIEW_HEADER)).toBe("paid");
  });

  it("only the listed API reads run as the role; every other API route stays on normal authentication", async () => {
    for (const path of ["/api/reviews", "/api/admin/reviews", "/api/curate/claims", "/api/admin/reports/export", "/api/export/script/talk.docx", "/api/export/pipeline.csv", "/api/phase2b", "/api/phase2/amplify", "/api/public-counts", "/api/me/plan-state"]) {
      expect(isPreviewReadableApi(path)).toBe(true);
      expect(previewAppliesTo(path)).toBe(true);
      expect(forwarded(await middleware(req(path, { cookie: `${PREVIEW_COOKIE}=admin` })), PREVIEW_HEADER)).toBe("admin");
    }
    for (const path of ["/api/public-countsx", "/api/public/email-capture", "/api/calendar/some-token", "/api/cron/reminders", "/api/cron/sheet-sync", "/api/public/events/abc", "/api/billing/portal", "/api/ai/idea_spark", "/api/reviewsx", "/api/admin/reviews/abc/fulfill", "/api/admin", "/api"]) {
      expect(isPreviewReadableApi(path)).toBe(false);
      expect(previewAppliesTo(path)).toBe(false);
      const res = await middleware(req(`${path}?a=admin`, { cookie: `${PREVIEW_COOKIE}=admin`, headers: { [PREVIEW_HEADER]: "admin" } }));
      expect(res.status).toBe(200);
      expect(forwarded(res, PREVIEW_HEADER)).toBeNull();
    }
    for (const page of ["/today", "/admin", "/", "/pricing", "/events/abc", "/apiary"]) expect(previewAppliesTo(page)).toBe(true);
    for (const path of ["/login", "/auth/callback"]) expect(previewAppliesTo(path)).toBe(false);
  });

  it("every listed API read uses the request-bound client only: no service role, billing, email or model", () => {
    const routes = filesUnder("app/api").filter((f) => f.endsWith("/route.ts"));
    const urlOf = (file: string) => "/" + file.replace(/^app\//, "").replace(/\/route\.ts$/, "").replace(/\[[^\]]+\]/g, "x");
    const listed = routes.filter((f) => isPreviewReadableApi(urlOf(f)));
    // Every entry of the list is a real route, and nothing else slipped in under a prefix.
    for (const path of PREVIEW_API_READS) expect(existsSync(fileURLToPath(new URL(`../app${path}/route.ts`, import.meta.url)))).toBe(true);
    expect(PREVIEW_API_READ_PREFIXES).toEqual(["/api/export/"]);
    expect(listed.length).toBe(PREVIEW_API_READS.length + routes.filter((f) => f.startsWith("app/api/export/")).length);
    for (const file of listed) {
      const src = read(file);
      expect(src, file).toMatch(/export async function GET/);
      expect(src, file).not.toMatch(/supabaseAdmin|@\/lib\/billing|@\/lib\/ai\/|@\/lib\/email|from ["']stripe["']|@anthropic-ai/);
    }
  });

  it("no page, layout or server action builds the service-role client directly", () => {
    const reachable = filesUnder("app").filter((f) => /\.tsx?$/.test(f) && !f.startsWith("app/api/") && !f.startsWith("app/auth/"));
    expect(reachable.length).toBeGreaterThan(60);
    for (const file of reachable) expect(read(file), file).not.toMatch(/supabaseAdmin\(\)/);
    // Where one of them needs it, it asks through orPreview, which answers with the sample data in a preview.
    for (const file of ["app/(app)/curate/page.tsx", "app/(app)/curate/actions.ts", "app/(app)/admin/actions.ts", "app/(app)/find/applications/actions.ts", "app/(app)/find/applications/[appId]/page.tsx", "app/events/[eventId]/page.tsx"]) expect(read(file)).toContain("orPreview(supabaseAdmin)");
  });

  it("the header is removed before anything else and the matcher is unchanged", () => {
    const src = read("middleware.ts");
    expect(src.indexOf("req.headers.delete(PREVIEW_HEADER)")).toBeGreaterThan(0);
    expect(src.indexOf("req.headers.delete(PREVIEW_HEADER)")).toBeLessThan(src.indexOf("resolvePreview("));
    expect(src).toContain('matcher: ["/((?!_next/static|_next/image|favicon.ico|icon.svg|apple-icon.png|api/stripe/webhook).*)"]');
  });
});

describe("role resolution with preview on", () => {
  beforeEach(previewOn);
  const as = (role: PreviewRole) => { request.headers = { [PREVIEW_HEADER]: role }; };

  it("admin: a paid member with the admin role", async () => {
    const p = previewProfile("admin");
    expect(p).toMatchObject({ role: "admin", appRole: "admin", isAdmin: true, plan: "founding", billingPeriod: "twelve_month", subscriptionStatus: "active", paidPlan: true, memberAccess: true, fullCatalogue: true, sparkFree: false });
    expect(p.allowances).toEqual({ ideaBatches: 10, tailoredApplications: 15, outlines: 5, scriptDrafts: 3, editingPasses: 30 });
    expect(p.aiCreditsThisMonth).toBe(46);
    as("admin");
    expect(await activePreviewRole()).toBe("admin");
    expect(await currentUser()).toMatchObject({ id: PREVIEW_IDS.users.admin, email: "preview.admin@onebigtalk.example" });
    expect(await currentRole()).toEqual({ userId: PREVIEW_IDS.users.admin, role: "admin", access: "active" });
    expect(await requireAdmin()).toMatchObject({ role: "admin" });
    expect(await assertAdmin()).toMatchObject({ role: "admin" });
    expect(await requireCurator()).toMatchObject({ role: "admin" });
    expect((await currentTalk(PREVIEW_IDS.users.admin))?.id).toBe(PREVIEW_IDS.talks.admin);
  });

  it("paid: a full paid plan with an active subscription, not an admin", async () => {
    const p = previewProfile("paid");
    expect(p).toMatchObject({ role: "paid", appRole: "member", isAdmin: false, plan: "founding", billingPeriod: "monthly", foundingPrice: true, subscriptionStatus: "active", paidPlan: true, memberAccess: true, fullCatalogue: true, sparkFree: false, trialActive: false, stage: "rehearse" });
    expect(p.allowances).toEqual({ ideaBatches: 10, tailoredApplications: 15, outlines: 5, scriptDrafts: 3, editingPasses: 30 });
    expect(p.allowancesUsed).toEqual({ ideaBatches: 2, tailoredApplications: 3, outlines: 1, scriptDrafts: 1, editingPasses: 4 });
    expect(p.aiCreditsThisMonth).toBe(46);
    as("paid");
    expect(await currentUser()).toMatchObject({ id: PREVIEW_IDS.users.paid, email: "preview.paid@onebigtalk.example" });
    expect(await currentRole()).toEqual({ userId: PREVIEW_IDS.users.paid, role: "member", access: "active" });
    await expect(requireAdmin()).rejects.toThrow("REDIRECT /today");
    await expect(assertAdmin()).rejects.toThrow("permission denied");
    await expect(requireCurator()).rejects.toThrow("REDIRECT /today");
    const sb = await supabaseServer();
    expect((await sb.rpc("has_member_access", { p_user: p.userId })).data).toBe(true);
    expect((await sb.rpc("has_paid_plan", { p_user: p.userId })).data).toBe(true);
    expect((await sb.rpc("has_full_catalogue_access", { p_user: p.userId })).data).toBe(true);
    expect((await sb.rpc("is_spark_free", { p_user: p.userId })).data).toBe(false);
    expect((await sb.from("memberships").select("*").eq("user_id", p.userId).single()).data).toMatchObject({ plan: "founding", billing_period: "monthly", founding_price: true, trial_ends_at: null });
    expect((await sb.from("subscriptions").select("*").eq("user_id", p.userId)).data).toMatchObject([{ status: "active", plan: "founding", period: "monthly" }]);
    const { rows } = await readAllowances(p.userId);
    expect(rows).toEqual([
      { key: "idea_batch", label: "Sets of ideas", used: 2, allowed: 10 },
      { key: "tailored_application", label: "Tailored applications", used: 3, allowed: 15 },
      { key: "outline", label: "Outlines", used: 1, allowed: 5 },
      { key: "script_draft", label: "Script drafts", used: 1, allowed: 3 },
      { key: "editing_pass", label: "Editing passes", used: 4, allowed: 30 },
    ]);
  });

  it("trial: the free plan with the trial over, so the plan gates are closed", async () => {
    const p = previewProfile("trial");
    expect(p).toMatchObject({ role: "trial", appRole: "member", isAdmin: false, plan: "spark", billingPeriod: null, foundingPrice: false, subscriptionStatus: null, paidPlan: false, memberAccess: false, fullCatalogue: false, sparkFree: true, trialActive: false, stage: "discover" });
    expect(p.allowances).toEqual({ ideaBatches: 1, tailoredApplications: 0, outlines: 0, scriptDrafts: 0, editingPasses: 0 });
    expect(p.aiCreditsThisMonth).toBe(3);
    as("trial");
    expect(await currentUser()).toMatchObject({ id: PREVIEW_IDS.users.trial, email: "preview.trial@onebigtalk.example" });
    expect(await currentRole()).toEqual({ userId: PREVIEW_IDS.users.trial, role: "member", access: "active" });
    await expect(requireAdmin()).rejects.toThrow("REDIRECT /today");
    const sb = await supabaseServer();
    expect((await sb.rpc("has_member_access", { p_user: p.userId })).data).toBe(false);
    expect((await sb.rpc("has_paid_plan", { p_user: p.userId })).data).toBe(false);
    expect((await sb.rpc("has_full_catalogue_access", { p_user: p.userId })).data).toBe(false);
    expect((await sb.rpc("is_spark_free", { p_user: p.userId })).data).toBe(true);
    const { data: m } = await sb.from("memberships").select("*").eq("user_id", p.userId).single();
    expect(m).toMatchObject({ plan: "spark", billing_period: null, founding_price: false, plan_ends_at: null });
    expect(new Date(m.trial_ends_at).getTime()).toBeLessThan(Date.now());
    expect((await sb.from("subscriptions").select("*").eq("user_id", p.userId)).data).toEqual([]);
    const { rows } = await readAllowances(p.userId);
    expect(rows.map((r) => [r.key, r.used, r.allowed])).toEqual([["idea_batch", 1, 1], ["tailored_application", 0, 0], ["outline", 0, 0], ["script_draft", 0, 0], ["editing_pass", 0, 0]]);
  });

  it("no session and no service role key are needed, and neither real client is built", async () => {
    vi.stubEnv("SUPABASE_SERVICE_ROLE_KEY", "");
    vi.stubEnv("NEXT_PUBLIC_SUPABASE_URL", "");
    vi.stubEnv("NEXT_PUBLIC_SUPABASE_ANON_KEY", "");
    for (const role of PREVIEW_ROLES) {
      as(role);
      expect((await currentUser())?.id).toBe(PREVIEW_IDS.users[role]);
      const db = await orPreview(supabaseAdmin);
      expect((await db.from("events").select("id").limit(1)).data).toHaveLength(1);
    }
    expect(realClient.built).toBe(0);
    expect(serviceRole.built).toBe(0);
    // The service-role module itself knows nothing about preview: webhooks, cron and billing always get the real one.
    expect(read("lib/supabase/admin.ts")).not.toMatch(/preview/i);
  });

  it("an AI action is refused for a preview visitor before anything is read, sent or charged", async () => {
    as("paid");
    const out = await runActionForUser("idea_spark", { talkId: PREVIEW_IDS.talks.paid, vars: {} });
    expect(out).toEqual({ ok: false, code: "PREVIEW_READ_ONLY", message: PREVIEW_AI_MESSAGE });
    expect(serviceRole.built).toBe(0);
  });

  it("sample members are told apart by id, so analytics skips them", () => {
    for (const role of PREVIEW_ROLES) { expect(isPreviewUserId(PREVIEW_IDS.users[role])).toBe(true); expect(isPreviewUserId(previewUser(role).id)).toBe(true); }
    for (const id of [null, undefined, "", "3f2b8c1e-9a44-4d1b-8a67-2f0c5b7d9e10", PREVIEW_IDS.talks.paid]) expect(isPreviewUserId(id)).toBe(false);
    expect(read("lib/analytics/server.ts")).toContain("if (isPreviewUserId(userId)) return;");
  });

  it("the banner shows the active role only while one is active", async () => {
    for (const role of PREVIEW_ROLES) {
      as(role);
      const el = await PreviewBanner();
      expect(el?.props["data-preview-banner"]).toBe(role);
    }
    request.headers = {};
    expect(await PreviewBanner()).toBeNull();
    request.headers = { [PREVIEW_HEADER]: "superuser" };
    expect(await PreviewBanner()).toBeNull();
    expect(read("app/layout.tsx")).toContain("<PreviewBanner />");
  });
});

describe("preview data for every role", () => {
  beforeEach(previewOn);
  const NOW = new Date("2026-12-24T12:00:00Z");

  it.each(PREVIEW_ROLES)("%s: one member, one talk, every id a real UUID", (role) => {
    const p = previewProfile(role);
    const d = previewDataset(role, NOW);
    expect(UUID.test(p.userId)).toBe(true);
    expect(d.tables.user_roles).toEqual([{ user_id: p.userId, role: p.appRole, access: "active" }]);
    expect(d.tables.profiles[0]).toMatchObject({ user_id: p.userId, display_name: p.displayName });
    expect(d.tables.talks).toHaveLength(1);
    expect(d.tables.talks[0]).toMatchObject({ id: p.talkId, user_id: p.userId, path: "apply", stage: p.stage, archived_at: null });
    for (const table of ["ideas", "applications", "events", "catalogue_events"]) for (const row of d.tables[table]) expect(UUID.test(String(row.id))).toBe(true);
    expect(previewUser(role)).toMatchObject({ id: p.userId, email: p.email });
  });

  it.each(PREVIEW_ROLES)("%s: list pages link to ids the detail pages can open", async (role) => {
    const sb = previewClient(role, previewDataset(role, NOW));
    const { data: ideas } = await sb.from("ideas").select("id").neq("status", "archived");
    expect((ideas as { id: string }[]).length).toBeGreaterThanOrEqual(3);
    for (const { id } of ideas as { id: string }[]) expect(((await sb.from("ideas").select("*").eq("id", id).maybeSingle()).data as { id: string }).id).toBe(id);
    const { data: apps } = await sb.from("applications").select("id, event_id");
    for (const a of apps as { id: string; event_id: string }[]) {
      expect(((await sb.from("applications").select("*").eq("id", a.id).maybeSingle()).data as { id: string }).id).toBe(a.id);
      expect(((await sb.rpc("finder_event_by_id", { p_event: a.event_id }).maybeSingle()).data as { id: string }).id).toBe(a.event_id);
    }
    const { data: events } = await sb.from("catalogue_events").select("id");
    expect((events as { id: string }[]).map((e) => e.id)).toEqual([...PREVIEW_IDS.events]);
    expect(PREVIEW_IDS.drills).toEqual(["read_cover_recite", "cue_cards", "blank_fill", "chaining"]);
    expect(PREVIEW_IDS.prints).toEqual(["beat-map", "cue-cards"]);
  });

  it.each(PREVIEW_ROLES)("%s: an id that is not in the sample data opens the first sample record", async (role) => {
    const sb = previewClient(role, previewDataset(role, NOW));
    expect(((await sb.from("ideas").select("*").eq("id", "nope").maybeSingle()).data as { id: string }).id).toBe(PREVIEW_IDS.ideas[0]);
    expect(((await sb.from("applications").select("*").eq("id", "nope").maybeSingle()).data as { id: string }).id).toBe(PREVIEW_IDS.applications[0]);
    expect(((await sb.from("events").select("id").eq("id", "nope").eq("curator_verified", true).eq("expired", false).maybeSingle()).data as { id: string }).id).toBe(PREVIEW_IDS.events[0]);
    expect(((await sb.rpc("finder_event_by_id", { p_event: "nope" }).maybeSingle()).data as { id: string }).id).toBe(PREVIEW_IDS.events[0]);
    const { data: tags } = await sb.from("event_topics").select("tag").eq("event_id", "nope").eq("accepted", true);
    expect((tags as unknown[]).length).toBeGreaterThan(0);
  });

  it("paid and admin: well into the journey, with every tool's data present", async () => {
    for (const role of ["paid", "admin"] as const) {
      request.headers = { [PREVIEW_HEADER]: role };
      const p = previewProfile(role);
      const talk = await currentTalk(p.userId);
      expect(talk).toMatchObject({ id: p.talkId, title: "The ninety-second repair", slot_minutes: 6 });
      const { input, hadError } = await loadJourneyState(p.userId, talk!);
      expect(hadError).toBe(false);
      expect(input).toMatchObject({ path: "apply", stage: "rehearse", ideaLocked: true, ideaCount: 3, briefSaved: true, outlineFinal: true, scriptLocked: true, fitToTime: true, published: false, weekTarget: 3 });
      expect(input.applications.map((a) => a.status)).toEqual(["drafting", "ready", "applied", "declined", "planned"]);
      expect(input.beatsTotal).toBeGreaterThan(0);
      expect(input.launchTotal).toBeGreaterThan(0);
      const deliver = await loadDeliver(p.userId, false);
      expect(deliver).toMatchObject({ sample: false, scriptLocked: true, lockedVersion: 3, hasMemberAccess: true });
      expect(deliver!.rows.length).toBe(input.beatsTotal);
      const finder = await loadFinder(p.userId, p.talkId, {});
      expect(finder.hasMemberAccess).toBe(true);
      expect(finder.events).toHaveLength(6);
      expect(finder.apply.length + finder.watch.length).toBe(6);
    }
  });

  it("trial: starter progress on the free plan, with the gated tools closed", async () => {
    request.headers = { [PREVIEW_HEADER]: "trial" };
    const p = previewProfile("trial");
    const talk = await currentTalk(p.userId);
    const { input, hadError } = await loadJourneyState(p.userId, talk!);
    expect(hadError).toBe(false);
    expect(input).toMatchObject({ stage: "discover", ideaLocked: true, ideaCount: 2, briefSaved: false, outlineFinal: false, scriptLocked: false, beatsTotal: 0, launchTotal: 0 });
    expect(input.applications.map((a) => a.status)).toEqual(["planned"]);
    // Deliver falls back to the sample script, and the Event Finder to the three-event preview without deadlines.
    expect(await loadDeliver(p.userId, false)).toMatchObject({ sample: true, hasMemberAccess: false });
    const finder = await loadFinder(p.userId, p.talkId, {});
    expect(finder.hasMemberAccess).toBe(false);
    expect(finder.events).toHaveLength(3);
    expect(finder.events.every((e) => e.application_deadline === null)).toBe(true);
    const d = previewDataset("trial", NOW);
    for (const table of ["scripts", "script_versions", "outlines", "pitch_packs", "launch_plans", "reviews", "subscriptions", "invoices"]) expect(d.tables[table]).toEqual([]);
  });

  it("admin: the admin screens have numbers; a member role gets none of them", async () => {
    const admin = previewClient("admin", previewDataset("admin", NOW));
    expect(((await admin.rpc("admin_funnel")).data as unknown[]).length).toBeGreaterThan(3);
    expect((await admin.rpc("admin_overview")).data).toMatchObject({ founding_seats_remaining: 12, members_by_plan: { spark: 44, founding: 18, regular: 2 } });
    const members = (await admin.rpc("admin_members", { p_query: null, p_limit: 200 })).data as { user_id: string; email: string }[];
    expect(members.map((m) => m.user_id)).toEqual(expect.arrayContaining(Object.values(PREVIEW_IDS.users)));
    expect(members.every((m) => UUID.test(m.user_id))).toBe(true);
    expect(((await admin.rpc("admin_members", { p_query: "mei" })).data as unknown[])).toHaveLength(1);
    for (const fn of ["admin_ai_settings", "admin_audit", "admin_billing", "admin_reports", "admin_reports_v2", "admin_member_timeline", "admin_member_allowances"]) expect((await admin.rpc(fn)).data).toBeTruthy();
    // The admin queue: the paid sample member's two reviews and one of the admin's own.
    const queue = (await admin.from("reviews").select("*").order("due_at")).data as { user_id: string }[];
    expect(queue.map((r) => r.user_id).sort()).toEqual([PREVIEW_IDS.users.admin, PREVIEW_IDS.users.paid, PREVIEW_IDS.users.paid].sort());
    expect(((await admin.from("reviews").select("*").eq("user_id", PREVIEW_IDS.users.admin)).data as unknown[])).toHaveLength(1);
    for (const role of ["paid", "trial"] as const) {
      const member = previewClient(role, previewDataset(role, NOW));
      for (const fn of ["admin_funnel", "admin_overview", "admin_members", "admin_billing", "admin_audit", "admin_reports"]) expect((await member.rpc(fn)).data).toBeNull();
    }
  });

  it("dates are relative to today, so a sample deadline is always still ahead", () => {
    for (const now of [new Date("2026-12-24T12:00:00Z"), new Date("2031-03-02T00:30:00Z")]) {
      const d = previewDataset("paid", now);
      const today = now.toISOString().slice(0, 10);
      const open = d.tables.catalogue_events.filter((e) => e.application_status === "open");
      expect(open.length).toBeGreaterThanOrEqual(3);
      for (const e of open) expect(String(e.application_deadline) > today).toBe(true);
      expect(d.tables.allowances[0].period_start).toBe(`${today.slice(0, 7)}-01`);
    }
  });
});

describe("the sample-data client", () => {
  const NOW = new Date("2026-12-24T12:00:00Z");
  const client = (role: PreviewRole = "paid") => previewClient(role, previewDataset(role, NOW));

  it("filters, orders, limits and counts like the query builder the pages use", async () => {
    const sb = client();
    expect(((await sb.from("ideas").select("id").eq("status", "locked")).data as unknown[])).toHaveLength(1);
    expect(((await sb.from("ideas").select("id").neq("status", "locked")).data as unknown[])).toHaveLength(3);
    expect(((await sb.from("applications").select("id").in("status", ["planned", "ready"])).data as unknown[])).toHaveLength(2);
    expect(((await sb.from("applications").select("id").not("applied_at", "is", null)).data as unknown[])).toHaveLength(2);
    expect(((await sb.from("applications").select("id").is("applied_at", null)).data as unknown[])).toHaveLength(3);
    const versions = (await sb.from("script_versions").select("version").order("version", { ascending: false })).data as { version: number }[];
    expect(versions.map((v) => v.version)).toEqual([3, 2, 1]);
    expect(((await sb.from("script_versions").select("version").order("version").limit(1)).data as { version: number }[])[0].version).toBe(1);
    const counted = await sb.from("target_list").select("event_id", { count: "exact", head: true }).eq("talk_id", PREVIEW_IDS.talks.paid);
    expect(counted).toMatchObject({ data: null, count: 3, error: null });
    expect((await sb.from("catalogue_events").select("id").range(0, 1)).data).toHaveLength(2);
    expect((await sb.from("catalogue_events").select("id").ilike("city", "%bris%")).data).toHaveLength(1);
    // A filter on a column of an embedded table, or one the sample row does not carry, is treated as satisfied.
    expect(((await sb.from("applications").select("id").eq("talk_id", PREVIEW_IDS.talks.paid).not("events.application_deadline", "is", null)).data as unknown[])).toHaveLength(5);
  });

  it("single and maybeSingle answer as the real client does", async () => {
    const sb = client();
    expect((await sb.from("memberships").select("*").eq("user_id", PREVIEW_IDS.users.paid).single()).data).toMatchObject({ plan: "founding" });
    expect(await sb.from("pitch_variants").select("*").eq("id", "x").maybeSingle()).toMatchObject({ data: null, error: null });
    expect((await sb.from("pitch_variants").select("*").eq("id", "x").single()).error).toMatchObject({ code: "PGRST116" });
    expect((await sb.from("a_table_that_does_not_exist").select("*")).data).toEqual([]);
  });

  it("writes change nothing: the next read returns the same sample data", async () => {
    const sb = client();
    const before = JSON.stringify((await sb.from("ideas").select("*")).data);
    expect(await sb.from("ideas").update({ title_working: "changed" }).eq("id", PREVIEW_IDS.ideas[0])).toMatchObject({ data: null, error: null });
    const echoed = await sb.from("ideas").update({ title_working: "changed" }).eq("id", PREVIEW_IDS.ideas[0]).select("id, title_working").single();
    expect(echoed.data).toMatchObject({ id: PREVIEW_IDS.ideas[0], title_working: "changed" });
    expect((await sb.from("ideas").insert({ title_working: "new" }).select("id").single()).data).toMatchObject({ title_working: "new" });
    expect(await sb.from("ideas").delete().eq("id", PREVIEW_IDS.ideas[1])).toMatchObject({ error: null });
    expect(await sb.from("applications").upsert({ id: "x" })).toMatchObject({ error: null });
    // A function that is not a known read (every write goes through one) does nothing and reports no error.
    for (const fn of ["lock_idea", "save_timed_run", "admin_set_role", "claim_founding_seat", "log_activity"]) expect(await sb.rpc(fn, { any: "thing" })).toMatchObject({ data: null, error: null });
    expect(JSON.stringify((await sb.from("ideas").select("*")).data)).toBe(before);
  });

  it("hands out copies, so a page that edits its rows cannot change the next request's", async () => {
    const sb = client();
    const first = (await sb.from("talks").select("*").maybeSingle()).data as { title: string };
    first.title = "edited by a page";
    expect(((await sb.from("talks").select("*").maybeSingle()).data as { title: string }).title).toBe("The ninety-second repair");
  });

  it("auth answers as the sample member and holds no session", async () => {
    const sb = client("trial");
    expect(((await sb.auth.getUser()) as { data: { user: { id: string } } }).data.user.id).toBe(PREVIEW_IDS.users.trial);
    expect(await sb.auth.getSession()).toEqual({ data: { session: null }, error: null });
    expect(await sb.auth.signOut()).toEqual({ error: null });
    // A real sign-in is never faked.
    expect(((await sb.auth.signInWithOtp({ email: "a@b.c" })) as { error: unknown }).error).toBeTruthy();
    expect(((await sb.auth.exchangeCodeForSession("code")) as { error: unknown }).error).toBeTruthy();
    expect(((await sb.auth.updateUser({})) as { error: unknown }).error).toBeTruthy();
  });
});
