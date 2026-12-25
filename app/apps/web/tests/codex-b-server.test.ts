import React from "react";
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { renderToStaticMarkup } from "react-dom/server";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { updateIdeaField } from "@/app/(app)/find/idea-lab/actions";
import { applyReadinessFix, dismissVariantField, saveResearch } from "@/app/(app)/find/applications/actions";
import { sendMagicLink } from "@/app/(auth)/login/actions";
import LoginPage from "@/app/(auth)/login/page";
import MembersPage from "@/app/(app)/admin/members/page";
import ReportsPage from "@/app/(app)/admin/reports/page";
import { moneyBackUntil } from "@/lib/billing/moneyBack";
import { BLANK_LEVELS, blankFill, scoreTyped } from "@/lib/deliver/rules";
import { lockCheck, rubricScores, totalScore } from "@/lib/find/ideaRules";
import { readinessItems } from "@/lib/journey/progress";
import type { JourneyInput } from "@/lib/journey/recommender";
import { cohortRowsOrError } from "@/lib/phase2b-server";
import { PENDING_LOGIN_MAX, isLinkRateLimited, newPendingLoginId, pendingLoginCookieName, pendingLoginId, pendingLoginOverflow } from "@/lib/security/pendingLogin";
import { firstParam, safeNextPath } from "@/lib/security/safePath";
import { SENT_VALUES_KEPT, mergeServerFields, noteSentValue } from "@/lib/ui/serverState";

// Codex integrated audit, Loop 1, Batch B (screen fixes and merge integration), the server and rules half:
// findings 5, 19, 21, 23, 25, 26, 27, 44, 45, 47, 48, 52 and 54. The database is replaced; the actions, pages and
// helpers are the real ones. The screens are in codex-b-find-ui.test.ts and codex-b-write-ui.test.ts, finding 20 is
// in public-supabase.test.ts, and the database function for finding 25 is checked against PostgreSQL in
// packages/db/tests/codex_batch_b_checks.sql.

const mocks = vi.hoisted(() => ({
  from: vi.fn(), rpc: vi.fn(), adminFrom: vi.fn(), adminRpc: vi.fn(), revalidate: vi.fn(), reportError: vi.fn(), otp: vi.fn(),
  jar: new Map<string, string>(), user: { current: null as null | { id: string; email: string } },
}));
vi.mock("next/cache", () => ({ revalidatePath: mocks.revalidate }));
vi.mock("next/headers", () => ({
  cookies: async () => ({
    get: (name: string) => (mocks.jar.has(name) ? { name, value: mocks.jar.get(name) } : undefined),
    getAll: () => Array.from(mocks.jar, ([name, value]) => ({ name, value })),
    set: (name: string, value: string, options?: { maxAge?: number }) => { if (options?.maxAge === 0) mocks.jar.delete(name); else mocks.jar.set(name, value); },
  }),
}));
// redirect() ends a server action by throwing; the address it was given is what the tests read.
vi.mock("next/navigation", () => ({ redirect: (url: string) => { throw new Error(`REDIRECT ${url}`); } }));
vi.mock("next/link", () => ({ default: ({ href, children, ...rest }: { href: string; children?: React.ReactNode }) => React.createElement("a", { href, ...rest }, children) }));
vi.mock("@/lib/analytics/server", () => ({ trackLater: vi.fn() }));
vi.mock("@/lib/supabase/server", () => ({
  currentUser: async () => mocks.user.current,
  supabaseServer: async () => ({ from: mocks.from, rpc: mocks.rpc, auth: { signInWithOtp: mocks.otp } }),
}));
vi.mock("@/lib/supabase/admin", () => ({ supabaseAdmin: () => ({ from: mocks.adminFrom, rpc: mocks.adminRpc }) }));
vi.mock("@/lib/ai/server", async (load) => ({ ...await load<typeof import("@/lib/ai/server")>(), runActionForUser: vi.fn() }));
vi.mock("@/lib/errors/report", () => ({ reportError: mocks.reportError }));
vi.mock("@/components/PlanButtons", () => ({ PortalButton: () => null, PlanButtons: () => null, AddonButtons: () => null }));

type Result = { data?: unknown; error?: { message: string; code?: string } | null; count?: number | null };
// One table: every builder call returns the table, and each awaited read takes the next queued result (the last one repeats).
function table(...results: Result[]) {
  const queue = results.map((r) => ({ data: r.data ?? null, error: r.error ?? null, count: r.count ?? null }));
  const next = () => (queue.length > 1 ? queue.shift()! : queue[0] ?? { data: null, error: null, count: null });
  const t: Record<string, any> = {};
  for (const method of ["select", "eq", "neq", "gte", "gt", "lte", "is", "in", "or", "not", "order", "limit", "update", "insert", "upsert", "delete"]) t[method] = vi.fn(() => t);
  t.single = vi.fn(async () => next());
  t.maybeSingle = vi.fn(async () => next());
  t.then = (done: (value: unknown) => unknown, fail?: (e: unknown) => unknown) => Promise.resolve(next()).then(done, fail);
  return t;
}
const read = (file: string) => readFileSync(resolve(process.cwd(), file), "utf8");
const rpcCalls = (name: string) => mocks.rpc.mock.calls.filter(([n]) => n === name).map(([, args]) => args);
const form = (fields: Record<string, string>) => { const f = new FormData(); for (const [k, v] of Object.entries(fields)) f.set(k, v); return f; };
// Where a server action redirected to, as a URL.
async function redirectOf(work: Promise<unknown>): Promise<URL> {
  const error = await work.then(() => null, (e: Error) => e);
  expect(error?.message ?? "no redirect").toMatch(/^REDIRECT /);
  return new URL(error!.message.slice("REDIRECT ".length), "https://app.test");
}

beforeEach(() => {
  vi.resetAllMocks();
  vi.stubGlobal("React", React);
  mocks.rpc.mockResolvedValue({ data: null, error: null });
  mocks.adminRpc.mockResolvedValue({ data: null, error: null });
  mocks.otp.mockResolvedValue({ error: null });
  mocks.jar.clear();
  mocks.user.current = { id: "member", email: "member@example.com" };
});
afterEach(() => vi.unstubAllGlobals());

// ---------------------------------------------------------------------------------------------------
// Findings 5 and 47: Idea Lab
// ---------------------------------------------------------------------------------------------------
describe("finding 5: an idea that was edited before it was scored", () => {
  // What updateIdeaField leaves in ideas.score for an idea that has never been scored.
  const edited = { field_sources: { throughline: "user" } };

  it("the save writes field authorship only, and every reader of the scorecard takes that as not scored", async () => {
    const ideas = table({ data: { score: null, updated_at: "2026-12-24T10:00:00Z" } }, { data: { id: "i1" } });
    mocks.from.mockReturnValue(ideas);
    expect(await updateIdeaField("i1", "throughline", "Checklists fail without a stop rule")).toEqual({ ok: true });
    const stored = ideas.update.mock.calls[0][0];
    expect(stored).toEqual({ throughline: "Checklists fail without a stop rule", score: edited });
    // This is the object that crashed the Idea Card and the grid: it is not null, and it has no `scores`.
    expect(rubricScores(stored.score)).toEqual([]);
    expect(totalScore(stored.score)).toBeNull();
    expect(lockCheck(stored.score)).toMatchObject({ ok: false, code: "IDEA_NOT_SCORED" });
  });

  it("rubricScores accepts whatever the column holds", () => {
    for (const odd of [null, undefined, 4, "text", [], {}, { scores: null }, { scores: "x" }, { scores: {} }]) expect(rubricScores(odd), JSON.stringify(odd)).toEqual([]);
    const full = { scores: [{ criterion: 1, level: 3, reason: "clear" }, null, { criterion: "x" }], gate_passed: true, fixes: [] };
    expect(rubricScores(full)).toEqual([{ criterion: 1, level: 3, reason: "clear" }]);
    expect(totalScore(full as never)).toEqual({ total: 3, max: 36 });
  });

  it("an edit keeps a scorecard that is already there", async () => {
    const scored = { scores: [{ criterion: 1, level: 3, reason: "r" }], gate_passed: true, fixes: [], field_sources: { antagonist: "user" } };
    const ideas = table({ data: { score: scored, updated_at: "t" } }, { data: { id: "i1" } });
    mocks.from.mockReturnValue(ideas);
    await updateIdeaField("i1", "evidence_notes", "Two trials.");
    expect(ideas.update.mock.calls[0][0].score).toEqual({ ...scored, field_sources: { antagonist: "user", evidence_notes: "user" } });
  });

  it("no screen reads score.scores directly any more", () => {
    for (const file of ["components/idea-lab/IdeaGrid.tsx", "components/idea-lab/IdeaCardDetail.tsx"]) {
      expect(read(file), file).not.toMatch(/score\??\.scores\b/);
      expect(read(file), file).toContain("rubricScores(");
    }
  });
});

describe("finding 47: an accepted AI throughline is recorded as AI text", () => {
  it("source llm is stored for the field; a typed edit afterwards makes it the member's again", async () => {
    const first = table({ data: { score: null, updated_at: "t1" } }, { data: { id: "i1" } });
    mocks.from.mockReturnValue(first);
    expect(await updateIdeaField("i1", "throughline", "A stop rule saves more lives than a longer checklist", "llm")).toEqual({ ok: true });
    expect(first.update.mock.calls[0][0].score).toEqual({ field_sources: { throughline: "llm" } });

    const second = table({ data: { score: { field_sources: { throughline: "llm" } }, updated_at: "t2" } }, { data: { id: "i1" } });
    mocks.from.mockReturnValue(second);
    await updateIdeaField("i1", "throughline", "My own sentence about stop rules");
    expect(second.update.mock.calls[0][0].score).toEqual({ field_sources: { throughline: "user" } });
  });

  it("a value that is not a known source counts as the member's words", async () => {
    const ideas = table({ data: { score: null, updated_at: "t" } }, { data: { id: "i1" } });
    mocks.from.mockReturnValue(ideas);
    await updateIdeaField("i1", "throughline", "Text", "robot" as never);
    expect(ideas.update.mock.calls[0][0].score).toEqual({ field_sources: { throughline: "user" } });
  });

  it("the suggestion's Use button says where the text came from", () => {
    expect(read("components/idea-lab/IdeaCardDetail.tsx")).toContain('updateIdeaField(idea.id, "throughline", opt, "llm")');
  });
});

// ---------------------------------------------------------------------------------------------------
// Findings 19, 44 and 45: login
// ---------------------------------------------------------------------------------------------------
describe("finding 19: a confirmation page resends to the address it shows", () => {
  it("two tabs, two addresses: the first tab's resend goes to the first address, with its own return path", async () => {
    const a = await redirectOf(sendMagicLink(form({ email: "Ada@Example.com", next: "/find/events" })));
    const b = await redirectOf(sendMagicLink(form({ email: "bob@example.com", next: "/journey" })));
    const idA = a.searchParams.get("p")!, idB = b.searchParams.get("p")!;
    expect(a.searchParams.get("sent")).toBe("1");
    expect(pendingLoginId(idA)).toBe(idA);
    expect(idA).not.toBe(idB);
    // The address is in a cookie of its own, never in the URL.
    expect(a.search).not.toContain("example.com");
    expect(mocks.jar.get(pendingLoginCookieName(idA))).toBe("ada@example.com");
    expect(mocks.jar.get(pendingLoginCookieName(idB))).toBe("bob@example.com");

    mocks.otp.mockClear();
    const again = await redirectOf(sendMagicLink(form({ resend: "1", p: idA, next: "/find/events" })));
    expect(mocks.otp).toHaveBeenCalledExactlyOnceWith({ email: "ada@example.com", options: { emailRedirectTo: expect.stringContaining(`next=${encodeURIComponent("/find/events")}`) } });
    // It comes back to the same confirmation, still naming the same address.
    expect(again.searchParams.get("p")).toBe(idA);
    expect(again.searchParams.get("sent")).toBe("1");
    expect(again.searchParams.get("next")).toBe("/find/events");
  });

  it("the page reads the address for its own id", async () => {
    const a = await redirectOf(sendMagicLink(form({ email: "ada@example.com" })));
    await redirectOf(sendMagicLink(form({ email: "bob@example.com" })));
    mocks.user.current = null;
    const html = renderToStaticMarkup(await LoginPage({ searchParams: Promise.resolve({ sent: "1", p: a.searchParams.get("p")! }) }));
    expect(html).toContain("Check ada@example.com.");
    expect(html).not.toContain("bob@example.com");
    expect(html).toContain(`name="p" value="${a.searchParams.get("p")}"`);
    expect(html).toContain("Send it again");
  });

  it("a resend with no id, an unknown id, or an id that is not one sends nothing", async () => {
    await redirectOf(sendMagicLink(form({ email: "ada@example.com" })));
    mocks.otp.mockClear();
    for (const p of [undefined, newPendingLoginId(), "../obt", "a b"]) {
      const url = await redirectOf(sendMagicLink(form({ resend: "1", ...(p === undefined ? {} : { p }) })));
      expect(url.searchParams.get("error"), String(p)).toBe("1");
    }
    expect(mocks.otp).not.toHaveBeenCalled();
    // A confirmation page without an address offers no resend at all.
    mocks.user.current = null;
    const html = renderToStaticMarkup(await LoginPage({ searchParams: Promise.resolve({ sent: "1" }) }));
    expect(html).toContain("Check your email.");
    expect(html).not.toContain("Send it again");
  });

  it("only the newest pending requests are remembered", () => {
    const names = Array.from({ length: PENDING_LOGIN_MAX + 2 }, (_, i) => pendingLoginCookieName(`request0${i}`));
    expect(pendingLoginOverflow(["sb-access-token", ...names])).toEqual(names.slice(0, 2));
    expect(pendingLoginOverflow(names.slice(0, PENDING_LOGIN_MAX))).toEqual([]);
  });
});

describe("finding 44: a cooldown from Supabase is shown as the cooldown", () => {
  const cooldown = { name: "AuthApiError", status: 429, code: "over_email_send_rate_limit", message: "For security purposes, you can only request this after 59 seconds." };

  it("recognizes the status, the code and the message, each on its own", () => {
    expect(isLinkRateLimited(cooldown)).toBe(true);
    expect(isLinkRateLimited({ status: 429, message: "" })).toBe(true);
    expect(isLinkRateLimited({ code: "over_request_rate_limit", message: "" })).toBe(true);
    expect(isLinkRateLimited({ message: "For security purposes, you can only request this after 12 seconds." })).toBe(true);
    expect(isLinkRateLimited({ message: "Email rate limit exceeded" })).toBe(true);
    expect(isLinkRateLimited({ status: 400, code: "validation_failed", message: "Unable to validate email address: invalid format" })).toBe(false);
    expect(isLinkRateLimited(null)).toBe(false);
  });

  it("a resend that hits the cooldown stays on the confirmation page, with its address, and says to wait", async () => {
    const sent = await redirectOf(sendMagicLink(form({ email: "ada@example.com", next: "/today" })));
    const id = sent.searchParams.get("p")!;
    mocks.otp.mockResolvedValue({ error: cooldown });
    const url = await redirectOf(sendMagicLink(form({ resend: "1", p: id, next: "/today" })));
    expect(Object.fromEntries(url.searchParams)).toEqual({ error: "rate", sent: "1", p: id, next: "/today" });
    mocks.user.current = null;
    const html = renderToStaticMarkup(await LoginPage({ searchParams: Promise.resolve(Object.fromEntries(url.searchParams)) }));
    expect(html).toContain("Check ada@example.com.");
    expect(html).toContain("Too many link requests.");
    expect(html).not.toContain("Check the address and try again");
  });

  it("a first request that hits the cooldown shows the form with the cooldown notice", async () => {
    mocks.otp.mockResolvedValue({ error: cooldown });
    const url = await redirectOf(sendMagicLink(form({ email: "ada@example.com" })));
    expect(Object.fromEntries(url.searchParams)).toEqual({ error: "rate" });
    expect(mocks.jar.size).toBe(0);
  });

  it("any other failure is still the general error", async () => {
    mocks.otp.mockResolvedValue({ error: { status: 500, message: "Error sending magic link email" } });
    expect(Object.fromEntries((await redirectOf(sendMagicLink(form({ email: "ada@example.com" })))).searchParams)).toEqual({ error: "1" });
  });
});

describe("finding 45: a repeated search parameter does not crash the login page", () => {
  it("safeNextPath refuses anything that is not one string", () => {
    for (const odd of [["/today", "/journey"], [], 7, {}, true]) expect(safeNextPath(odd), JSON.stringify(odd)).toBe("/today");
    expect(safeNextPath(["/today"], "")).toBe("");
    expect(safeNextPath("/journey")).toBe("/journey");
    expect(firstParam(["/today", "/journey"])).toBe("/today");
    expect(firstParam("/x")).toBe("/x");
    expect(firstParam(undefined)).toBeUndefined();
    expect(firstParam([])).toBeUndefined();
  });

  it("/login?next=/today&next=/journey shows the form, using the first value", async () => {
    mocks.user.current = null;
    const html = renderToStaticMarkup(await LoginPage({ searchParams: Promise.resolve({ next: ["/today", "/journey"] }) }));
    expect(html).toContain("Send me a link");
    expect(html).toContain('name="next" value="/today"');
  });

  it("every other parameter may be repeated too", async () => {
    mocks.user.current = null;
    const html = renderToStaticMarkup(await LoginPage({ searchParams: Promise.resolve({ sent: ["1", "1"], error: ["rate", "1"], out: ["1", "error"], access: ["x", "y"], p: ["a", "b"], next: ["//evil.example", "/today"] }) }));
    expect(html).toContain("Check your email.");
    expect(html).not.toContain("evil.example");
  });
});

// ---------------------------------------------------------------------------------------------------
// Finding 21: the money-back window belongs to the first purchase
// ---------------------------------------------------------------------------------------------------
describe("finding 21: a refunded first purchase does not hand the money-back window to a later one", () => {
  it("a first purchase that was paid and not refunded gives a deadline 30 days on", () => {
    expect(moneyBackUntil({ paid_at: "2026-12-01T10:00:00Z", refunded_cents: 0, status: "paid" })?.toISOString()).toBe("2026-12-31T10:00:00.000Z");
  });

  it("refunded in full, refunded in part, disputed or missing: no deadline", () => {
    expect(moneyBackUntil({ paid_at: "2026-12-01T10:00:00Z", refunded_cents: 1700, status: "refunded" })).toBeNull();
    expect(moneyBackUntil({ paid_at: "2026-12-01T10:00:00Z", refunded_cents: 500, status: "paid" })).toBeNull();
    expect(moneyBackUntil({ paid_at: "2026-12-01T10:00:00Z", refunded_cents: 0, status: "disputed" })).toBeNull();
    expect(moneyBackUntil({ paid_at: null, refunded_cents: 0, status: "paid" })).toBeNull();
    expect(moneyBackUntil({ paid_at: "not a date", refunded_cents: 0, status: "paid" })).toBeNull();
    expect(moneyBackUntil(null)).toBeNull();
  });

  it("the Plan page picks the earliest paid invoice before it looks at refunds", () => {
    const page = read("app/(app)/me/plan/page.tsx");
    const query = page.slice(page.indexOf('sb.from("invoices")'), page.indexOf('sb.rpc("has_paid_plan"'));
    // Filtering refunded invoices out of the query is what made the second invoice look like the first.
    expect(query).not.toContain('.eq("refunded_cents", 0)');
    expect(query).not.toContain('.eq("status", "paid")');
    expect(query).toContain('.order("paid_at", { ascending: true })');
    expect(query).toContain(".limit(1)");
    expect(query).toContain("refunded_cents, status");
    expect(page).toContain("const moneyBackDeadline = moneyBackUntil(inv);");
  });
});

// ---------------------------------------------------------------------------------------------------
// Findings 23, 25 and 26: applications
// ---------------------------------------------------------------------------------------------------
describe("finding 23: a research note is saved on its own", () => {
  it("only the note that was sent replaces the stored one; a note changed in another tab stays", async () => {
    // Tab A has already saved a new theme note. Tab B, which still holds the old theme note, edits another one.
    const stored = { theme_in_own_words: "Saved from tab A a moment ago.", past_talk_watched: "", why_this_audience: "old" };
    const apps = table({ data: { research_answers: stored, updated_at: "t1" } }, { data: { id: "a1" } });
    mocks.from.mockReturnValue(apps);
    const r = await saveResearch("a1", { past_talk_watched: "The 2025 talk on river restoration." });
    expect(r.ok).toBe(true);
    expect(apps.update).toHaveBeenCalledExactlyOnceWith({ research_answers: { ...stored, past_talk_watched: "The 2025 talk on river restoration." } });
    // Still written only if the row did not change after it was read.
    expect(apps.eq).toHaveBeenCalledWith("updated_at", "t1");
  });

  it("keys that are not research questions are refused, and long notes are refused, never cut", async () => {
    const apps = table({ data: { research_answers: {}, updated_at: "t1" } }, { data: { id: "a1" } });
    mocks.from.mockReturnValue(apps);
    expect(await saveResearch("a1", { status: "applied" })).toMatchObject({ ok: false, code: "INVALID" });
    expect(await saveResearch("a1", {})).toMatchObject({ ok: false, code: "INVALID" });
    expect(apps.update).not.toHaveBeenCalled();
    expect(await saveResearch("a1", { why_this_audience: "x".repeat(2500), notes: "no" })).toMatchObject({ ok: false, code: "TOO_LONG" });
    expect(apps.update).not.toHaveBeenCalled();
    await saveResearch("a1", { why_this_audience: "x".repeat(2000), notes: "no" });
    expect(apps.update.mock.calls[0][0]).toEqual({ research_answers: { why_this_audience: "x".repeat(2000) } });
  });

  it("the screen sends the one note that lost focus", () => {
    const screen = read("components/pipeline/ApplicationDetail.tsx");
    expect(screen).toContain("saveResearch(app.id, { [name]: value })");
    expect(screen).not.toContain("saveResearch(app.id, research)");
  });
});

describe("finding 25: Keep mine is recorded in one statement, whatever the size", () => {
  it("calls the database function with the personalization and the key, and reads nothing first", async () => {
    mocks.from.mockImplementation((name: string) => {
      if (name === "applications") return table({ data: { id: "a1", user_id: "member", pitch_variant_id: "v1", events: {} } });
      throw new Error(`unexpected table ${name}`);   // pitch_variants is never read or written from here
    });
    mocks.rpc.mockResolvedValue({ data: true, error: null });
    expect(await dismissVariantField("a1", "why_you")).toEqual({ ok: true });
    expect(rpcCalls("dismiss_variant_field")).toEqual([{ p_variant: "v1", p_key: "why_you" }]);
  });

  it("a database failure is reported; an application without a personalization has nothing to record", async () => {
    mocks.from.mockReturnValue(table({ data: { id: "a1", user_id: "member", pitch_variant_id: "v1", events: {} } }));
    mocks.rpc.mockResolvedValue({ data: null, error: { message: "boom" } });
    expect(await dismissVariantField("a1", "bio")).toMatchObject({ ok: false, code: "SAVE_FAILED" });
    mocks.rpc.mockClear();
    mocks.from.mockReturnValue(table({ data: { id: "a1", user_id: "member", pitch_variant_id: null, events: {} } }));
    expect(await dismissVariantField("a1", "bio")).toEqual({ ok: true });
    expect(await dismissVariantField("a1", "__dismissed")).toMatchObject({ ok: false, code: "INVALID" });
    expect(await dismissVariantField("a1", "x".repeat(81))).toMatchObject({ ok: false, code: "INVALID" });
    expect(mocks.rpc).not.toHaveBeenCalled();
  });

  it("the size cutoff that skipped the check is gone, and migration 34 adds the key in one update", () => {
    const actions = read("app/(app)/find/applications/actions.ts");
    expect(actions).not.toContain("serialized.length");
    expect(actions).not.toContain('from("pitch_variants").update');
    const migration = read("../../packages/db/supabase/migrations/0034_codex_integrated_audit_fixes.sql");
    const fn = migration.slice(migration.indexOf("create or replace function public.dismiss_variant_field"));
    expect(fn).toContain("security invoker");
    expect(fn).toContain("|| to_jsonb(p_key)");
    expect(fn).toContain("where v.id = p_variant and v.user_id = auth.uid()");
    expect(fn).toContain("grant execute on function public.dismiss_variant_field(uuid, text) to authenticated, service_role;");
  });
});

describe("finding 26: a readiness fix is AI text, and is refused where AI drafting is prohibited", () => {
  const app = (ai_policy: string, ai_originals: Record<string, string> = {}) => ({ id: "a1", user_id: "member", talk_id: "t1", event_id: "e1", ai_originals, events: { ai_policy } });
  const fixed = "I have spent nine years measuring this in two hospitals.";

  it("prohibited: nothing is saved, whatever the screen sent", async () => {
    mocks.from.mockReturnValue(table({ data: app("prohibited") }));
    const r = await applyReadinessFix("a1", "why_you", fixed, "nine years measuring this", "I am the best person for this.");
    expect(r).toMatchObject({ ok: false, code: "AI_PROHIBITED_BY_ORGANIZER" });
    expect(rpcCalls("save_application_answers")).toEqual([]);
  });

  it("prohibited is read from the event itself when the member's view hides the policy", async () => {
    mocks.from.mockReturnValue(table({ data: { ...app("allowed"), events: { ai_policy: null } } }));
    mocks.adminFrom.mockReturnValue(table({ data: { ai_policy: "prohibited" } }));
    expect(await applyReadinessFix("a1", "why_you", fixed, "nine years measuring this", "")).toMatchObject({ ok: false, code: "AI_PROHIBITED_BY_ORGANIZER" });
    expect(rpcCalls("save_application_answers")).toEqual([]);
  });

  it("allowed: the answer is saved as AI-assisted, with the inserted wording kept as its AI text", async () => {
    mocks.from.mockReturnValue(table({ data: app("allowed") }));
    mocks.rpc.mockResolvedValue({ data: { answers: { why_you: fixed }, answer_sources: { why_you: "ai_assisted" }, ai_originals: { why_you: "nine years measuring this" }, status: "drafting", changed: 1 }, error: null });
    const r = await applyReadinessFix("a1", "why_you", fixed, "nine years measuring this", "I am the best person for this.");
    expect(r.ok).toBe(true);
    expect(rpcCalls("save_application_answers")).toEqual([{ p_application: "a1", p_only_empty: false, p_entries: [
      { key: "why_you", text: fixed, source: "ai_assisted", ai_original: "nine years measuring this", expected: "I am the best person for this." },
    ] }]);
    // The authorship meter therefore counts the inserted words as AI text, not as typed.
    expect(r.ok && r.data!.yourWords).toBeLessThan(100);
  });

  it("an AI draft already on the field stays part of its AI text", async () => {
    mocks.from.mockReturnValue(table({ data: app("allowed", { why_you: "The earlier AI draft." }) }));
    mocks.rpc.mockResolvedValue({ data: { answers: {}, answer_sources: {}, ai_originals: {}, status: "drafting", changed: 1 }, error: null });
    await applyReadinessFix("a1", "why_you", fixed, "nine years measuring this");
    const [entry] = rpcCalls("save_application_answers")[0].p_entries;
    expect(entry.ai_original).toBe("The earlier AI draft.\nnine years measuring this");
    expect(entry).not.toHaveProperty("expected");
  });

  it("text that does not contain the fix is not a fix", async () => {
    mocks.from.mockReturnValue(table({ data: app("allowed") }));
    expect(await applyReadinessFix("a1", "why_you", "Something else entirely.", "nine years measuring this")).toMatchObject({ ok: false, code: "INVALID" });
    expect(await applyReadinessFix("a1", "why_you", fixed, "   ")).toMatchObject({ ok: false, code: "INVALID" });
    expect(rpcCalls("save_application_answers")).toEqual([]);
  });

  it("the screen offers the one-click fix only where AI drafting is allowed, through this action", () => {
    const screen = read("components/pipeline/ApplicationDetail.tsx");
    expect(screen).toContain("onApplyFix={aiOff ? undefined : (fix) =>");
    expect(screen).toContain('run("Edit", applyFix(key, nv, fix))');
    expect(screen).not.toContain('run("Edit", saveField(key, nv))');
  });
});

// ---------------------------------------------------------------------------------------------------
// Finding 27: the field merge
// ---------------------------------------------------------------------------------------------------
describe("finding 27: text typed while an earlier save was on its way is kept", () => {
  it("the audit's case: a second note typed before the first note's save comes back", () => {
    const sent = noteSentValue({}, "notes", "First note.");
    const local = { notes: "First note. And a second thought.", applied_at: "2026-12-01" };
    expect(mergeServerFields(local, { notes: "", applied_at: "2026-12-01" }, { notes: "First note.", applied_at: "2026-12-01" }, sent)).toEqual(local);
  });

  it("a value this tab never sent still replaces the local text (an AI draft, a fill from the Pitch Pack, another tab)", () => {
    const sent = noteSentValue({}, "bio", "My bio.");
    expect(mergeServerFields({ bio: "My bio, edited." }, { bio: "" }, { bio: "Regenerated by the server." }, sent)).toEqual({ bio: "Regenerated by the server." });
    // Without any record of sends the rule is what it was.
    expect(mergeServerFields({ bio: "typing" }, { bio: "" }, { bio: "From the Pitch Pack" })).toEqual({ bio: "From the Pitch Pack" });
  });

  it("a field the member has not touched since follows the server, also when the new value is an echo", () => {
    const sent = noteSentValue({}, "notes", "Saved.");
    expect(mergeServerFields({ notes: "" }, { notes: "" }, { notes: "Saved." }, sent)).toEqual({ notes: "Saved." });
    expect(mergeServerFields({ notes: "Saved." }, { notes: "" }, { notes: "Saved." }, sent)).toEqual({ notes: "Saved." });
  });

  it("dates behave the same: a second date picked during the first save stays", () => {
    const sent = noteSentValue({}, "follow_up_at", "2026-12-10");
    expect(mergeServerFields({ follow_up_at: "2026-12-12" }, { follow_up_at: "" }, { follow_up_at: "2026-12-10" }, sent)).toEqual({ follow_up_at: "2026-12-12" });
  });

  it("only the last few sends of a field are remembered", () => {
    const sent: Record<string, string[]> = {};
    for (let i = 0; i < SENT_VALUES_KEPT + 5; i++) noteSentValue(sent, "notes", `v${i}`);
    noteSentValue(sent, "notes", `v${SENT_VALUES_KEPT + 4}`);   // the same value twice in a row is one entry
    expect(sent.notes).toHaveLength(SENT_VALUES_KEPT);
    expect(sent.notes[0]).toBe("v5");
  });

  it("the three blur-saved editors report their sends", () => {
    const detail = read("components/pipeline/ApplicationDetail.tsx");
    expect(detail).toContain("const [dateDrafts, setDateDrafts, noteDateSent] = useServerFields(serverDates);");
    expect(detail).toContain('noteDateSent("notes", value)');
    expect(detail).toContain("noteAnswerSent(key, text)");
    expect(read("components/pipeline/PitchStudio.tsx")).toContain("noteSent(b.key, v)");
  });
});

// ---------------------------------------------------------------------------------------------------
// Finding 48: blank-fill in any script
// ---------------------------------------------------------------------------------------------------
describe("finding 48: blank-fill removes words from a beat in any script", () => {
  const cyrillic = "Наша идея меняет привычный порядок работы";

  it("the audit's Cyrillic beat gets blanks at every level, and typing them back is a hit", () => {
    for (const [level, percent] of BLANK_LEVELS.entries()) {
      const { tokens, answers } = blankFill(cyrillic, percent, 7 + level);
      expect(answers.length, `${percent}%`).toBeGreaterThan(0);
      expect(tokens.filter((t) => t.blank).map((t) => t.word)).toEqual(answers);
      // The first two words always stay.
      expect(tokens.slice(0, 2).every((t) => !t.blank)).toBe(true);
      expect(scoreTyped(answers, answers.join(" ")).hit).toBe(true);
    }
    expect(blankFill(cyrillic, 60).answers.length).toBeGreaterThanOrEqual(3);
  });

  it("Greek, accented Latin and Devanagari words count as words", () => {
    for (const beat of ["Η ιδέα μας αλλάζει τον τρόπο δουλειάς", "Cette idée change réellement notre façon habituelle", "हमारा विचार काम करने का तरीका बदलता है"]) {
      expect(blankFill(beat, 30).answers.length, beat).toBeGreaterThan(0);
    }
  });

  it("a Latin beat is blanked exactly as before", () => {
    const beat = "The checklist only works when anyone in the room can stop the operation";
    const latinOnly = beat.split(" ").map((w, i) => ({ w, i })).filter(({ w, i }) => i >= 2 && w.replace(/[^A-Za-z0-9'’]/g, "").length >= 3).map(({ w }) => w);
    const { answers } = blankFill(beat, 30, 3);
    expect(answers.length).toBe(Math.round((beat.split(" ").length * 30) / 100));
    expect(answers.every((a) => latinOnly.includes(a))).toBe(true);
  });

  it("a beat with nothing to remove has no answers, and the runner does not score it", () => {
    for (const beat of ["Да, это мы", "No. Go on", "我们的想法改变了工作的顺序"]) expect(blankFill(beat, 60).answers, beat).toEqual([]);
    // Scoring an empty list is always a miss, which is why the runner must not offer it.
    expect(scoreTyped([], "anything")).toMatchObject({ total: 0, hit: false });
    const runner = read("components/deliver/DrillRunner.tsx");
    expect(runner).toContain("const nothingBlanked = !!blanks && blanks.answers.length === 0;");
    expect(runner).toContain("extra={nothingBlanked ?");
  });
});

// ---------------------------------------------------------------------------------------------------
// Finding 52: admin data failures
// ---------------------------------------------------------------------------------------------------
describe("finding 52: a failed admin read is shown as a failure, not as empty data", () => {
  it("cohortRowsOrError keeps the failure apart from an empty result", async () => {
    const failing = { rpc: vi.fn(async () => ({ data: null, error: { message: "timeout" } })) };
    expect(await cohortRowsOrError(failing as never)).toMatchObject({ rows: [], failed: true, error: { message: "timeout" } });
    const throwing = { rpc: vi.fn(async () => { throw new Error("network"); }) };
    expect(await cohortRowsOrError(throwing as never)).toMatchObject({ rows: [], failed: true });
    const empty = { rpc: vi.fn(async () => ({ data: [], error: null })) };
    expect(await cohortRowsOrError(empty as never)).toEqual({ rows: [], failed: false, error: null });
  });

  it("Reports says the cohort figures could not be loaded instead of showing the below-threshold message", async () => {
    mocks.rpc.mockImplementation(async (name: string) => (name === "cohort_stats_summary" ? { data: null, error: { message: "timeout" } } : { data: {}, error: null }));
    const html = renderToStaticMarkup(await ReportsPage());
    expect(html).toContain("Could not load cohort statistics.");
    expect(html).not.toContain("Cohort statistics</h2>");
    expect(mocks.reportError).toHaveBeenCalledWith({ message: "timeout" }, "admin.reports.cohort");
    // The rest of the report is still there.
    expect(html).toContain("Member funnel");
  });

  it("Reports shows the cohort panel when the read worked, also when it is empty", async () => {
    mocks.rpc.mockImplementation(async (name: string) => (name === "cohort_stats_summary" ? { data: [], error: null } : { data: {}, error: null }));
    const html = renderToStaticMarkup(await ReportsPage());
    expect(html).toContain("Cohort statistics</h2>");
    expect(html).not.toContain("Could not load cohort statistics.");
  });

  const user = "c0de0000-0000-4000-8000-000000000001";
  const row = { user_id: user, email: "m@example.com", display_name: "M", role: "member", access: "active", plan: "spark", billing_period: null, founding_price: false, trial_ends_at: null, plan_ends_at: null, extension_active: false, region: null, stage: null, path: null, ideas_locked: 0, prior_stages: 0, applications_sent: 0, ready_applications: 0, credits_this_month: 0, last_activity_at: null, created_at: "2026-12-01T00:00:00Z" };
  const membersPage = async (results: Record<string, Result>) => {
    mocks.rpc.mockImplementation(async (name: string) => results[name] ?? { data: null, error: null });
    return (await MembersPage({ searchParams: Promise.resolve({ u: user }) })) as React.ReactElement<{ timeline: unknown; allowances: unknown; detailError: string | null }>;
  };

  it("Members: a failed timeline is passed on as not loaded, and the allowances that did load are kept", async () => {
    const page = await membersPage({ admin_members: { data: [row] }, admin_member_timeline: { error: { message: "boom" } }, admin_member_allowances: { data: { outlines_used: 1, outlines_allowed: 3 } } });
    expect(page.props.timeline).toBeNull();
    expect(page.props.allowances).toEqual({ outlines_used: 1, outlines_allowed: 3 });
    expect(page.props.detailError).toContain("timeline");
  });

  it("Members: failed allowances are not loaded, both failing is said once, and a clean load has no error", async () => {
    const allowancesDown = await membersPage({ admin_members: { data: [row] }, admin_member_timeline: { data: [{ at: "2026-12-02T09:00:00Z", kind: "activity", label: "idea_scored" }] }, admin_member_allowances: { error: { message: "boom" } } });
    expect(allowancesDown.props.allowances).toBeNull();
    expect(allowancesDown.props.timeline).toHaveLength(1);
    expect(allowancesDown.props.detailError).toContain("allowances");
    const bothDown = await membersPage({ admin_members: { data: [row] }, admin_member_timeline: { error: { message: "a" } }, admin_member_allowances: { error: { message: "b" } } });
    expect([bothDown.props.timeline, bothDown.props.allowances]).toEqual([null, null]);
    expect(bothDown.props.detailError).toBe("Could not load member details. Refresh to try again.");
    const clean = await membersPage({ admin_members: { data: [row] }, admin_member_timeline: { data: [] }, admin_member_allowances: { data: {} } });
    expect(clean.props).toMatchObject({ timeline: [], allowances: {}, detailError: null });
  });
});

// ---------------------------------------------------------------------------------------------------
// Finding 54 (and the Today page half of 33 and 34)
// ---------------------------------------------------------------------------------------------------
describe("finding 54: Today tells an untimed locked script from no run at all", () => {
  const base: JourneyInput = {
    path: "apply", stage: "rehearse", ideaCount: 1, ideaLocked: true, dossierChars: 900, trackedEvents: 1, applications: [], priorStages: 0,
    briefChars: 800, briefSaved: true, outlineFinal: true, scriptLocked: true, fitToTime: null, beatsMastered: 0, beatsTotal: 4, beatsDue: 0,
    eventDate: null, published: false, launchSteps: 0, weekCompleted: 0, weekTarget: 3, weekPaused: false, lastActivityAt: null,
  };
  const fit = (input: JourneyInput) => readinessItems(input).find((i) => i.key === "fit")!;

  it("a locked script with no run of that version (older runs or none) is not timed yet", () => {
    expect(fit(base)).toMatchObject({ ok: false, label: "Timed run fits your talk length (locked script not timed yet)" });
  });
  it("no locked script: no run yet", () => {
    expect(fit({ ...base, scriptLocked: false })).toMatchObject({ ok: false, label: "Timed run fits your talk length (no run yet)" });
  });
  it("a run of the locked version reads as before", () => {
    expect(fit({ ...base, fitToTime: true })).toMatchObject({ ok: true, label: "Timed run fits your talk length (last run was under)" });
    expect(fit({ ...base, fitToTime: false })).toMatchObject({ ok: false, label: "Timed run fits your talk length (last run went over)" });
  });
});

describe("findings 33 and 34: what the Today page hands to its view", () => {
  const page = read("app/(app)/today/page.tsx");
  it("an unknown verification date is passed as unknown, never as the time of this page load", () => {
    expect(page).toContain("verifiedAt: a.events.last_verified_at ?? null,");
    expect(page).not.toMatch(/last_verified_at \?\? new Date\(\)/);
  });
  it("a failed progress, last-week, access or saved-events read is passed on as a load error", () => {
    expect(page).toContain("loadError={journeyError || !!lastWeek.error || !!access.error || !!targets.error}");
    // And the view reads it (it was declared and never used).
    expect(read("components/dashboard/TodayView.tsx")).toContain("{p.loadError && (");
  });
});
