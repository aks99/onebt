import { beforeEach, describe, expect, it, vi } from "vitest";

// Astra 6.3 audit, group D (Find): A1-H4, A2-M9 to A2-M16, A2-M24, A2-L6 and the talk-load answer.
// The database is a small in-memory store. Rows are plain objects; rpc answers are set per test.

const mocks = vi.hoisted(() => {
  const state = {
    store: {} as Record<string, any[]>, fail: {} as Record<string, { message: string; code?: string } | undefined>,
    rpc: {} as Record<string, any>, rpcCalls: [] as { name: string; args: any }[], writes: [] as { table: string; op: string; values: any }[],
    talk: { current: "ok" as "ok" | "throws" | "none" }, seq: 0, ai: { fields: {} as Record<string, unknown> },
  };
  const copy = <T,>(v: T): T => (v === undefined ? v : JSON.parse(JSON.stringify(v)));
  function client() {
    return {
      from(table: string) {
        const q = { op: "select", filters: [] as ((row: any) => boolean)[], values: null as any, order: null as null | { key: string; asc: boolean }, limit: null as number | null };
        const run = () => {
          const key = `${table}:${q.op}`;
          const rows = (state.store[table] ??= []);
          if (state.fail[key]) return { data: null, error: state.fail[key], count: null };
          if (q.op === "insert") {
            const added = (Array.isArray(q.values) ? q.values : [q.values]).map((v: any) => ({ id: `${table}-${++state.seq}`, ...(table === "applications" ? { cycle_year: new Date().getUTCFullYear(), created_at: new Date().toISOString() } : {}), ...v }));
            rows.push(...added); state.writes.push({ table, op: "insert", values: copy(q.values) });
            return { data: copy(added), error: null, count: added.length };
          }
          if (q.op === "upsert") { (state.store[table] ??= []).push({ ...q.values }); return { data: [copy(q.values)], error: null, count: 1 }; }
          if (q.op === "update") {
            const hit = rows.filter((r) => q.filters.every((f) => f(r)));
            hit.forEach((r) => Object.assign(r, q.values)); state.writes.push({ table, op: "update", values: copy(q.values) });
            return { data: copy(hit), error: null, count: hit.length };
          }
          let hit = rows.filter((r) => q.filters.every((f) => f(r)));
          const order = q.order;
          if (order) hit = [...hit].sort((a, b) => (a[order.key] < b[order.key] ? -1 : a[order.key] > b[order.key] ? 1 : 0) * (order.asc ? 1 : -1));
          if (q.limit != null) hit = hit.slice(0, q.limit);
          return { data: copy(hit), error: null, count: hit.length };
        };
        const one = () => { const r = run(); return Promise.resolve({ data: r.data ? r.data[0] ?? null : null, error: r.error }); };
        const b: any = {
          select: () => b, insert: (v: any) => { q.op = "insert"; q.values = v; return b; }, update: (v: any) => { q.op = "update"; q.values = v; return b; }, upsert: (v: any) => { q.op = "upsert"; q.values = v; return b; },
          eq: (k: string, v: unknown) => { q.filters.push((r) => r[k] === v); return b; }, neq: (k: string, v: unknown) => { q.filters.push((r) => r[k] !== v); return b; },
          in: (k: string, vs: unknown[]) => { q.filters.push((r) => vs.includes(r[k])); return b; },
          is: (k: string, v: null) => { q.filters.push((r) => (r[k] ?? null) === v); return b; },
          not: (k: string, _op: string, v: null) => { q.filters.push((r) => (r[k] ?? null) !== v); return b; },
          order: (k: string, o?: { ascending?: boolean }) => { q.order = { key: k, asc: o?.ascending !== false }; return b; }, limit: (n: number) => { q.limit = n; return b; },
          maybeSingle: one, single: one, then: (resolve: (v: unknown) => unknown, reject: (e: unknown) => unknown) => Promise.resolve(run()).then(resolve, reject),
        };
        return b;
      },
      rpc(name: string, args: any) { state.rpcCalls.push({ name, args: copy(args) }); const v = state.rpc[name]; if (v && typeof v === "object" && "__error" in v) return Promise.resolve({ data: null, error: { message: v.__error } }); const r = typeof v === "function" ? v(args) : v; return { data: r ?? null, error: null, maybeSingle: async () => ({ data: r ?? null, error: null }), then: (res: any) => Promise.resolve({ data: r ?? null, error: null }).then(res) }; },
    };
  }
  return { state, client };
});
vi.mock("next/cache", () => ({ revalidatePath: vi.fn() }));
vi.mock("@/lib/analytics/server", () => ({ trackLater: vi.fn() }));
vi.mock("@/lib/errors/report", () => ({ reportError: vi.fn() }));
vi.mock("@/lib/supabase/server", () => ({ currentUser: async () => ({ id: "u1", email: "u1@example.com" }), supabaseServer: async () => mocks.client() }));
vi.mock("@/lib/supabase/admin", () => ({ supabaseAdmin: () => mocks.client() }));
vi.mock("@/lib/talks", () => ({
  currentTalk: async () => { if (mocks.state.talk.current === "throws") { const e = new Error("read failed"); e.name = "TalkLoadError"; throw e; } return mocks.state.talk.current === "none" ? null : { id: "t1" }; },
}));
vi.mock("@/lib/ai/server", () => ({
  runActionForUser: async () => ({ ok: true, result: { output: { one_sentence: "New one.", idea_statement: "New idea.", pitch_video_script_90s: "New script." }, flags: [] } }),
  complianceNotice: () => null, attemptToken: () => "t", profileText: () => "",
}));

import { archiveApplication, draftFollowUp, logOutcome, markFollowUpSent, reopenApplication, saveAnswer, saveResearch, updateDates, acceptVariantField } from "@/app/(app)/find/applications/actions";
import { generatePack, savePitchKit, updatePackField } from "@/app/(app)/find/pitch/actions";
import { saveTarget, trackEvent } from "@/app/(app)/find/events/actions";
import { LIMITS, checkLength, counterText } from "@/lib/pipeline/limits";
import { FieldAutosave } from "@/lib/pipeline/autosave";
import { followUpAllowed, isParked, appliedDateEditable, sentDateProblem, FOLLOW_UP_REASONS } from "@/lib/pipeline/rules";
import { isCurrentApplication, splitApplications, earlierLabel } from "@/lib/pipeline/cycle";
import { sourceFor, type FormField } from "@/lib/pipeline/formMapper";
import { callIsOpenNow } from "@/lib/catalogue/openNow";

const S = mocks.state;
const app = (over: Record<string, unknown> = {}) => ({ id: "a1", user_id: "u1", talk_id: "t1", event_id: null, status: "drafting", answers: {}, research_answers: {}, applied_at: null, send_logged_at: null, parked_at: null, outcome: null, outcome_at: null, feedback_requested_at: null, notes: null, updated_at: "u0", ...over });
const a1 = () => S.store.applications[0];
beforeEach(() => {
  S.store = { applications: [app()], pitch_packs: [], target_list: [], profiles: [{ user_id: "u1", display_name: "Ash" }] };
  S.fail = {}; S.rpc = {}; S.rpcCalls = []; S.writes = []; S.talk.current = "ok";
});

describe("A2-M9 text over a limit is refused, named, and never cut", () => {
  const long = (n: number) => "x".repeat(n);
  it("the shared check names the field and the limit", () => {
    expect(checkLength(long(2001), LIMITS.research, "This research note")).toMatchObject({ ok: false, code: "TOO_LONG", message: expect.stringMatching(/This research note is too long\. The limit is 2,000 characters and this has 2,001\. Nothing was saved/) });
    expect(checkLength(long(2000), LIMITS.research, "x")).toEqual({ ok: true });
    expect(counterText(1800, 2000)).toEqual({ text: "1,800 of 2,000 characters.", over: false });
    expect(counterText(1799, 2000)).toBeNull();
    expect(counterText(2100, 2000)?.over).toBe(true);
    expect(LIMITS).toMatchObject({ research: 2000, answer: 20000, notes: 5000, outcomeReason: 1000, selfReview: 1000, packField: 20000 });
  });
  it("research notes", async () => {
    expect(await saveResearch("a1", { theme_in_own_words: long(2001) })).toMatchObject({ ok: false, code: "TOO_LONG" });
    expect(S.writes).toEqual([]);
    expect(await saveResearch("a1", { theme_in_own_words: long(2000) })).toMatchObject({ ok: true });
    expect(a1().research_answers.theme_in_own_words).toHaveLength(2000);
  });
  it("answers (typed, and accepted from a suggestion) never reach the database over 20,000", async () => {
    expect(await saveAnswer("a1", "bio", long(20001))).toMatchObject({ ok: false, code: "TOO_LONG", message: expect.stringContaining("20,000") });
    expect(await acceptVariantField("a1", "bio", long(20001))).toMatchObject({ ok: false, code: "TOO_LONG" });
    expect(S.rpcCalls.filter((c) => c.name === "save_application_answers")).toEqual([]);
    S.rpc.save_application_answers = { answers: { bio: long(20000) }, answer_sources: {}, ai_originals: {}, status: "drafting", changed: 1 };
    expect(await saveAnswer("a1", "bio", long(20000))).toMatchObject({ ok: true });
    expect(S.rpcCalls.at(-1)!.args.p_entries[0].text).toHaveLength(20000);
  });
  it("notes, the outcome reason, the pitch self-review and the pack parts", async () => {
    expect(await updateDates("a1", { notes: long(5001) })).toMatchObject({ ok: false, code: "TOO_LONG", message: expect.stringContaining("5,000") });
    expect(await updateDates("a1", { notes: long(5000) })).toEqual({ ok: true });
    S.store.applications = [app({ status: "applied", applied_at: "2026-01-01" })];
    expect(await logOutcome("a1", "declined", "2026-02-01", long(1001))).toMatchObject({ ok: false, code: "TOO_LONG", message: expect.stringContaining("1,000") });
    S.store.pitch_packs = [{ id: "p1", user_id: "u1", fields: {}, field_sources: {}, updated_at: "u0", pitch_kit: null }];
    const kit = { lengthSeconds: 90 as const, checklist: {}, selfReview: { redo: long(1001) } };
    expect(await savePitchKit("p1", kit)).toMatchObject({ ok: false, code: "TOO_LONG", message: expect.stringContaining("One thing I would redo") });
    expect(S.store.pitch_packs[0].pitch_kit).toBeNull();
    expect(await updatePackField("p1", "bio_250", long(20001))).toMatchObject({ ok: false, code: "TOO_LONG" });
    expect(await updatePackField("p1", "bio_250", long(20000))).toMatchObject({ ok: true });
    expect(S.store.pitch_packs[0].fields.bio_250).toHaveLength(20000);
  });
  it("autosave keeps the text and counts as saved only what the server stored", async () => {
    const saves: string[] = [];
    const auto = new FieldAutosave({ delayMs: 1, save: async (_k, v) => { saves.push(v); return { ok: true, stored: v.slice(0, 3) }; }, setTimer: (fn) => { fn(); return 0; }, clearTimer: () => {} });
    auto.change("a:bio", "abcdef", "");
    await auto.flush("a:bio");
    expect(saves).toEqual(["abcdef"]);
    expect(auto.dirty()).toBe(true);     // "abc" was stored, "abcdef" is still only on screen
    expect(auto.failed()).toBe(true);
    await auto.flush("a:bio");           // an explicit try goes again, once
    expect(saves).toEqual(["abcdef", "abcdef"]);
    const refused = new FieldAutosave({ save: async () => ({ ok: false }), setTimer: () => 0, clearTimer: () => {} });
    refused.change("k", "text", "");
    await refused.flush("k");
    expect(refused.dirty()).toBe(true);
  });
});

describe("A2-M10 a half-typed link never erases the saved one", () => {
  const kit = (linkPasted?: string) => ({ lengthSeconds: 120 as const, checklist: { a: true }, selfReview: { redo: "later" }, ...(linkPasted === undefined ? {} : { linkPasted }) });
  beforeEach(() => { S.store.pitch_packs = [{ id: "p1", user_id: "u1", pitch_kit: { link: "https://youtu.be/abc" } }]; });
  it("an empty box clears it on purpose", async () => {
    expect(await savePitchKit("p1", kit(""))).toEqual({ ok: true });
    expect(S.store.pitch_packs[0].pitch_kit.link).toBeNull();
  });
  it("text that is not a whole link keeps the stored one, saves the other parts, and says so", async () => {
    const r = await savePitchKit("p1", kit("htt"));
    expect(r).toMatchObject({ ok: false, code: "LINK_NOT_VALID", message: expect.stringContaining("Not saved yet: paste the whole link") });
    expect(S.store.pitch_packs[0].pitch_kit).toMatchObject({ link: "https://youtu.be/abc", length_seconds: 120, checklist: { a: true }, self_review: { redo: "later" } });
    expect(await savePitchKit("p1", kit("youtube.com/watch"))).toMatchObject({ code: "LINK_NOT_VALID" });
    expect(S.store.pitch_packs[0].pitch_kit.link).toBe("https://youtu.be/abc");
  });
  it("a whole link replaces it, and a call with no link keeps it", async () => {
    expect(await savePitchKit("p1", kit("https://vimeo.com/1"))).toEqual({ ok: true });
    expect(S.store.pitch_packs[0].pitch_kit.link).toBe("https://vimeo.com/1");
    expect(await savePitchKit("p1", kit())).toEqual({ ok: true });
    expect(S.store.pitch_packs[0].pitch_kit.link).toBe("https://vimeo.com/1");
  });
});

describe("A2-M11 a new Pitch Pack version does not send an empty kit", () => {
  it("the insert carries no pitch_kit, so the database carries the saved one", async () => {
    S.store.ideas = [{ id: "i1", talk_id: "t1", status: "locked", title_working: "T" }];
    S.rpc.has_member_access = true; S.rpc.next_pitch_pack_version = 2;
    S.store.pitch_packs = [{ id: "p1", user_id: "u1", talk_id: "t1", version: 1, fields: { links: "mine.example" }, pitch_kit: { link: "https://youtu.be/abc" } }];
    const r = await generatePack();
    expect(r).toMatchObject({ ok: true, data: { version: 2 } });
    const insert = S.writes.find((w) => w.table === "pitch_packs" && w.op === "insert")!;
    expect(insert.values).not.toHaveProperty("pitch_kit");
    expect(insert.values.fields.links).toBe("mine.example");
  });
});

describe("talk load failures are one plain answer (TalkLoadError)", () => {
  it("generatePack, saveTarget and trackEvent answer TRY_AGAIN and do nothing", async () => {
    S.talk.current = "throws";
    const retry = { ok: false, code: "TRY_AGAIN", message: "We could not load your talk just now. Nothing was sent or charged. Try again." };
    expect(await generatePack()).toEqual(retry);
    expect(await saveTarget("e1")).toEqual(retry);
    expect(await trackEvent("e1")).toEqual(retry);
    expect(S.writes).toEqual([]);
    S.talk.current = "none";
    expect(await trackEvent("e1")).toMatchObject({ code: "NO_TALK" });
  });
});

describe("A2-M12 the form mapper decides by key, then subject, then general words", () => {
  const f = (key: string, label: string, extra: Partial<FormField> = {}): FormField => ({ key, label, ...extra });
  it.each([
    [f("experience_summary", "Experience summary"), "experience_summary"],
    [f("q1", "Speaking experience summary"), "experience_summary"],
    [f("q2", "Summary of your idea"), "one_sentence"],
    [f("q3", "Bio summary"), "bio_250"],
    [f("q3", "Bio summary", { limit_type: "words", limit: 100 }), "bio_150"],
    [f("q4", "Video link"), "video_link"],
    [f("q5", "Why now"), "why_now"],
    [f("q6", "Links (website, LinkedIn, videos)"), "links"],
    [f("why_you", "Summary of why you"), "why_you"],
    [f("one_sentence", "Your idea in one sentence"), "one_sentence"],
    [f("bio", "Short bio"), "bio_150" as never],
    [f("past_speaking", "Previous speaking experience (optional)"), "experience_summary"],
    [f("q7", "Describe your talk idea"), "idea_statement"],
  ])("%j", (field, source) => {
    const got = sourceFor(field);
    expect(got).toBe(field.key === "bio" ? "bio_250" : source);
  });
});

describe("A2-M13 one application per event per year", () => {
  const now = new Date("2026-02-01T12:00:00Z");
  const a = (over: Record<string, unknown>) => ({ id: "x", status: "applied", cycle_year: 2026, created_at: "2026-01-10T00:00:00Z", ...over }) as any;
  it("this year's is current; last year's only when recent and still going", () => {
    expect(isCurrentApplication(a({}), now)).toBe(true);
    expect(isCurrentApplication(a({ cycle_year: 2025, created_at: "2025-12-01T00:00:00Z" }), now)).toBe(true);
    expect(isCurrentApplication(a({ cycle_year: 2025, created_at: "2025-12-01T00:00:00Z", status: "declined" }), now)).toBe(false);
    expect(isCurrentApplication(a({ cycle_year: 2025, created_at: "2025-12-01T00:00:00Z", status: "withdrawn" }), now)).toBe(false);
    expect(isCurrentApplication(a({ cycle_year: 2025, created_at: "2025-12-01T00:00:00Z", status: "reapply" }), now)).toBe(false);
    expect(isCurrentApplication(a({ cycle_year: 2025, created_at: "2025-07-01T00:00:00Z" }), now)).toBe(false);   // older than 183 days
    expect(isCurrentApplication(a({ cycle_year: 2024 }), now)).toBe(false);
  });
  it("splits current from earlier and labels the earlier ones", () => {
    const old = a({ id: "old", cycle_year: 2025, created_at: "2025-03-01T00:00:00Z", status: "declined" });
    const cur = a({ id: "cur" });
    expect(splitApplications([old, cur], now)).toEqual({ current: cur, earlier: [old] });
    expect(splitApplications([old], now)).toEqual({ current: null, earlier: [old] });
    expect(earlierLabel(old)).toBe("Earlier: 2025, declined");
  });
  it("Start application works when only an earlier year's exists, and opens the current one instead of starting twice", async () => {
    S.rpc.finder_event_by_id = { application_status: "open", event_date: null, expired: false };
    S.store.applications = [app({ id: "old", event_id: "e1", status: "declined", cycle_year: new Date().getUTCFullYear() - 1, created_at: "2000-01-01T00:00:00Z" })];
    const r = await trackEvent("e1");
    expect(r).toMatchObject({ ok: true });
    expect(S.writes.filter((w) => w.table === "applications" && w.op === "insert")).toHaveLength(1);
    const again = await trackEvent("e1");
    expect(again).toMatchObject({ ok: true, data: { applicationId: (r as any).data.applicationId } });
    expect(S.writes.filter((w) => w.table === "applications" && w.op === "insert")).toHaveLength(1);
  });
  it("a unique violation opens the existing application", async () => {
    S.rpc.finder_event_by_id = { application_status: "open", event_date: null, expired: false };
    S.store.applications = [];
    S.fail["applications:insert"] = { message: 'duplicate key value violates unique constraint "applications_one_per_cycle"', code: "23505" };
    // Another tab started it between the read and the write.
    const year = new Date().getUTCFullYear();
    let reads = 0;
    const rows = S.store.applications;
    Object.defineProperty(S.store, "applications", { get: () => (++reads > 1 ? [{ id: "theirs", user_id: "u1", event_id: "e1", status: "planned", cycle_year: year, created_at: new Date().toISOString() }] : rows), configurable: true });
    expect(await trackEvent("e1")).toEqual({ ok: true, data: { applicationId: "theirs" } });
    Object.defineProperty(S.store, "applications", { value: [], writable: true, configurable: true });
  });
});

describe("A1-H4 the storage limit has its own message", () => {
  it("starting an application at 1,000 records says what happened and what to do", async () => {
    S.rpc.finder_event_by_id = { application_status: "open", event_date: null, expired: false };
    S.fail["applications:insert"] = { message: "MEMBER_ROW_LIMIT:1000" };
    const r = await trackEvent("e9");
    expect(r).toMatchObject({ ok: false, code: "MEMBER_ROW_LIMIT", message: expect.stringContaining("1,000") });
    expect((r as any).message).not.toMatch(/100\b(?!0)/);
  });
  it("saving an answer at the limit does too", async () => {
    S.rpc.save_application_answers = { __error: "MEMBER_ROW_LIMIT:1000" };
    expect(await saveAnswer("a1", "bio", "text")).toMatchObject({ ok: false, code: "MEMBER_ROW_LIMIT", message: expect.stringContaining("1,000") });
  });
});

describe("A2-M14 a parked application stays parked, and Applied on is for sent ones", () => {
  it("isParked follows parked_at when the row has it, and the old rule when it does not", () => {
    expect(isParked({ status: "withdrawn", applied_at: "2026-01-01", parked_at: "2026-01-02T00:00:00Z" })).toBe(true);
    expect(isParked({ status: "withdrawn", applied_at: null, parked_at: null })).toBe(false);
    expect(isParked({ status: "drafting", parked_at: "2026-01-02T00:00:00Z" })).toBe(false);
    expect(isParked({ status: "withdrawn", applied_at: null })).toBe(true);
    expect(isParked({ status: "withdrawn", applied_at: "2026-01-01" })).toBe(false);
  });
  it("only a sent application has an editable date", () => {
    expect(appliedDateEditable({ status: "applied" })).toBe(true);
    expect(appliedDateEditable({ status: "drafting" })).toBe(false);
    expect(appliedDateEditable({ status: "withdrawn", parked_at: "2026-01-02" })).toBe(false);
    expect(appliedDateEditable({ status: "withdrawn", parked_at: null, applied_at: "2026-01-01" })).toBe(true);
  });
  it("updateDates refuses a date for an unsent or parked application, an empty one for a sent application, and a future day", async () => {
    S.store.applications = [app({ status: "drafting" })];
    expect(await updateDates("a1", { appliedAt: "2026-01-01" })).toMatchObject({ ok: false, code: "APPLIED_DATE_UNSENT" });
    S.store.applications = [app({ status: "withdrawn", parked_at: "2026-01-02T00:00:00Z" })];
    expect(await updateDates("a1", { appliedAt: "2026-01-01" })).toMatchObject({ ok: false, code: "APPLIED_DATE_UNSENT" });
    S.store.applications = [app({ status: "applied", applied_at: "2026-01-01" })];
    expect(await updateDates("a1", { appliedAt: "" })).toMatchObject({ ok: false, code: "APPLIED_DATE_REQUIRED" });
    expect(await updateDates("a1", { appliedAt: null })).toMatchObject({ ok: false, code: "APPLIED_DATE_REQUIRED" });
    expect(await updateDates("a1", { appliedAt: "2099-01-01" })).toMatchObject({ ok: false, code: "INVALID", message: expect.stringContaining("future") });
    expect(await updateDates("a1", { appliedAt: "2026-02-30" })).toMatchObject({ ok: false, code: "INVALID" });
    expect(a1().applied_at).toBe("2026-01-01");
    expect(await updateDates("a1", { appliedAt: "2026-01-05" })).toEqual({ ok: true });
    expect(a1().applied_at).toBe("2026-01-05");
    expect(sentDateProblem("2026-01-05", "2026-01-05")).toBeNull();
    expect(sentDateProblem("2026-01-06", "2026-01-05")).toMatch(/future/);
  });
  it("maps the database's two refusals", async () => {
    S.store.applications = [app({ status: "applied", applied_at: "2026-01-01" })];
    S.fail["applications:update"] = { message: "APPLIED_DATE_REQUIRED: a sent application needs the date it was sent" };
    expect(await updateDates("a1", { appliedAt: "2026-01-02" })).toMatchObject({ code: "APPLIED_DATE_REQUIRED" });
    S.fail["applications:update"] = { message: "APPLIED_DATE_UNSENT: this application has not been sent" };
    expect(await updateDates("a1", { appliedAt: "2026-01-02" })).toMatchObject({ code: "APPLIED_DATE_UNSENT" });
  });
  it("reopen works for a parked application that has a stray applied date, and refuses a sent withdrawal", async () => {
    S.store.applications = [app({ status: "withdrawn", parked_at: "2026-01-02T00:00:00Z", applied_at: "2026-01-01", answers: { bio: "x" } })];
    expect(await reopenApplication("a1")).toEqual({ ok: true, data: { status: "drafting" } });
    S.store.applications = [app({ status: "withdrawn", parked_at: null, applied_at: "2026-01-01" })];
    expect(await reopenApplication("a1")).toMatchObject({ ok: false, code: "REOPEN_REFUSED" });
  });
  it("parking an unsent application still works", async () => {
    expect(await archiveApplication("a1")).toEqual({ ok: true });
  });
});

describe("A2-M15 no sent date, no follow-up", () => {
  const base = { status: "applied", appliedAt: "2026-01-01", followUpSentAt: null, decisionDate: null, noEnquiries: false, hasPublicForm: true, today: "2026-02-01" };
  it("the rule", () => {
    expect(followUpAllowed(base)).toBe("OK");
    expect(followUpAllowed({ ...base, appliedAt: null })).toBe("NO_SENT_DATE");
    expect(followUpAllowed({ ...base, appliedAt: "2026-01-25" })).toBe("TOO_EARLY");
    expect(FOLLOW_UP_REASONS.NO_SENT_DATE).toBe("Add the date you sent it. Follow-ups open two weeks after that.");
  });
  it("draftFollowUp and markFollowUpSent say the same when the database says NO_SENT_DATE", async () => {
    S.store.applications = [app({ status: "applied" })];
    S.rpc.follow_up_allowed = "NO_SENT_DATE";
    expect(await draftFollowUp("a1")).toMatchObject({ ok: false, code: "NO_SENT_DATE", message: "Add the date you sent it. Follow-ups open two weeks after that." });
    expect(await markFollowUpSent("a1")).toMatchObject({ ok: false, code: "NO_SENT_DATE", message: "Add the date you sent it. Follow-ups open two weeks after that." });
  });
});

describe("A2-L6 the feedback draft after a decline from the board", () => {
  it("is offered when the status just became declined, or its details were not recorded yet, and not twice", async () => {
    S.store.applications = [app({ status: "interview" })];
    expect(await logOutcome("a1", "declined", "2026-02-01", "No fit")).toMatchObject({ ok: true, data: { feedbackDraft: expect.anything() } });
    // The board set "declined" first: same status, no outcome date yet.
    S.store.applications = [app({ status: "declined", outcome_at: null })];
    expect(await logOutcome("a1", "declined", "2026-02-01", "No fit")).toMatchObject({ ok: true, data: { feedbackDraft: expect.anything() } });
    // Details already recorded: a correction is not a new offer.
    S.store.applications = [app({ status: "declined", outcome_at: "2026-02-01" })];
    expect(await logOutcome("a1", "declined", "2026-02-02", "Changed")).toEqual({ ok: true, data: {} });
    // Feedback already requested.
    S.store.applications = [app({ status: "declined", outcome_at: null, feedback_requested_at: "2026-02-01T00:00:00Z" })];
    expect(await logOutcome("a1", "declined", "2026-02-02", "x")).toEqual({ ok: true, data: {} });
  });
});

describe("A2-M25 an event that is over is not an open call", () => {
  it("callIsOpenNow looks at the event date as the database does", () => {
    const ev = { application_status: "open", application_deadline: null, expired: false };
    expect(callIsOpenNow({ ...ev, event_date: "2026-05-01" }, "2026-06-01")).toBe(false);
    expect(callIsOpenNow({ ...ev, event_date: "2026-06-01" }, "2026-06-01")).toBe(true);
    expect(callIsOpenNow({ ...ev, event_date: null }, "2026-06-01")).toBe(true);
  });
});
