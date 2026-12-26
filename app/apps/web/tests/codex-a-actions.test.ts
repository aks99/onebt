import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { beforeEach, describe, expect, it, vi } from "vitest";
import type { SupabaseClient } from "@supabase/supabase-js";
import { acceptVariantField, prefillFromPack, saveAnswer } from "@/app/(app)/find/applications/actions";
import { datePlanFromLaunch, setPublication } from "@/app/(app)/amplify/actions";
import { keepBoth } from "@/app/(app)/curate/actions";
import { GET as runReminders } from "@/app/api/cron/reminders/route";
import { POST as amplifyPost } from "@/app/api/phase2/amplify/route";
import { datePlan, insertLink, planDateEdits, type CopyKit, type PlanItem } from "@/lib/amplify/rules";
import { pairKey, undecidedPairs } from "@/lib/catalogue/dedup";
import { runImport, type ImportInput } from "@/lib/catalogue/import";
import { DEFAULT_FORM_FIELDS, OWN_WORDS_MAX_AI_SHARE, aiShareKept, prefill } from "@/lib/pipeline/formMapper";
import { authorship } from "@/lib/pipeline/rules";
import { loadJourneyInput, type Talk } from "@/lib/talks";

// Codex integrated audit, Loop 1, Batch A: findings 10, 11, 15, 16, 17, 18, 22, 24, 41 and 42.
// The database is replaced. The actions, routes and helpers are the real ones. Where a fake stands in for a database
// function of migration 34 it follows that function, which is checked against PostgreSQL in
// packages/db/tests/codex_integrated_audit_checks.sql.

const mocks = vi.hoisted(() => ({
  from: vi.fn(), rpc: vi.fn(), adminFrom: vi.fn(), adminRpc: vi.fn(), revalidate: vi.fn(), reportError: vi.fn(),
  sendMail: { current: null as null | ((mail: { to: string; idempotencyKey?: string }) => Promise<{ ok: boolean }>) },
  emails: {} as Record<string, string | null>,
}));
vi.mock("next/cache", () => ({ revalidatePath: mocks.revalidate }));
vi.mock("@/lib/analytics/server", () => ({ trackLater: vi.fn() }));
vi.mock("@/lib/supabase/server", () => ({
  currentUser: async () => ({ id: "member", email: "member@example.com" }),
  supabaseServer: async () => ({ from: mocks.from, rpc: mocks.rpc }),
}));
vi.mock("@/lib/supabase/admin", () => ({ supabaseAdmin: () => ({ from: mocks.adminFrom, rpc: mocks.adminRpc }) }));
vi.mock("@/lib/ai/server", async (load) => ({ ...await load<typeof import("@/lib/ai/server")>(), runActionForUser: vi.fn() }));
vi.mock("@/lib/roles", () => ({ assertCurator: async () => ({ userId: "curator" }) }));
vi.mock("@/lib/phase2-gate", () => ({ phase2Gate: async () => ({ ok: true }) }));
vi.mock("@/lib/security/cron", () => ({ cronAuthorized: () => true }));
vi.mock("@/lib/errors/report", () => ({ reportError: mocks.reportError }));
vi.mock("@/lib/email/recipient", () => ({ memberEmail: async (_db: unknown, userId: string) => mocks.emails[userId] ?? null }));
vi.mock("@/lib/email/notify", () => ({ notifyMember: async () => ({ sent: false }) }));
vi.mock("@/lib/email/send", async (load) => {
  const actual = await load<typeof import("@/lib/email/send")>();
  return { ...actual, sendMail: (...args: Parameters<typeof actual.sendMail>) => (mocks.sendMail.current ? mocks.sendMail.current(args[1]) : actual.sendMail(...args)) };
});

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
const rpcCalls = (name: string, fn = mocks.rpc) => fn.mock.calls.filter(([n]) => n === name).map(([, args]) => args);

beforeEach(() => {
  vi.resetAllMocks();
  mocks.rpc.mockResolvedValue({ data: null, error: null });
  mocks.adminRpc.mockResolvedValue({ data: null, error: null });
  mocks.sendMail.current = null; mocks.emails = {};
});

// ---------------------------------------------------------------------------------------------------
// Findings 10 and 24: applications
// ---------------------------------------------------------------------------------------------------
describe("finding 10: accepting a suggestion is guarded like a typed edit", () => {
  const app = { id: "a1", user_id: "member", talk_id: "t1", event_id: "e1", events: { ai_policy: "allowed" } };
  const saved = { answers: { bio: "Suggested bio." }, answer_sources: { bio: "llm" }, ai_originals: { bio: "Suggested bio." }, status: "drafting", changed: 1 };

  it("sends the answer the screen last knew, so the database can refuse a stale tab", async () => {
    mocks.from.mockReturnValue(table({ data: app }));
    mocks.rpc.mockResolvedValue({ data: saved, error: null });
    expect(await acceptVariantField("a1", "bio", "Suggested bio.", "What this tab last saw.")).toEqual({ ok: true });
    expect(rpcCalls("save_application_answers")).toEqual([{ p_application: "a1", p_only_empty: false,
      p_entries: [{ key: "bio", text: "Suggested bio.", source: "llm", ai_original: "Suggested bio.", expected: "What this tab last saw." }] }]);
  });

  it("a newer answer saved in another tab is not replaced: the member is told to reload", async () => {
    mocks.from.mockReturnValue(table({ data: app }));
    mocks.rpc.mockResolvedValue({ data: null, error: { message: "ANSWER_CONFLICT" } });
    expect(await acceptVariantField("a1", "bio", "Suggested bio.", "An older answer.")).toEqual({ ok: false, code: "ANSWER_CONFLICT", message: "This answer changed in another tab. Reload to see the latest." });
  });

  it("a call that comes without the known answer can only fill an answer that is still empty", async () => {
    mocks.from.mockReturnValue(table({ data: app }));
    mocks.rpc.mockResolvedValue({ data: saved, error: null });
    await acceptVariantField("a1", "bio", "Suggested bio.");
    expect(rpcCalls("save_application_answers")[0].p_entries[0]).toHaveProperty("expected", "");
  });

  it("both suggestion buttons on the screen go through the guarded helper", () => {
    const screen = read("components/pipeline/ApplicationDetail.tsx");
    // The action is named twice: in the import and inside the one helper that sends `expected`.
    expect(screen.match(/acceptVariantField\(/g)).toHaveLength(1);
    expect(screen).toContain("const r = await acceptVariantField(app.id, key, text, expected);");
    expect(screen).toContain('run("Accept", acceptField(f.key, pv.text),');
    expect(screen).toContain('run("Accept", acceptField(rw.field, rw.text),');
  });
});

describe("finding 24: a typed edit is one guarded save, with no second write to correct the source", () => {
  it("the source is left to the database and the save is never repeated without `expected`", async () => {
    // The answer the database returns shows an AI original this tab had not seen: the case that used to trigger
    // a second, unguarded write.
    mocks.rpc.mockResolvedValue({ data: { answers: { bio: "AI bio, edited." }, answer_sources: { bio: "ai_assisted" }, ai_originals: { bio: "AI bio." }, status: "drafting", changed: 1 }, error: null });
    const r = await saveAnswer("a1", "bio", "AI bio, edited.", "AI bio.");
    expect(r).toMatchObject({ ok: true });
    expect(rpcCalls("save_application_answers")).toEqual([{ p_application: "a1", p_only_empty: false, p_entries: [{ key: "bio", text: "AI bio, edited.", source: "auto", expected: "AI bio." }] }]);
    // Nothing is read first either: there is no gap between a read and the save for another tab to use.
    expect(mocks.from).not.toHaveBeenCalled();
    // The share of the member's own words comes from what the database stored.
    expect(r.ok && r.data?.yourWords).toBe(authorship({ bio: "AI bio, edited." }, { bio: "ai_assisted" }, { bio: "AI bio." }).your_words_pct);
  });
  it("a conflict and a missing application are reported from that one call", async () => {
    mocks.rpc.mockResolvedValue({ data: null, error: { message: "ANSWER_CONFLICT" } });
    expect(await saveAnswer("a1", "bio", "Mine.", "Stale.")).toMatchObject({ ok: false, code: "ANSWER_CONFLICT" });
    mocks.rpc.mockResolvedValue({ data: null, error: { message: "APPLICATION_NOT_FOUND" } });
    expect(await saveAnswer("missing", "bio", "Mine.", "")).toEqual({ ok: false, code: "NOT_FOUND", message: "That application is not here." });
    expect(mocks.rpc).toHaveBeenCalledTimes(2);
  });
});

// ---------------------------------------------------------------------------------------------------
// Finding 11: Pitch Pack attribution
// ---------------------------------------------------------------------------------------------------
describe("finding 11: a small edit to an AI-written Pitch Pack field does not make it the member's own", () => {
  const bioField = DEFAULT_FORM_FIELDS.filter((f) => f.key === "bio");
  const aiBio = "Dr. Maya Chen is a surgeon in Leeds who studies why hospital checklists fail. She has led safety programmes in twelve hospitals and writes about teamwork under pressure.";
  const edited = aiBio.replace("Leeds", "York");   // one word changed in Pitch Studio, which marks the whole field "user"
  const ownBio = "I have spent twenty years in operating theatres. I teach nurses and junior doctors to stop the room when something looks wrong.";

  it("the edited field is an edited AI draft that keeps the AI text as its original", () => {
    const pre = prefill(bioField, { bio_150: edited }, { bio_150: "user" }, { bio_150: aiBio });
    expect(pre.sources.bio).toBe("ai_assisted");
    expect(pre.originals.bio).toBe(aiBio);
    // The meter then measures it: almost all of it is still the AI's wording, not 100% typed.
    const split = authorship({ bio: pre.answers.bio }, { bio: pre.sources.bio }, pre.originals);
    expect(split.your_words_pct).toBeLessThan(10);
  });
  it("a field the member wrote themselves is still theirs, and unchanged AI text is still the AI's", () => {
    expect(aiShareKept(edited, aiBio)).toBeGreaterThan(0.9);
    expect(aiShareKept(ownBio, aiBio)).toBeLessThan(OWN_WORDS_MAX_AI_SHARE);
    const own = prefill(bioField, { bio_150: ownBio }, { bio_150: "user" }, { bio_150: aiBio });
    expect(own.sources.bio).toBe("user"); expect(own.originals.bio).toBeUndefined();
    expect(prefill(bioField, { bio_150: aiBio }, { bio_150: "user" }, { bio_150: aiBio }).sources.bio).toBe("llm");
    // A pack with no AI text for the field (written before ai_fields existed, or a member-only field) is the member's.
    expect(prefill(bioField, { bio_150: ownBio }, { bio_150: "user" }, {}).sources.bio).toBe("user");
    expect(aiShareKept("", aiBio)).toBe(0); expect(aiShareKept(ownBio, "")).toBe(0);
  });

  const pack = (fields: Record<string, string>) => ({ fields, ai_fields: { bio_150: aiBio }, field_sources: { bio_150: "user" } });
  const tables = (policy: string, packRow: unknown) => mocks.from.mockImplementation((name: string) =>
    name === "applications" ? table({ data: { id: "a1", user_id: "member", talk_id: "t1", event_id: "e1", events: { ai_policy: policy, form_fields: bioField } } }) : table({ data: packRow }));

  it("it is not copied into an application whose organizer prohibits AI drafting", async () => {
    tables("prohibited", pack({ bio_150: edited }));
    expect(await prefillFromPack("a1")).toMatchObject({ ok: false, code: "AI_PROHIBITED_BY_ORGANIZER" });
    expect(mocks.rpc).not.toHaveBeenCalled();
    // The member's own words still are.
    tables("prohibited", pack({ bio_150: ownBio }));
    mocks.rpc.mockResolvedValue({ data: { answers: {}, answer_sources: {}, ai_originals: {}, status: "drafting", changed: 1 }, error: null });
    expect(await prefillFromPack("a1")).toEqual({ ok: true, data: { filled: 1 } });
    expect(rpcCalls("save_application_answers")[0].p_entries).toEqual([{ key: "bio", text: ownBio, source: "user", ai_original: "" }]);
  });
  it("where AI drafting is allowed it is copied as an edited AI draft, with the AI text as the original", async () => {
    tables("allowed", pack({ bio_150: edited }));
    mocks.rpc.mockResolvedValue({ data: { answers: {}, answer_sources: {}, ai_originals: {}, status: "drafting", changed: 1 }, error: null });
    await prefillFromPack("a1");
    expect(rpcCalls("save_application_answers")[0].p_entries).toEqual([{ key: "bio", text: edited, source: "ai_assisted", ai_original: aiBio }]);
  });
});

// ---------------------------------------------------------------------------------------------------
// Findings 16 and 17: the launch plan and the copy kit
// ---------------------------------------------------------------------------------------------------
// talks.published_url, launch_plans.plan and launch_plans.copy_kit in memory. set_publication and
// save_launch_plan_dates behave as migration 34 defines them.
function launchStore(start: { url: string | null; plan?: PlanItem[]; kit?: CopyKit; failKit?: () => boolean; beforeDates?: () => void }) {
  const state = { url: start.url, plan: (start.plan ?? []).map((i) => ({ ...i })), kit: { ...(start.kit ?? {}) } as CopyKit, calls: [] as string[] };
  mocks.from.mockImplementation((name: string) => table({ data: name === "talks" ? { published_url: state.url } : { plan: state.plan.map((i) => ({ ...i })), copy_kit: { ...state.kit } } }));
  mocks.rpc.mockImplementation(async (name: string, args: any) => {
    state.calls.push(name);
    if (name === "set_publication") {
      // The link being replaced is written into a kit that does not yet remember which link it carries.
      if (state.url && state.url !== args.p_url && Object.keys(state.kit).length && !state.kit.applied_url) state.kit = { ...state.kit, applied_url: state.url };
      state.url = args.p_url;
      return { data: null, error: null };
    }
    // Migration 39: the kit is written through save_launch_kit, which answers with what it did.
    if (name === "save_launch_kit") {
      if (start.failKit?.()) return { data: null, error: { message: "timeout" } };
      if (args.p_link !== state.url) return { data: "link_changed", error: null };
      if (args.p_seen && JSON.stringify(args.p_seen) !== JSON.stringify(state.kit)) return { data: "changed", error: null };
      state.kit = args.p_value;
      return { data: "saved", error: null };
    }
    if (name === "save_launch_text") {
      if (start.failKit?.()) return { data: null, error: { message: "timeout" } };
      state.kit = args.p_value;
      return { data: null, error: null };
    }
    if (name === "save_launch_plan_dates") {
      start.beforeDates?.();
      let matched = 0;
      state.plan = state.plan.map((item) => {
        const d = (args.p_dates as { id: string; from: string; when: string }[]).find((x) => x.id === item.id && x.from === item.when);
        if (!d) return item;
        matched++; return { ...item, when: d.when };
      }).sort((a, b) => a.when.localeCompare(b.when));
      return { data: matched, error: null };
    }
    if (name === "save_launch_plan") { state.plan = args.p_items; return { data: null, error: null }; }
    return { data: null, error: null };
  });
  return state;
}
const A = "https://youtu.be/aaaaaaAAAA1", B = "https://www.youtube.com/watch?v=bbbbbbBBBB2";

describe("finding 16: saving a corrected link again after a failed copy update takes the old link out", () => {
  // A kit saved before the kit remembered its link: it carries A in its text and has no applied_url.
  const legacyKit: CopyKit = { personal_email: `Hello. Watch it here: ${A}`, linkedin_post: `My talk is up.\n${A}` };

  it("the retry replaces the old link, because the kit was told which link it carried when the talk's link changed", async () => {
    let fail = true;
    const state = launchStore({ url: A, kit: legacyKit, failKit: () => fail });
    expect(await setPublication("talk", { state: "published", url: B })).toMatchObject({ ok: false, code: "PARTIAL_SAVE" });
    // The talk carries B, the copy still carries A, and the kit now says so.
    expect(state.url).toBe(B); expect(state.kit.applied_url).toBe(A); expect(state.kit.personal_email).toContain(A);

    fail = false;
    expect(await setPublication("talk", { state: "published", url: B })).toEqual({ ok: true, data: { published: true } });
    expect(JSON.stringify(state.kit)).not.toContain(A);
    expect(state.kit).toMatchObject({ applied_url: B, personal_email: `Hello. Watch it here: ${B}`, linkedin_post: `My talk is up.\n${B}` });
  });
  it("without that record the same retry would have left both links in the copy", () => {
    // What the retry had to go on before: the talk already carries B, so B is also the 'previous' link.
    const stale = insertLink(legacyKit, B, B);
    expect(stale.personal_email).toContain(A); expect(stale.personal_email).toContain(B);
    // With the record, the old link is replaced.
    expect(insertLink({ ...legacyKit, applied_url: A }, B, B).personal_email).toBe(`Hello. Watch it here: ${B}`);
  });
});

describe("finding 17: dating a plan cannot undo a tick or a wording edit made meanwhile", () => {
  const plan: PlanItem[] = [
    { id: "i1", when: "launch day", text: "Post the link", phase: "launch", done: false },
    { id: "i2", when: "launch day + 2", text: "Reply to comments", phase: "first_48h", done: false },
    { id: "i3", when: "2027-01-02", text: "Tell the organizer", phase: "before" as PlanItem["phase"], done: true },
  ];

  it("only the day of each relative item is worked out, by id, with the day it had", () => {
    expect(planDateEdits(plan, "2027-01-04")).toEqual([
      { id: "i1", from: "launch day", when: "2027-01-04" },
      { id: "i2", from: "launch day + 2", when: "2027-01-06" },
    ]);
    // The same days the whole-plan helper gives; nothing for a plan that is already dated.
    expect(planDateEdits(plan, "2027-01-04").map((d) => d.when).sort()).toEqual(datePlan(plan, "2027-01-04").filter((i) => i.id !== "i3").map((i) => i.when).sort());
    expect(planDateEdits(datePlan(plan, "2027-01-04"), "2027-02-01")).toEqual([]);
  });

  it("a tick and a wording edit saved in another tab between the read and the save are kept", async () => {
    const state = launchStore({ url: B, plan, beforeDates: () => {
      // Another tab, after this request read the plan and before it saved the days.
      state.plan = state.plan.map((i) => (i.id === "i1" ? { ...i, done: true } : i.id === "i2" ? { ...i, text: "Reply to every comment" } : i));
    } });
    expect(await datePlanFromLaunch("talk", "2027-01-04")).toEqual({ ok: true });
    expect(state.plan.find((i) => i.id === "i1")).toMatchObject({ when: "2027-01-04", done: true });
    expect(state.plan.find((i) => i.id === "i2")).toMatchObject({ when: "2027-01-06", text: "Reply to every comment" });
    // The plan read at the start is never written back.
    expect(state.calls).toEqual(["save_launch_plan_dates"]);
    expect(rpcCalls("save_launch_plan_dates")).toEqual([{ p_talk: "talk", p_dates: [{ id: "i1", from: "launch day", when: "2027-01-04" }, { id: "i2", from: "launch day + 2", when: "2027-01-06" }] }]);
  });

  it("publishing dates the plan the same way", async () => {
    const state = launchStore({ url: null, plan, beforeDates: () => { state.plan = state.plan.map((i) => (i.id === "i2" ? { ...i, done: true } : i)); } });
    expect(await setPublication("talk", { state: "published", url: B })).toEqual({ ok: true, data: { published: true } });
    expect(state.calls).toEqual(["set_publication", "save_launch_plan_dates"]);
    expect(state.plan.find((i) => i.id === "i2")).toMatchObject({ done: true });
    expect(state.plan.every((i) => /^\d{4}-\d{2}-\d{2}$/.test(i.when))).toBe(true);
  });

  it("a plan replaced or dated elsewhere in the meantime is reported, not overwritten", async () => {
    const state = launchStore({ url: B, plan, beforeDates: () => { state.plan = [{ id: "new", when: "launch day", text: "A new plan", phase: "launch" }]; } });
    expect(await datePlanFromLaunch("talk", "2027-01-04")).toEqual({ ok: false, code: "PLAN_CHANGED", message: "The plan changed since you opened it. Reload the page, then date it again." });
    expect(state.plan).toEqual([{ id: "new", when: "launch day", text: "A new plan", phase: "launch" }]);
  });
});

// ---------------------------------------------------------------------------------------------------
// Finding 18: the first clip plan
// ---------------------------------------------------------------------------------------------------
describe("finding 18: two first saves of a clip plan cannot both succeed", () => {
  const talk = { id: "talk", publication: "published", published_url: B };
  const clip = { title: "t", start_cue: "s", end_cue: "e", duration_seconds: 40, hook: "h", quotable_line: "q", post_text: "p" };
  const post = (payload: unknown) => amplifyPost(new Request("https://example.com/api", { method: "POST", body: JSON.stringify({ resource: "clip_plan", talkId: "talk", payload }) }));

  it("the tab that loses the insert to the unique index is told the plan changed, and gets no id of its own", async () => {
    // Both tabs read "no plan". The other tab's insert landed first; this one hits clip_plans_one_per_talk.
    const plans = table({ data: null }, { data: null, error: { message: 'duplicate key value violates unique constraint "clip_plans_one_per_talk"', code: "23505" } });
    mocks.from.mockImplementation((name: string) => (name === "clip_plans" ? plans : table({ data: name === "feature_flags" ? { enabled: true } : talk })));
    const response = await post({ clips: [clip], plan_id: null, revision: null });
    expect(response.status).toBe(409);
    expect(await response.json()).toEqual({ error: "CLIP_PLAN_CHANGED" });
    expect(plans.insert).toHaveBeenCalledTimes(1);
  });
  it("any other insert failure is still a failed save, and the first save still works", async () => {
    const failing = table({ data: null }, { data: null, error: { message: "permission denied", code: "42501" } });
    mocks.from.mockImplementation((name: string) => (name === "clip_plans" ? failing : table({ data: name === "feature_flags" ? { enabled: true } : talk })));
    expect(await (await post({ clips: [clip], plan_id: null, revision: null })).json()).toEqual({ error: "SAVE_FAILED" });
    const plans = table({ data: null }, { data: { id: "p1", revision: 1, clips: [clip] } });
    mocks.from.mockImplementation((name: string) => (name === "clip_plans" ? plans : table({ data: name === "feature_flags" ? { enabled: true } : talk })));
    expect(await (await post({ clips: [clip], plan_id: null, revision: null })).json()).toEqual({ ok: true, id: "p1", revision: 1, clips: [clip] });
  });
});

// ---------------------------------------------------------------------------------------------------
// Findings 15 and 22: the curator's queues
// ---------------------------------------------------------------------------------------------------
describe("finding 22: keeping one pair leaves every other pair on the list", () => {
  const row = (id: string, candidate_id: string) => ({ id, candidate_id, name: id, candidate_name: candidate_id });

  it("only the decided pair is left out, whichever of its two events is listed first", () => {
    // A and B are flagged; C is not. B resembles both A and C.
    const rows = [row("A", "B"), row("B", "A"), row("B", "C")];
    expect(undecidedPairs(rows, [])).toEqual(rows);
    expect(undecidedPairs(rows, [{ event_a: "A", event_b: "B" }])).toEqual([row("B", "C")]);
    expect(undecidedPairs(rows, [{ event_a: "B", event_b: "A" }])).toEqual([row("B", "C")]);
    expect(pairKey("B", "A")).toBe(pairKey("A", "B"));
  });
  it("the action stores a decision for the pair and never clears a review flag itself", async () => {
    mocks.adminRpc.mockResolvedValue({ data: true, error: null });
    expect(await keepBoth("A", "B")).toEqual({ ok: true });
    expect(mocks.adminRpc).toHaveBeenCalledExactlyOnceWith("keep_both_events", { p_event: "A", p_other: "B", p_actor: "curator" });
    expect(mocks.adminFrom).not.toHaveBeenCalled();
  });
  it("without a pair there is nothing to decide", async () => {
    for (const other of [undefined, "", "A"]) expect(await keepBoth("A", other)).toMatchObject({ ok: false, code: "CONFLICT" });
    expect(mocks.adminRpc).not.toHaveBeenCalled();
  });
  it("the duplicates tab reads the stored decisions and lists what is left", () => {
    const page = read("app/(app)/curate/page.tsx");
    expect(page).toContain('db.from("event_dedup_decisions").select("event_a, event_b")');
    expect(page).toContain("<DedupPanel rows={undecidedPairs(rows, (decisions ?? []) as PairDecision[])} />");
  });
});

describe("finding 15: a queued call change remembers the event it was queued for", () => {
  const db = { from: mocks.adminFrom, rpc: mocks.adminRpc } as unknown as SupabaseClient;
  const opts = { kind: "csv_upload" as const, sourceId: null, label: "test", actorId: "curator", now: new Date("2026-12-24T10:00:00Z") };
  const file = (r: Record<string, string>) => ({ headers: Object.keys(r), rows: [r] });
  const input = (parts: Partial<ImportInput>): ImportInput => ({ events: null, organizers: null, calls: null, ...parts });
  const event = { id: "event-uuid", tedx_event_id: "x-1", application_status: "open", application_deadline: "2027-01-31", form_url: "https://old.example/form", curator_verified: true };
  const call = { id: "call-row", call_id: "x-1-2027", event_id: "event-uuid", call_status: "open", deadline: "2027-01-31", application_form_url: "https://old.example/form", confidence: 0.9, needs_review: false };
  // Low confidence and not verified: the new deadline waits for a curator.
  const callRow = { call_id: "x-1-2027", tedx_event_id: "x-1", call_status: "open", deadline: "2027-02-15", application_form_url: "https://old.example/form", confidence: "0.3" };
  function catalogue(map: Record<string, ReturnType<typeof table>>) {
    const all: Record<string, ReturnType<typeof table>> = { crawler_runs: table({ data: { id: "run" } }), ...map };
    mocks.adminFrom.mockImplementation((name: string) => all[name] ?? (all[name] = table({ data: null })));
    mocks.adminRpc.mockImplementation(async (name: string) => ({ data: name === "apply_call_import" ? "ok" : null, error: null }));
    return all;
  }
  const diffRows = (diffs: ReturnType<typeof table>) => diffs.insert.mock.calls.flatMap(([rows]: [any[]]) => rows);

  it("every change to a call is stored with the event it was compared against", async () => {
    const tables = catalogue({ application_calls: table({ data: [call] }), events: table({ data: event }), import_diffs: table({ data: null }) });
    await runImport(db, input({ calls: file(callRow) }), opts);
    const rows = diffRows(tables.import_diffs).filter((r: any) => r.entity === "call");
    expect(rows.length).toBeGreaterThan(0);
    expect(rows.find((r: any) => r.field === "deadline")).toMatchObject({ status: "pending", event_id: "event-uuid", record_key: "x-1-2027" });
    expect(rows.every((r: any) => r.event_id === "event-uuid")).toBe(true);
  });
  it("a queued move of the call names the event it is moving from", async () => {
    const tables = catalogue({ application_calls: table({ data: [{ ...call, event_id: "other-event-uuid" }] }), events: table({ data: event }), import_diffs: table({ data: null }) });
    await runImport(db, input({ calls: file(callRow) }), opts);
    expect(diffRows(tables.import_diffs)).toEqual([expect.objectContaining({ entity: "call", field: "event_id", event_id: "other-event-uuid", status: "pending" })]);
  });
});

// ---------------------------------------------------------------------------------------------------
// Finding 41: reminders
// ---------------------------------------------------------------------------------------------------
describe("finding 41: two runs at the same moment send one reminder", () => {
  const run = () => runReminders(new Request("https://example.org/api/cron/reminders"));
  const reapplyRow = { user_id: "u1", application_id: "app-1", event_name: "TEDxPune", reapply_at: "2026-12-20" };

  // claim_member_reminder and finish_member_reminder as migration 34 defines them: one claim per reminder and date.
  function reminderDb(opts: { claimError?: boolean } = {}) {
    const state = { claims: new Set<string>(), log: [] as string[], sent: [] as { to: string; idempotencyKey?: string }[] };
    mocks.emails = { u1: "u1@example.org" };
    mocks.sendMail.current = async (mail) => { await Promise.resolve(); state.sent.push({ to: mail.to, idempotencyKey: mail.idempotencyKey }); return { ok: true }; };
    mocks.adminFrom.mockImplementation(() => table({ data: null }));
    mocks.adminRpc.mockImplementation(async (name: string, args?: { p_kind: string; p_subject: string; p_due: string; p_sent?: boolean }) => {
      const key = args ? `${args.p_kind}:${args.p_subject}:${args.p_due}` : "";
      // Both runs ask who is due before either has claimed anything: both are told the same reminder.
      if (name === "reapply_reminders_due") return { data: state.log.includes("reapply:app-1:2026-12-20") ? [] : [reapplyRow], error: null };
      if (name === "claim_member_reminder") {
        if (opts.claimError) return { data: null, error: { message: "database down" } };
        const free = !state.claims.has(key) && !state.log.includes(key);
        if (free) state.claims.add(key);
        return { data: free, error: null };
      }
      if (name === "finish_member_reminder") { if (args!.p_sent) state.log.push(key); state.claims.delete(key); return { data: null, error: null }; }
      return { data: name === "mark_follow_ups_due" ? 0 : [], error: null };
    });
    return state;
  }

  it("the run that gets the claim sends; the other skips it", async () => {
    const state = reminderDb();
    const [first, second] = await Promise.all([run(), run()].map(async (r) => (await r).json()));
    expect(state.sent).toHaveLength(1);
    expect([first.reapply.sent + second.reapply.sent, first.reapply.skipped + second.reapply.skipped]).toEqual([1, 1]);
    expect(state.log).toEqual(["reapply:app-1:2026-12-20"]);
    expect(state.claims.size).toBe(0);
    // A later run finds it sent.
    expect((await (await run()).json()).reapply).toMatchObject({ due: 0, sent: 0 });
  });
  it("the claim comes before the send, and the message carries one key per reminder and date", async () => {
    const state = reminderDb();
    await run();
    const order = mocks.adminRpc.mock.calls.map(([name]) => name).filter((name) => /member_reminder/.test(name));
    expect(order).toEqual(["claim_member_reminder", "finish_member_reminder"]);
    // Since migration 35 the claim names its owner: one token per reminder, given to the claim and to its end.
    const [claimed] = rpcCalls("claim_member_reminder", mocks.adminRpc) as { p_token: string }[];
    expect(claimed).toEqual({ p_kind: "reapply", p_subject: "app-1", p_due: "2026-12-20", p_user: "u1", p_token: expect.stringMatching(/^[0-9a-f-]{36}$/) });
    expect(rpcCalls("finish_member_reminder", mocks.adminRpc)).toEqual([{ p_kind: "reapply", p_subject: "app-1", p_due: "2026-12-20", p_user: "u1", p_token: claimed.p_token, p_sent: true }]);
    expect(state.sent).toEqual([{ to: "u1@example.org", idempotencyKey: "reapply-reminder:app-1:2026-12-20" }]);
  });
  it("a failed send gives the claim back, and a claim that cannot be made sends nothing", async () => {
    const state = reminderDb();
    mocks.sendMail.current = async () => ({ ok: false });
    expect((await (await run()).json()).reapply).toMatchObject({ due: 1, sent: 0, failed: 1 });
    expect(rpcCalls("finish_member_reminder", mocks.adminRpc)).toEqual([expect.objectContaining({ p_sent: false })]);
    expect(state.claims.size).toBe(0); expect(state.log).toEqual([]);

    const down = reminderDb({ claimError: true });
    expect((await (await run()).json()).reapply).toMatchObject({ due: 1, sent: 0, failed: 1 });
    expect(down.sent).toEqual([]);
    expect(mocks.reportError).toHaveBeenCalledWith(expect.objectContaining({ message: "database down" }), "member_reminder_log", { kind: "reapply" });
  });
  it("the mail request itself carries the key, so the mail service refuses a second copy", async () => {
    const { sendMail } = await vi.importActual<typeof import("@/lib/email/send")>("@/lib/email/send");
    const fetchFn = vi.fn(async (_url: string, _init: { headers: Record<string, string> }) => new Response(JSON.stringify({ id: "msg_1" }), { status: 200 }));
    const db = { from: () => ({ insert: async () => ({ error: null }) }) } as unknown as SupabaseClient;
    process.env.RESEND_API_KEY = "re_test";
    try {
      await sendMail(db, { to: "u1@example.org", subject: "s", text: "t", kind: "reapply_reminder", idempotencyKey: "reapply-reminder:app-1:2026-12-20" }, fetchFn as unknown as typeof fetch);
      await sendMail(db, { to: "u1@example.org", subject: "s", text: "t", kind: "other" }, fetchFn as unknown as typeof fetch);
    } finally { delete process.env.RESEND_API_KEY; }
    const headers = fetchFn.mock.calls.map(([, init]) => init.headers);
    expect(headers[0]["idempotency-key"]).toBe("reapply-reminder:app-1:2026-12-20");
    expect(headers[1]).not.toHaveProperty("idempotency-key");
  });
});

// ---------------------------------------------------------------------------------------------------
// Finding 42: Today and the locked script's run
// ---------------------------------------------------------------------------------------------------
describe("finding 42: the run of the locked script is asked for by its version", () => {
  const talk: Talk = { id: "talk", user_id: "member", title: "Talk", path: "apply", stage: "rehearse", idea_id: null, slot_minutes: 10, target_wpm: 150, measured_wpm: null, event_id: null, event_date: null, publication: "not_delivered", published_url: null, archived_at: null, created_at: "2026-01-01" };
  // Twenty-five runs, newest first: the newest twenty are of other versions, and the relocked version's valid run
  // comes after them.
  const allRuns = [...Array.from({ length: 20 }, () => ({ duration_s: 500, script_version_id: "other" })), { duration_s: 540, script_version_id: "relocked" }];
  function journey(lockedVersionId: string | null) {
    const filters: Record<string, unknown> = {}; let limit = Infinity;
    const timed = table();
    timed.eq = vi.fn((column: string, value: unknown) => { filters[column] = value; return timed; });
    timed.limit = vi.fn((n: number) => { limit = n; return timed; });
    // The table answers the way the database would: the filter first, then the limit.
    timed.then = (done: (value: unknown) => unknown) => Promise.resolve({ data: allRuns.filter((r) => !("script_version_id" in filters) || r.script_version_id === filters.script_version_id).slice(0, limit), error: null }).then(done);
    const scripts = table({ data: { locked_version_id: lockedVersionId } });
    mocks.from.mockImplementation((name: string) => name === "timed_runs" ? timed : name === "scripts" ? scripts
      : name === "prior_stages" ? table({ count: 0 }) : table({ data: name === "ideas" || name === "target_list" || name === "applications" ? [] : null }));
    mocks.rpc.mockReturnValue(table({ data: { mastered: 0, total: 0, due: 0 } }));
    return { timed, scripts };
  }

  it("a valid run of the relocked version is found behind twenty newer runs of other versions", async () => {
    const { timed, scripts } = journey("relocked");
    const input = await loadJourneyInput("member", talk);
    expect(input).toMatchObject({ scriptLocked: true, fitToTime: true });
    expect(timed.eq).toHaveBeenCalledWith("script_version_id", "relocked");
    expect(timed.limit).toHaveBeenCalledWith(1);
    // The script row is read once and used for both answers.
    expect(scripts.maybeSingle).toHaveBeenCalledTimes(1);
  });
  it("a version with no run is still 'not timed yet', and with nothing locked no run is asked for", async () => {
    expect((await (async () => { journey("never-timed"); return loadJourneyInput("member", talk); })()).fitToTime).toBeNull();
    const { timed } = journey(null);
    expect(await loadJourneyInput("member", talk)).toMatchObject({ scriptLocked: false, fitToTime: null });
    expect(timed.select).not.toHaveBeenCalled();
  });
});
