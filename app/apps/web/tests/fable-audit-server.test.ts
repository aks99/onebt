import { existsSync } from "node:fs";
import { fileURLToPath } from "node:url";
import React from "react";
import { NextRequest } from "next/server";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

// Fable 5.2 audit, server side: M1, M2, M3, M6, M7, L1, L2, L3, L4, L7 and L8. The routes and actions are the real ones;
// the database, Stripe and the model are replaced. The database half is packages/db/tests/fable_audit_0037_checks.sql.

const mocks = vi.hoisted(() => ({
  from: vi.fn(), rpc: vi.fn(), adminFrom: vi.fn(), adminRpc: vi.fn(), publicRpc: vi.fn(),
  run: vi.fn(), serviceAccount: vi.fn(), access: { current: "active" as string | null }, headers: {} as Record<string, string>,
  sessions: { create: vi.fn(), retrieve: vi.fn(), expire: vi.fn() },
}));
const user = { id: "u1", email: "u1@example.com", created_at: "2026-12-01T00:00:00Z" };
vi.mock("@/lib/supabase/server", () => ({ currentUser: async () => user, supabaseServer: async () => ({ from: mocks.from, rpc: mocks.rpc }) }));
vi.mock("@/lib/supabase/admin", () => ({ supabaseAdmin: () => ({ from: mocks.adminFrom, rpc: mocks.adminRpc }) }));
vi.mock("@supabase/ssr", () => ({ createServerClient: () => ({ auth: { getUser: async () => ({ data: { user } }) }, from: () => ({ select: () => ({ eq: () => ({ maybeSingle: async () => ({ data: { access: mocks.access.current } }) }) }) }) }) }));
vi.mock("stripe", () => ({ default: class { checkout = { sessions: mocks.sessions }; } }));
vi.mock("@/lib/ai/server", async (load) => ({ ...await load<typeof import("@/lib/ai/server")>(), runActionForUser: mocks.run }));
vi.mock("@/lib/catalogue/sheets", async (load) => ({ ...await load<typeof import("@/lib/catalogue/sheets")>(), loadServiceAccount: mocks.serviceAccount }));
vi.mock("@/lib/roles", () => ({
  currentRole: async () => ({ userId: "u1", role: "admin", access: "active" }), requireCurator: async () => ({ userId: "u1", role: "admin", access: "active" }),
  assertCurator: async () => ({ userId: "u1", role: "admin", access: "active" }), assertAdmin: async () => ({ userId: "u1", role: "admin", access: "active" }),
}));
vi.mock("@/lib/talks", () => ({ currentTalk: async () => ({ id: "talk" }) }));
vi.mock("@/lib/analytics/server", () => ({ track: vi.fn(), trackLater: vi.fn() }));
vi.mock("@/lib/errors/report", () => ({ reportError: vi.fn() }));
vi.mock("next/cache", () => ({ revalidatePath: vi.fn() }));
vi.mock("next/headers", () => ({ headers: async () => new Headers(mocks.headers), cookies: async () => ({ getAll: () => [], get: () => undefined }) }));
vi.mock("next/navigation", () => ({ redirect: (to: string) => { throw new Error(`REDIRECT ${to}`); }, notFound: () => { throw new Error("NOT_FOUND"); }, usePathname: () => "/", useRouter: () => ({ refresh: vi.fn() }) }));

import { POST as aiPost } from "@/app/api/ai/[action]/route";
import { POST as claimPost } from "@/app/api/public/events/[eventId]/claim/route";
import { POST as billingCheckout } from "@/app/api/billing/checkout/route";
import { POST as reviewCheckout } from "@/app/api/reviews/checkout/route";
import { generatePlan, setPublication } from "@/app/(app)/amplify/actions";
import { reportEvent } from "@/app/(app)/find/events/actions";
import { setRole } from "@/app/(app)/admin/actions";
import { saveSheetSource } from "@/app/(app)/curate/actions";
import CuratePage from "@/app/(app)/curate/page";
import { SourcesPanel } from "@/components/curate/CuratorControls";
import DevLayout from "@/app/dev/layout";
import { logExistingApplication, startTalk } from "@/app/onboarding/actions";
import { gateFor } from "@/components/Gate";
import { generationId, replacingAttempt } from "@/lib/ai/server";
import { OFFICIAL_LINK_ERROR, isOfficialUrl, normalizeOfficialUrl } from "@/lib/amplify/rules";
import { domainMatchesEvent, officialEventDomain } from "@/lib/claims/validate";
import { validateThreeQuestions, type ThreeQuestions } from "@/lib/onboarding/validate";
import { postAi } from "@/lib/phase2-client";
import { callPhase2bAi } from "@/lib/phase2b-client";
import { fingerprint, savedMark } from "@/lib/ui/serverState";
import { PREVIEW_HEADER } from "@/lib/preview/gate";
import { middleware } from "@/middleware";

// A query that answers `data` however it is built, and keeps what was asked of it.
function query(data: unknown = null, error: unknown = null) {
  const result = { data, error, count: 0 };
  const q: Record<string, any> = { then: (ok: (v: typeof result) => unknown) => Promise.resolve(result).then(ok) };
  for (const m of ["select", "eq", "neq", "in", "is", "not", "or", "order", "limit", "update", "insert", "upsert"]) q[m] = vi.fn(() => q);
  q.maybeSingle = vi.fn(async () => result); q.single = vi.fn(async () => result);
  return q;
}
const post = (body: unknown) => new Request("https://onebigtalk.com/api", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(body) });

beforeEach(() => {
  vi.resetAllMocks();
  vi.stubGlobal("React", React);
  mocks.headers = {}; mocks.access.current = "active";
  mocks.from.mockImplementation(() => query()); mocks.adminFrom.mockImplementation(() => query());
  mocks.rpc.mockResolvedValue({ data: null, error: null }); mocks.adminRpc.mockResolvedValue({ data: null, error: null });
});
afterEach(() => { vi.unstubAllEnvs(); vi.unstubAllGlobals(); });

describe("M1: visitors get three open calls and nothing more", () => {
  it("the page reads the preview function, never the full list", async () => {
    vi.stubEnv("NEXT_PUBLIC_SUPABASE_URL", "https://example.supabase.co"); vi.stubEnv("NEXT_PUBLIC_SUPABASE_ANON_KEY", "anon");
    const urls: string[] = [];
    vi.stubGlobal("fetch", vi.fn(async (input: string | URL | Request) => {
      const url = typeof input === "string" ? input : input instanceof URL ? input.toString() : input.url; urls.push(url);
      return new Response(JSON.stringify(url.includes("public_counts") ? { open_calls: 7 } : []), { status: 200, headers: { "content-type": "application/json" } });
    }));
    const { default: OpenCallsPage } = await import("@/app/open-calls/page");
    await OpenCallsPage();
    expect(urls.some((u) => u.includes("/rest/v1/rpc/public_open_calls_preview"))).toBe(true);
    expect(urls.some((u) => /\/rest\/v1\/public_open_calls\b/.test(u))).toBe(false);
  });
  it("the unused public event route is gone and the organizer claim route stays", () => {
    const at = (rel: string) => existsSync(fileURLToPath(new URL(`../app/api/public/events/[eventId]/${rel}`, import.meta.url)));
    expect(at("route.ts")).toBe(false);
    expect(at("claim/route.ts")).toBe(true);
  });
});

describe("M2: the published talk link", () => {
  const q = (publishedUrl?: string): ThreeQuestions => ({ expertise: "Patient safety in teams", city: "Leeds", countryCode: "GB", targetMonth: null, publishedUrl });
  it.each(["https://www.youtube.com/watch?v=abcDEF12345", "https://youtube.com/shorts/abcDEF12345", "https://youtu.be/abcDEF12345", "https://m.youtube.com/watch?v=abcDEF12345&feature=share", "https://m.youtube.com/shorts/abcDEF12345", "  https://www.ted.com/talks/some_talk "])("accepts %s", (u) => {
    expect(isOfficialUrl(u)).toBe(true);
    expect(validateThreeQuestions("published", q(u))).toEqual({});
  });
  it.each(["http://www.youtube.com/watch?v=abcDEF12345", "https://www.youtube.com/live/abcDEF12345", "https://vimeo.com/12345", "https://m.youtube.com.evil.test/watch?v=abcDEF12345", "youtu.be/abcDEF12345"])("refuses %s and says which links are accepted", (u) => {
    expect(isOfficialUrl(u)).toBe(false);
    expect(validateThreeQuestions("published", q(u))).toEqual({ publishedUrl: OFFICIAL_LINK_ERROR });
  });
  it("names every accepted kind of link, and asks for one when the field is empty", () => {
    for (const part of ["https://", "youtube.com/watch", "youtube.com/shorts", "youtu.be", "ted.com/talks"]) expect(OFFICIAL_LINK_ERROR).toContain(part);
    expect(validateThreeQuestions("published", q("  "))).toEqual({ publishedUrl: "Paste the public link to your published talk." });
    expect(validateThreeQuestions("apply", q())).toEqual({});
  });
  it("the action refuses the same links before anything is written", async () => {
    expect(await startTalk("published", q("https://vimeo.com/12345"))).toMatchObject({ ok: false, code: "INVALID", detail: { publishedUrl: OFFICIAL_LINK_ERROR } });
    expect(mocks.from).not.toHaveBeenCalled(); expect(mocks.rpc).not.toHaveBeenCalled();
  });
  it("stores a phone link in its usual form", async () => {
    mocks.from.mockImplementation(() => query({ user_id: "u1" })); mocks.rpc.mockResolvedValue({ data: "talk-1", error: null });
    expect(await startTalk("published", q(" https://m.youtube.com/watch?v=abcDEF12345 "))).toMatchObject({ ok: true });
    expect(mocks.rpc).toHaveBeenCalledWith("start_onboarding_talk", expect.objectContaining({ p_url: "https://www.youtube.com/watch?v=abcDEF12345" }));
    expect(normalizeOfficialUrl("https://youtu.be/abcDEF12345")).toBe("https://youtu.be/abcDEF12345");
    mocks.rpc.mockClear();
    await setPublication("talk", { state: "published", url: "https://m.youtube.com/watch?v=abcDEF12345" });
    expect(mocks.rpc).toHaveBeenCalledWith("set_publication", expect.objectContaining({ p_url: "https://www.youtube.com/watch?v=abcDEF12345" }));
  });
  it("a refusal by the database is an error at the field; any other failure keeps the general message", async () => {
    mocks.from.mockImplementation(() => query({ user_id: "u1" }));
    mocks.rpc.mockResolvedValue({ data: null, error: { message: "OFFICIAL_LINK_REQUIRED: paste the official YouTube or TED link" } });
    expect(await startTalk("published", q("https://youtu.be/abcDEF12345"))).toEqual({ ok: false, code: "OFFICIAL_LINK_REQUIRED", message: OFFICIAL_LINK_ERROR, detail: { publishedUrl: OFFICIAL_LINK_ERROR } });
    mocks.rpc.mockResolvedValue({ data: null, error: { message: "connection lost" } });
    expect(await startTalk("published", q("https://youtu.be/abcDEF12345"))).toMatchObject({ code: "SAVE_FAILED" });
  });
});

describe("M3: Regenerate is a new generation", () => {
  const send = (action: string, body: Record<string, unknown>) => aiPost(post({ talkId: "talk", vars: {}, ...body }), { params: Promise.resolve({ action }) });
  beforeEach(() => {
    mocks.from.mockImplementation((table: string) => query(table === "feature_flags" ? { enabled: true } : /^script/.test(table) ? null : { id: "talk" }));
    mocks.rpc.mockResolvedValue({ data: true, error: null });
    mocks.run.mockResolvedValue({ ok: true, result: { llmCallId: "llm_1", output: { candidates: [] }, flags: [], linterRan: true } });
  });
  it("a first request carries no attempt and comes back with an id", async () => {
    const res = await send("title_workshop", {});
    expect(res.status).toBe(200);
    const { generation } = await res.json();
    expect(generation).toBe(generationId({ llmCallId: "llm_1", output: { candidates: [] } }));
    expect(mocks.run).toHaveBeenCalledWith("title_workshop", { talkId: "talk", vars: {} });
  });
  it("sending the id back is a new attempt; the same id again is the same attempt", async () => {
    for (const replaces of ["g1", "g1", "g2"]) await send("title_workshop", { replaces });
    const [a, b, c] = mocks.run.mock.calls.map(([, req]) => req.attempt);
    expect(a).toBe(replacingAttempt("g1")); expect(b).toBe(a); expect(c).not.toBe(a);
  });
  it("anything but a text id is ignored", async () => {
    for (const replaces of [7, "", { a: 1 }, null]) await send("title_workshop", { replaces });
    for (const [, req] of mocks.run.mock.calls) expect(req).not.toHaveProperty("attempt");
  });
  it("a refused clip plan hands over its id too, so the next try is not the same refused plan", async () => {
    mocks.run.mockResolvedValue({ ok: true, result: { llmCallId: "llm_9", output: { clips: [{ duration_seconds: 90 }] }, flags: [], linterRan: true } });
    const res = await send("clip_plan", { vars: { source: "transcript", transcript: "word ".repeat(60) } });
    expect(res.status).toBe(502);
    expect(await res.json()).toMatchObject({ error: "INVALID_CLIP_PLAN", generation: expect.stringMatching(/^[0-9a-f]{32}$/) });
  });
  it("the browser helpers send the id only when there is one, and pass the new one on", async () => {
    const fetchMock = vi.fn(async () => new Response(JSON.stringify({ output: { a: 1 }, generation: "g2", flags: [], linterRan: true })));
    vi.stubGlobal("fetch", fetchMock);
    const body = (i: number) => JSON.parse((fetchMock.mock.calls as any)[i][1].body);
    expect(await postAi("clip_plan", "talk", { a: "b" }, "g1")).toMatchObject({ ok: true, output: { a: 1 }, generation: "g2" });
    expect(await callPhase2bAi("title_workshop", "talk", { a: "b" }, "g1")).toMatchObject({ ok: true, data: { a: 1 }, generation: "g2" });
    await postAi("clip_plan", "talk", {}, null); await callPhase2bAi("title_workshop", "talk", {});
    expect(body(0)).toEqual({ talkId: "talk", vars: { a: "b" }, replaces: "g1" }); expect(body(1)).toEqual(body(0));
    expect(body(2)).toEqual({ talkId: "talk", vars: {} }); expect(body(3)).toEqual(body(2));
  });
  it("saved work gives a short mark that follows its content; nothing saved gives none", () => {
    const long = (end: string) => [{ title: "x".repeat(500) + end }];
    expect(savedMark(long("a"))).toBe(savedMark(long("a")));
    expect(savedMark(long("a"))).not.toBe(savedMark(long("b")));   // differs although the first 64 characters of the content do not
    expect(savedMark(long("a"))!.length).toBeLessThan(24);
    for (const none of [[], {}, "", null, undefined]) expect(savedMark(none)).toBeNull();
    expect(fingerprint([])).toBe("[]");
  });
  it("Personalize replaces the stored plan: a new plan is a new attempt, a retry of a failed save is not", async () => {
    mocks.run.mockResolvedValue({ ok: true, result: { output: { items: [] } } });
    let plan: unknown = [{ id: "i1", text: "one" }];
    mocks.from.mockImplementation((table: string) => query(table === "launch_plans" ? { plan, expected_upload_window: null } : null));
    await generatePlan("talk"); await generatePlan("talk");
    plan = [{ id: "i2", text: "two" }]; await generatePlan("talk");
    const [a, b, c] = mocks.run.mock.calls.map(([, req]) => req.attempt);
    expect(a).toMatch(/^[0-9a-f]{32}$/); expect(b).toBe(a); expect(c).not.toBe(a);
  });
  it("Personalize sends nothing when the stored plan cannot be read", async () => {
    mocks.from.mockImplementation((table: string) => query(null, table === "launch_plans" ? { message: "down" } : null));
    expect(await generatePlan("talk")).toMatchObject({ ok: false, code: "TRY_AGAIN" });
    expect(mocks.run).not.toHaveBeenCalled();
  });
});

describe("M7: a claim is compared with the event's own domain", () => {
  it.each([
    [{ organizer_website_url: "https://www.tedxleeds.org/about", event_url: "https://www.ted.com/tedx/events/1" }, "tedxleeds.org"],
    [{ organizer_website_url: null, event_url: "https://tedxleeds.org" }, "tedxleeds.org"],
    [{ event_url: "https://www.ted.com/tedx/events/1", public_contact_email: "hello@TEDxLeeds.org" }, "tedxleeds.org"],
    [{ organizer_website_url: "https://facebook.com/tedxleeds", public_contact_email: "tedxleeds@gmail.com" }, null],
    [{ organizer_website_url: "not a link", event_url: null, public_contact_email: null }, null],
  ])("%j gives %s", (event, domain) => { expect(officialEventDomain(event)).toBe(domain); });

  const claim = async (event: Record<string, unknown>, email: string) => {
    const claims = query(null); claims.single = vi.fn(async () => ({ data: { id: "c1" }, error: null }));
    mocks.adminRpc.mockResolvedValue({ data: true, error: null });
    mocks.adminFrom.mockImplementation((table: string) => (table === "events" ? query({ id: "e", event_url: null, organizer_website_url: null, public_contact_email: null, ...event }) : claims));
    const res = await claimPost(post({ claimant_name: "Ada", claimant_email: email, claimant_role: "Host", proposed_updates: { notes: "ok" } }), { params: Promise.resolve({ eventId: "0b7e0000-0001-4000-8000-000000000001" }) });
    expect(res.status).toBe(201);
    return claims.insert.mock.calls[0][0];
  };
  it("stores the event's domain, not the claimant's", async () => {
    expect(await claim({ organizer_website_url: "https://tedxleeds.org" }, "x@stranger.example")).toMatchObject({ official_domain: "tedxleeds.org", domain_matches_event: false });
    expect(await claim({ organizer_website_url: "https://tedxleeds.org" }, "x@mail.tedxleeds.org")).toMatchObject({ official_domain: "tedxleeds.org", domain_matches_event: true });
  });
  it("stores none when the event has none, and matches on the contact address when that is all there is", async () => {
    expect(await claim({}, "x@stranger.example")).toMatchObject({ official_domain: null, domain_matches_event: false });
    expect(await claim({ public_contact_email: "hi@tedxleeds.org" }, "x@tedxleeds.org")).toMatchObject({ official_domain: "tedxleeds.org", domain_matches_event: true });
    expect(domainMatchesEvent("x@gmail.com", ["https://gmail.com"])).toBe(false);
  });
});

describe("L1: /dev follows the preview gate", () => {
  const shows = () => { try { DevLayout({ children: "x" }); return true; } catch (e) { expect((e as Error).message).toBe("NOT_FOUND"); return false; } };
  it.each([
    ["1", "production", false], ["true", "production", false], ["1", "preview", true], ["true", "preview", true], ["1", undefined, true], [undefined, "preview", false], [undefined, undefined, false], ["0", "preview", false],
  ])("flag %s on %s shows it: %s", (flag, vercel, expected) => {
    vi.stubEnv("ENABLE_DEV_PREVIEW", flag); vi.stubEnv("VERCEL_ENV", vercel);
    expect(shows()).toBe(expected);
  });
});

describe("L2: a preview never sees the real service account", () => {
  const input = { sheetUrlOrId: "https://docs.google.com/spreadsheets/d/abcdefghijklmnopqrstuvwxyz/edit", eventsTab: "", organizersTab: "", callsTab: "", label: "" };
  const find = (node: any): any => { if (!node || typeof node !== "object") return null; if (Array.isArray(node)) { for (const n of node) { const hit = find(n); if (hit) return hit; } return null; } return node.type === SourcesPanel ? node : find(node.props?.children); };
  const shown = async () => find(await CuratePage({ searchParams: Promise.resolve({ tab: "sources" }) })).props.serviceAccountEmail;
  beforeEach(() => { mocks.serviceAccount.mockReturnValue({ client_email: "real@project.iam.gserviceaccount.com", private_key: "k" }); });
  it("in a preview neither the page nor the save reads it", async () => {
    vi.stubEnv("ENABLE_DEV_PREVIEW", "1"); vi.stubEnv("VERCEL_ENV", "preview"); mocks.headers = { [PREVIEW_HEADER]: "admin" };
    expect(await shown()).not.toBe("real@project.iam.gserviceaccount.com");
    expect(JSON.stringify(await saveSheetSource(input))).not.toContain("real@project");
    expect(mocks.serviceAccount).not.toHaveBeenCalled();
  });
  it("a signed-in curator still sees it", async () => {
    expect(await shown()).toBe("real@project.iam.gserviceaccount.com");
    mocks.adminFrom.mockImplementation(() => query({ id: "s1" }));
    expect(await saveSheetSource(input)).toMatchObject({ ok: true, data: { serviceAccountEmail: "real@project.iam.gserviceaccount.com" } });
  });
});

describe("L3: an account that is still invited", () => {
  const visit = async (path: string, access: string | null) => { mocks.access.current = access; return middleware(new NextRequest(`https://onebigtalk.com${path}`)); };
  beforeEach(() => { vi.stubEnv("NEXT_PUBLIC_SUPABASE_URL", "https://example.supabase.co"); vi.stubEnv("NEXT_PUBLIC_SUPABASE_ANON_KEY", "anon"); });
  it.each(["invited", "paused", "removed"])("%s is sent to the explanation, from onboarding as well", async (access) => {
    for (const path of ["/today", "/onboarding"]) expect((await visit(path, access)).headers.get("location")).toBe(`https://onebigtalk.com/login?access=${access}`);
    expect((await visit("/api/phase2b", access)).status).toBe(403);
    expect((await visit("/api/billing/pause", access)).status).toBe(403);
    expect((await visit("/api/billing/portal", access)).status).toBe(200);
  });
  it("active and missing rows pass as before", async () => {
    for (const access of ["active", null]) expect((await visit("/today", access)).headers.get("location")).toBeNull();
  });
  it("an admin cannot set it", async () => {
    expect(await setRole("u2", "member", "invited" as never)).toMatchObject({ ok: false, code: "INVALID_ACCESS" });
    expect(mocks.rpc).not.toHaveBeenCalled();
    expect(await setRole("u2", "member", "paused")).toMatchObject({ ok: true });
    expect(mocks.rpc).toHaveBeenCalledWith("admin_set_role", { p_user: "u2", p_role: "member", p_access: "paused" });
  });
});

describe("L4: the daily cap on reports reaches the member in words", () => {
  it("names the limit; other failures stay general", async () => {
    mocks.rpc.mockResolvedValue({ data: null, error: { message: "REPORT_RATE_LIMIT: ten reports in 24 hours" } });
    const r = await reportEvent("e1", "tip", "", "");
    expect(r).toMatchObject({ ok: false, code: "REPORT_RATE_LIMIT", message: expect.stringContaining("24 hours") });
    expect(gateFor("REPORT_RATE_LIMIT", "x", "Tracking events")).toBeNull();   // not a plan limit: no upgrade notice
    mocks.rpc.mockResolvedValue({ data: null, error: { message: "boom" } });
    expect(await reportEvent("e1", "tip", "", "")).toMatchObject({ code: "REPORT_FAILED" });
  });
});

describe("L7: logging a second application on the free plan", () => {
  const app = { eventName: "TEDxLeeds", appliedAt: "2026-12-01", followUpAt: "", outcome: "waiting" as const, eventDate: "" };
  it("asks for the application limit first and answers with the plan limit", async () => {
    mocks.rpc.mockImplementation(async (_name: string, args: any) => ({ data: args?.p_kind !== "application", error: null }));
    const r = await logExistingApplication("talk", app);
    expect(r).toMatchObject({ ok: false, code: "TRIAL_LIMIT", message: expect.stringContaining("one application record") });
    expect(mocks.rpc).toHaveBeenCalledWith("trial_limit_check", { p_user: "u1", p_kind: "application" });
    expect(mocks.from).not.toHaveBeenCalled();
    if (!r.ok) expect(gateFor(r.code, r.message, "Logging applications")).toMatchObject({ reason: r.message });
  });
  it.each([["SPARK_APPLICATION_LIMIT", "TRIAL_LIMIT"], ["TRIAL_EVENT_LIMIT", "TRIAL_LIMIT"], ["SPARK_EVENT_LIMIT", "TRIAL_LIMIT"], ["applications_one_per_cycle", "SAVE_FAILED"], ["boom", "SAVE_FAILED"]])("the database refusing with %s gives %s", async (message, code) => {
    mocks.rpc.mockResolvedValue({ data: true, error: null }); mocks.from.mockImplementation(() => query(null, { message }));
    expect(await logExistingApplication("talk", app)).toMatchObject({ ok: false, code });
  });
});

describe("L8 and M6: checkout", () => {
  const db = (paid: boolean | null, error: unknown = null) => mocks.adminRpc.mockImplementation(async (name: string) => (name === "has_paid_plan" ? { data: paid, error }
    : { data: ({ rate_limit_hit: true, claim_plan_checkout: "pending:1", claim_founding_seat: "founding", record_plan_checkout: true } as Record<string, unknown>)[name] ?? null, error: null }));
  beforeEach(() => {
    for (const [k, v] of Object.entries({ STRIPE_SECRET_KEY: "sk", STRIPE_PRICE_FOUNDING_MONTHLY: "price_f", STRIPE_PRICE_ADDON_APPLICATION_REVIEW: "price_a", STRIPE_PRICE_ADDON_SCRIPT_REVIEW: "price_s" })) vi.stubEnv(k, v);
    mocks.adminFrom.mockImplementation((table: string) => query(table === "memberships" ? null : []));
    mocks.sessions.create.mockResolvedValue({ id: "cs", url: "https://checkout.test/cs", expires_at: Math.floor(Date.now() / 1000) + 2100 });
  });
  it("L8: neither route sells a review to someone without a paid plan", async () => {
    db(false);
    for (const res of [await reviewCheckout(post({ kind: "script_review" })), await billingCheckout(post({ kind: "application_review" }))]) {
      expect(res.status).toBe(403);
      expect(await res.json()).toMatchObject({ error: "MEMBERSHIP_REQUIRED", message: expect.stringContaining("for members") });
    }
    expect(mocks.sessions.create).not.toHaveBeenCalled();
    expect(mocks.adminRpc.mock.calls.map(([n]) => n)).not.toContain("rate_limit_hit");   // a refusal does not use up a try
  });
  it("L8: a plan that cannot be read sells nothing either", async () => {
    db(null, { message: "down" });
    expect((await reviewCheckout(post({ kind: "script_review" }))).status).toBe(500);
    expect(mocks.sessions.create).not.toHaveBeenCalled();
  });
  it("L8: a paying member buys through both routes, M6: by card only", async () => {
    db(true);
    expect((await reviewCheckout(post({ kind: "script_review" }))).status).toBe(200);
    expect((await billingCheckout(post({ kind: "application_review" }))).status).toBe(200);
    db(false);
    expect((await billingCheckout(post({ period: "monthly" }))).status).toBe(200);
    expect(mocks.sessions.create).toHaveBeenCalledTimes(3);
    for (const [args] of mocks.sessions.create.mock.calls) expect(args.payment_method_types).toEqual(["card"]);
  });
});
