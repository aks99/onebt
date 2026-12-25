import { beforeEach, describe, expect, it, vi } from "vitest";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { DEFAULT_FORM_FIELDS, prefill, sourceFor } from "@/lib/pipeline/formMapper";
import { DRAFT_LIMIT_MESSAGE, canMove, isParked, isRealIsoDate, outcomePatch, reopenTarget } from "@/lib/pipeline/rules";
import { FieldAutosave } from "@/lib/pipeline/autosave";

// Fable 38, Find and Apply: P2-M1 (park and reopen), P2-M3 (event date), P2-L2 (Links), P2-L5 (outcomes),
// P2-L8 (autosave), P2-L9 (Not open yet), P2-H1 (watch emails). The database is a small in-memory store.

const mocks = vi.hoisted(() => {
  const state = { store: {} as Record<string, any[]>, fail: {} as Record<string, string | undefined>, rpcCalls: [] as { name: string; args: any }[], rpcError: {} as Record<string, string | undefined>, writes: [] as any[], blockDelete: false };
  const copy = <T,>(v: T): T => (v === undefined ? v : JSON.parse(JSON.stringify(v)));
  function client() {
    return {
      from(table: string) {
        const q = { op: "select", filters: [] as ((row: any) => boolean)[], values: null as any };
        const run = () => {
          const rows = (state.store[table] ??= []);
          const key = `${table}:${q.op}`;
          if (state.fail[key]) return { data: null, error: { message: state.fail[key] } };
          if (q.op === "update") {
            const hit = rows.filter((r) => q.filters.every((f) => f(r)));
            hit.forEach((r) => Object.assign(r, q.values)); state.writes.push({ table, op: "update", values: copy(q.values) });
            return { data: copy(hit), error: null };
          }
          if (q.op === "upsert") { const row = { ...q.values }; rows.push(row); return { data: [copy(row)], error: null }; }
          if (q.op === "delete") { if (!state.blockDelete) for (let i = rows.length - 1; i >= 0; i--) if (q.filters.every((f) => f(rows[i]))) rows.splice(i, 1); return { data: [], error: null }; }
          return { data: copy(rows.filter((r) => q.filters.every((f) => f(r)))), error: null };
        };
        const one = () => { const r = run(); return Promise.resolve({ data: r.data ? r.data[0] ?? null : null, error: r.error }); };
        const b: any = {
          select: () => b, update: (v: any) => { q.op = "update"; q.values = v; return b; }, upsert: (v: any) => { q.op = "upsert"; q.values = v; return b; }, delete: () => { q.op = "delete"; return b; },
          eq: (k: string, v: unknown) => { q.filters.push((r) => r[k] === v); return b; }, in: (k: string, vs: unknown[]) => { q.filters.push((r) => vs.includes(r[k])); return b; },
          not: (k: string, _op: string, v: null) => { q.filters.push((r) => (r[k] ?? null) !== v); return b; }, is: (k: string, v: null) => { q.filters.push((r) => (r[k] ?? null) === v); return b; }, neq: (k: string, v: unknown) => { q.filters.push((r) => r[k] !== v); return b; },
          maybeSingle: one, single: one, then: (resolve: (v: unknown) => unknown, reject: (e: unknown) => unknown) => Promise.resolve(run()).then(resolve, reject),
        };
        return b;
      },
      rpc(name: string, args: any) { state.rpcCalls.push({ name, args: copy(args) }); return Promise.resolve({ data: null, error: state.rpcError[name] ? { message: state.rpcError[name] } : null }); },
    };
  }
  return { state, client };
});
vi.mock("next/cache", () => ({ revalidatePath: vi.fn() }));
vi.mock("@/lib/analytics/server", () => ({ trackLater: vi.fn() }));
vi.mock("@/lib/errors/report", () => ({ reportError: vi.fn() }));
vi.mock("@/lib/supabase/server", () => ({ currentUser: async () => ({ id: "u1", email: "u1@example.com" }), supabaseServer: async () => mocks.client() }));
vi.mock("@/lib/supabase/admin", () => ({ supabaseAdmin: () => mocks.client() }));
vi.mock("@/lib/talks", () => ({ currentTalk: async () => ({ id: "t1" }) }));

import { archiveApplication, logOutcome, moveStatus, reopenApplication, saveAnswer, updateDates } from "@/app/(app)/find/applications/actions";
import { setReminderEmails, watchEvent } from "@/app/(app)/find/events/actions";
import { setTalkEventDate } from "@/app/(app)/journey/actions";

const S = mocks.state;
const app = (over: Record<string, unknown> = {}) => ({ id: "a1", user_id: "u1", talk_id: "t1", event_id: null, status: "drafting", answers: {}, applied_at: null, send_logged_at: null, outcome: null, outcome_at: null, outcome_reason: null, rejection_reason: null, reapply_at: null, event_date: null, readiness_passed: true, events: null, ...over });
const a1 = () => S.store.applications[0];
beforeEach(() => { S.store = { applications: [app()], event_watches: [], profiles: [{ user_id: "u1", deadline_reminders: true }] }; S.fail = {}; S.rpcCalls = []; S.rpcError = {}; S.writes = []; S.blockDelete = false; });

describe("P2-M1: park and reopen", () => {
  it("a parked application is a withdrawn one that was never sent", () => {
    expect(isParked({ status: "withdrawn", applied_at: null, send_logged_at: null })).toBe(true);
    expect(isParked({ status: "withdrawn", applied_at: "2026-01-02", send_logged_at: null })).toBe(false);
    expect(isParked({ status: "withdrawn", applied_at: null, send_logged_at: "2026-01-02T00:00:00Z" })).toBe(false);
    expect(isParked({ status: "drafting" })).toBe(false);
  });
  it.each(["planned", "researching", "drafting", "ready"])("parks an unsent %s application and frees the draft place", async (status) => {
    S.store.applications = [app({ status })];
    expect(await archiveApplication("a1")).toEqual({ ok: true });
    expect(a1()).toMatchObject({ status: "withdrawn", outcome: null });
    expect(isParked(a1())).toBe(true);
  });
  it("refuses to park a sent application, and says so when another tab moved it", async () => {
    S.store.applications = [app({ status: "applied", applied_at: "2026-01-01" })];
    expect(await archiveApplication("a1")).toMatchObject({ ok: false, code: "MOVE_CONFLICT" });
    expect(a1().status).toBe("applied");
  });
  it("reopens to Drafting when it holds answers, otherwise Planned, and clears the outcome (the database clears the readiness pass)", async () => {
    S.store.applications = [app({ status: "withdrawn", parked_at: "2026-01-02T00:00:00Z", outcome: "withdrawn", outcome_at: "2026-01-03", outcome_reason: "x", answers: { bio: "Ash" } })];
    expect(await reopenApplication("a1")).toEqual({ ok: true, data: { status: "drafting" } });
    expect(a1()).toMatchObject({ status: "drafting", outcome: null, outcome_at: null, outcome_reason: null });
    S.store.applications = [app({ status: "withdrawn", parked_at: "2026-01-02T00:00:00Z", answers: { bio: "  " } })];
    expect(await reopenApplication("a1")).toEqual({ ok: true, data: { status: "planned" } });
    expect(reopenTarget({})).toBe("planned"); expect(reopenTarget({ a: "x" })).toBe("drafting");
  });
  it("reopens only a parked, never-sent application", async () => {
    S.store.applications = [app({ status: "withdrawn", applied_at: "2026-01-01" })];
    expect(await reopenApplication("a1")).toMatchObject({ ok: false, code: "REOPEN_REFUSED" });
    S.store.applications = [app({ status: "drafting" })];
    expect(await reopenApplication("a1")).toMatchObject({ ok: false, code: "REOPEN_REFUSED" });
  });
  it("explains a full set of drafts, and a stale tab gets a conflict", async () => {
    S.store.applications = [app({ status: "withdrawn", parked_at: "2026-01-02T00:00:00Z" })];
    S.fail["applications:update"] = "DRAFT_LIMIT_REACHED: finish or park one of your 5 drafts first.";
    const r = await reopenApplication("a1");
    expect(r).toMatchObject({ ok: false, code: "DRAFT_LIMIT_REACHED" });
    expect((r as any).message).toMatch(/Park this application/);
    S.fail = {};
    // Another tab reopened it between the read and the write: the guarded update finds nothing.
    S.store.applications = [app({ status: "withdrawn", parked_at: "2026-01-02T00:00:00Z" })];
    const orig = S.store.applications[0]; Object.defineProperty(orig, "status", { get: (() => { let n = 0; return () => (++n === 1 ? "withdrawn" : "drafting"); })(), set() {}, configurable: true, enumerable: true });
    expect(await reopenApplication("a1")).toMatchObject({ ok: false, code: "MOVE_CONFLICT" });
  });
  it("a parked application cannot be dragged to accepted, applied or drafting from the board", async () => {
    const ctx = { activeDrafts: 0, readinessPassed: true, isThisActive: false, parked: true };
    for (const to of ["accepted", "applied", "declined", "drafting", "interview"] as const) expect(canMove("withdrawn", to, ctx)).toMatchObject({ ok: false, reason: "This application is parked. Reopen it first." });
    S.store.applications = [app({ status: "withdrawn" })];
    expect(await moveStatus("a1", "accepted")).toMatchObject({ ok: false, code: "MOVE_REFUSED" });
    expect(a1().status).toBe("withdrawn");
  });
  it("a first answer refused at the draft limit points at Park, and keeps the typed text out of the failure", async () => {
    S.rpcError.save_application_answers = "DRAFT_LIMIT_REACHED: finish or park one of your 5 drafts first.";
    const r = await saveAnswer("a1", "bio", "typed words", "");
    expect(r).toEqual({ ok: false, code: "DRAFT_LIMIT_REACHED", message: DRAFT_LIMIT_MESSAGE });
    expect(DRAFT_LIMIT_MESSAGE).toMatch(/Park this application/); expect(DRAFT_LIMIT_MESSAGE).toMatch(/still on this page/);
  });
});

describe("P2-M3: the event date reaches the talk", () => {
  it("updateDates refuses a date that is not real and writes a real one (the database trigger copies it to the talk)", async () => {
    S.store.applications = [app({ status: "accepted" })];
    expect(await updateDates("a1", { eventDate: "2026-02-30" })).toMatchObject({ ok: false, code: "INVALID" });
    expect(a1().event_date).toBeNull();
    expect(await updateDates("a1", { eventDate: "2026-05-02" })).toEqual({ ok: true });
    expect(a1().event_date).toBe("2026-05-02");
    expect(await updateDates("a1", { eventDate: "" })).toEqual({ ok: true });
    expect(a1().event_date).toBeNull();
  });
  it("the Journey date calls set_talk_event_date with a validated date", async () => {
    expect(await setTalkEventDate("t1", "2026-13-01")).toMatchObject({ ok: false, code: "INVALID" });
    expect(await setTalkEventDate("t1", "soon")).toMatchObject({ ok: false, code: "INVALID" });
    expect(S.rpcCalls).toHaveLength(0);
    expect(await setTalkEventDate("t1", "2026-09-12")).toEqual({ ok: true });
    expect(S.rpcCalls).toEqual([{ name: "set_talk_event_date", args: { p_talk: "t1", p_date: "2026-09-12" } }]);
    expect(await setTalkEventDate("t1", null)).toEqual({ ok: true });
    expect(S.rpcCalls[1].args).toEqual({ p_talk: "t1", p_date: null });
    S.rpcError.set_talk_event_date = "boom";
    expect(await setTalkEventDate("t1", "2026-09-12")).toMatchObject({ ok: false, code: "SAVE_FAILED" });
  });
  it("knows a real calendar day", () => {
    expect(isRealIsoDate("2024-02-29")).toBe(true); expect(isRealIsoDate("2026-02-29")).toBe(false); expect(isRealIsoDate("2026-5-2")).toBe(false); expect(isRealIsoDate(null)).toBe(false);
  });
});

describe("P2-L2: the Links field is filled from the Pitch Pack", () => {
  it("maps the standard form by the field key first", () => {
    const by = Object.fromEntries(DEFAULT_FORM_FIELDS.map((f) => [f.key, sourceFor(f)]));
    expect(by.links).toBe("links");
    expect(by.video_link).toBe("video_link");
  });
  it("fills Links and leaves the real video field empty", () => {
    const pre = prefill(DEFAULT_FORM_FIELDS, { links: "https://example.org/ash", one_sentence: "One." }, { links: "user" });
    expect(pre.answers.links).toBe("https://example.org/ash");
    expect(pre.sources.links).toBe("user");
    expect(pre.answers.video_link).toBe("");
  });
  it("a custom form with its own keys still tells the two apart by the label", () => {
    expect(sourceFor({ key: "q1", label: "Links (website, LinkedIn, videos)" })).toBe("links");
    expect(sourceFor({ key: "q2", label: "Link to a video of you speaking" })).toBe("video_link");
    expect(sourceFor({ key: "q3", label: "Pitch video link" })).toBe("video_link");
    expect(sourceFor({ key: "site", label: "Your website" })).toBe("links");
  });
});

describe("P2-L5: outcomes can be completed and corrected", () => {
  const declinedApp = () => app({ status: "declined", outcome: "declined", outcome_at: "2026-01-05", outcome_reason: "full", rejection_reason: "full", reapply_at: "2026-11-01", applied_at: "2026-01-01" });
  it("completes an outcome whose status was set from the board", async () => {
    S.store.applications = [app({ status: "accepted", applied_at: "2026-01-01" })];
    expect(await logOutcome("a1", "accepted", "2026-02-01", "Warm note", "2026-09-12", false, 0)).toMatchObject({ ok: true });
    expect(a1()).toMatchObject({ status: "accepted", outcome: "accepted", outcome_at: "2026-02-01", outcome_reason: "Warm note", event_date: "2026-09-12", reapply_at: null, rejection_reason: null });
  });
  it("changing declined to accepted clears the rejection reason and the re-apply reminder", async () => {
    S.store.applications = [declinedApp()];
    expect(await logOutcome("a1", "accepted", "2026-02-01", "", "2026-09-12")).toMatchObject({ ok: true });
    expect(a1()).toMatchObject({ status: "accepted", rejection_reason: null, reapply_at: null, event_date: "2026-09-12" });
  });
  it("changing accepted to withdrawn clears what no longer applies, and declined keeps the reminder only when ticked", async () => {
    S.store.applications = [app({ status: "accepted", outcome: "accepted", outcome_at: "2026-01-05", applied_at: "2026-01-01" })];
    expect(await logOutcome("a1", "declined", "2026-02-01", "No fit", null, true)).toMatchObject({ ok: true, data: { feedbackDraft: expect.anything() } });
    expect(a1()).toMatchObject({ status: "declined", rejection_reason: "No fit" }); expect(a1().reapply_at).toBeTruthy();
    expect(await logOutcome("a1", "declined", "2026-02-02", "No fit", null, false)).toMatchObject({ ok: true, data: {} });
    expect(a1().reapply_at).toBeNull();
    expect(await logOutcome("a1", "withdrawn", "2026-02-03", "Changed my mind")).toMatchObject({ ok: true });
    expect(a1()).toMatchObject({ status: "withdrawn", outcome: "withdrawn", rejection_reason: null, reapply_at: null });
  });
  it("only declined can hold a reminder or a rejection reason", () => {
    const base = { applied_at: "2026-01-01", events: { application_deadline: "2026-03-01" } };
    expect(outcomePatch(base, { outcome: "accepted", date: "2026-01-05", reason: "r", reapply: true })).toMatchObject({ rejection_reason: null, reapply_at: null });
    expect(outcomePatch(base, { outcome: "declined", date: "2026-01-05", reason: "r", reapply: true })).toMatchObject({ rejection_reason: "r", reapply_at: "2027-01-30" });
    expect(outcomePatch(base, { outcome: "declined", date: "2026-01-05", reason: "", reapply: false })).toMatchObject({ reapply_at: null, outcome_reason: null });
  });
  it("keeps the stale-tab guard and refuses a parked application", async () => {
    S.store.applications = [app({ status: "withdrawn" })];
    expect(await logOutcome("a1", "accepted", "2026-02-01", "")).toMatchObject({ ok: false, code: "OUTCOME_REFUSED" });
    S.store.applications = [app({ status: "applied", applied_at: "2026-01-01" })];
    const orig = S.store.applications[0]; Object.defineProperty(orig, "status", { get: (() => { let n = 0; return () => (++n === 1 ? "applied" : "accepted"); })(), set() {}, configurable: true, enumerable: true });
    expect(await logOutcome("a1", "declined", "2026-02-01", "")).toMatchObject({ ok: false, code: "MOVE_CONFLICT" });
  });
  it("refuses a date that is not real", async () => {
    S.store.applications = [app({ status: "applied", applied_at: "2026-01-01" })];
    expect(await logOutcome("a1", "accepted", "2026-02-30", "")).toMatchObject({ ok: false, code: "INVALID" });
  });
});

describe("P2-L8: timed autosave keeps one save in flight per field", () => {
  function setup(save: (k: string, v: string) => Promise<{ ok: boolean }>) {
    const timers: { fn: () => void; id: number }[] = []; let n = 0;
    const a = new FieldAutosave({ delayMs: 1500, save, setTimer: (fn) => { timers.push({ fn, id: ++n }); return n; }, clearTimer: (id) => { const i = timers.findIndex((t) => t.id === id); if (i >= 0) timers.splice(i, 1); } });
    return { a, timers, fire: () => { const t = timers.shift(); t?.fn(); } };
  }
  it("waits for a pause, then saves the latest text once", async () => {
    const save = vi.fn(async () => ({ ok: true })); const { a, timers, fire } = setup(save);
    a.change("a:bio", "H", ""); a.change("a:bio", "He", ""); a.change("a:bio", "Hel", "");
    expect(timers).toHaveLength(1); expect(a.dirty()).toBe(true); expect(save).not.toHaveBeenCalled();
    fire(); await vi.waitFor(() => expect(a.dirty()).toBe(false));
    expect(save).toHaveBeenCalledExactlyOnceWith("a:bio", "Hel");
  });
  it("never runs two saves of one field at once, and sends the newest text after the first confirms", async () => {
    const gates: (() => void)[] = []; const calls: string[] = [];
    const save = vi.fn((_k: string, v: string) => { calls.push(v); return new Promise<{ ok: boolean }>((res) => gates.push(() => res({ ok: true }))); });
    const { a } = setup(save);
    a.change("a:bio", "one", ""); const first = a.flush("a:bio");
    a.change("a:bio", "one two", ""); const second = a.flush("a:bio");
    expect(calls).toEqual(["one"]);                      // the second flush waits: one in flight
    gates[0](); await vi.waitFor(() => expect(calls).toEqual(["one", "one two"]));
    gates[1](); await Promise.all([first, second]);
    expect(a.dirty()).toBe(false);
  });
  it("different fields save independently", async () => {
    const calls: string[] = []; const { a } = setup(async (k, v) => { calls.push(`${k}=${v}`); return { ok: true }; });
    a.change("a:one", "1", ""); a.change("r:two", "2", ""); await a.flushAll();
    expect(calls.sort()).toEqual(["a:one=1", "r:two=2"]);
  });
  it("a refused save is not retried by itself, stays unsaved, and tries again on the next edit or on leaving the box", async () => {
    const save = vi.fn(async () => ({ ok: false })); const { a, timers } = setup(save);
    a.change("a:bio", "words", ""); await a.flush("a:bio");
    expect(save).toHaveBeenCalledTimes(1); expect(a.dirty()).toBe(true); expect(a.failed()).toBe(true); expect(timers).toHaveLength(0);
    await a.flush("a:bio"); expect(save).toHaveBeenCalledTimes(2);      // leaving the box tries once more
    save.mockResolvedValue({ ok: true } as any);
    a.change("a:bio", "words more", ""); await a.flush("a:bio");
    expect(a.dirty()).toBe(false); expect(a.failed()).toBe(false);
  });
  it("does not save text that equals what the server confirmed", async () => {
    const save = vi.fn(async () => ({ ok: true })); const { a, timers } = setup(save);
    a.change("a:bio", "same", "same"); await a.flush("a:bio");
    expect(timers).toHaveLength(0); expect(save).not.toHaveBeenCalled(); expect(a.dirty()).toBe(false);
  });
  it("is wired into the application screen, the research notes, the notes box and the pitch kit, with a leave warning", () => {
    const read = (p: string) => readFileSync(join(process.cwd(), p), "utf8");
    const hook = read("components/ui/useAutosave.ts");
    expect(hook).toContain("useUnsavedWarning(dirty)"); expect(hook).toContain('"pagehide"');
    const detail = read("components/pipeline/ApplicationDetail.tsx");
    for (const k of ['autosave.change(`r:${q.key}`', 'autosave.change(`a:${f.key}`', 'autosave.change("n:notes"']) expect(detail).toContain(k);
    expect(read("components/pipeline/PitchStudio.tsx")).toContain('autosave.change("kit"');
  });
});

describe("P2-H1: watching an event", () => {
  it("stores the watch and reads it back before saying yes", async () => {
    expect(await watchEvent("e1", true)).toEqual({ ok: true });
    expect(S.store.event_watches).toEqual([{ user_id: "u1", event_id: "e1" }]);
    S.fail["event_watches:upsert"] = "violates foreign key";
    expect(await watchEvent("e2", true)).toMatchObject({ ok: false, code: "SAVE_FAILED" });
  });
  it("turns the watch off by deleting the member's own row, and reports a row that stays", async () => {
    S.store.event_watches = [{ user_id: "u1", event_id: "e1" }, { user_id: "other", event_id: "e1" }];
    expect(await watchEvent("e1", false)).toEqual({ ok: true });
    expect(S.store.event_watches).toEqual([{ user_id: "other", event_id: "e1" }]);
    S.store.event_watches = [{ user_id: "u1", event_id: "e1" }]; S.blockDelete = true;
    expect(await watchEvent("e1", false)).toMatchObject({ ok: false, code: "SAVE_FAILED" });
  });
  it("the reminder switch writes the member's own profile and checks the row changed", async () => {
    expect(await setReminderEmails(false)).toEqual({ ok: true });
    expect(S.store.profiles[0].deadline_reminders).toBe(false);
    S.store.profiles = [];
    expect(await setReminderEmails(true)).toMatchObject({ ok: false, code: "SAVE_FAILED" });
  });
});
