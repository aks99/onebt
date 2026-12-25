import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { saveOutline, saveScriptEdit, scoreScript, startScript, undoDraftStart } from "@/app/(app)/write/actions";
import type { OutlineDoc, ScriptDoc } from "@/lib/write/rules";

// Two tabs on the same Write work, with requests that finish in the opposite order from how they started. The
// database is a small in-memory one: version numbers are max plus one when asked, and a number already taken is a
// unique violation, as in the real tables.

const mocks = vi.hoisted(() => ({ from: vi.fn(), rpc: vi.fn(), runAction: vi.fn(), talk: vi.fn() }));
vi.mock("next/cache", () => ({ revalidatePath: vi.fn() }));
vi.mock("@/lib/analytics/server", () => ({ trackLater: vi.fn() }));
vi.mock("@/lib/supabase/server", () => ({
  currentUser: async () => ({ id: "member", email: "member@example.com" }),
  supabaseServer: async () => ({ from: mocks.from, rpc: mocks.rpc }),
}));
vi.mock("@/lib/talks", () => ({ currentTalk: mocks.talk }));
vi.mock("@/lib/ai/server", async (load) => ({ ...await load<typeof import("@/lib/ai/server")>(), runActionForUser: mocks.runAction }));

const point = (id: string, text: string) => ({ id, kind: "claim" as const, text, source: "brief" as const, consent: "not_a_story" as const });
const outlineDoc = (purpose: string): OutlineDoc => ({ sections: [{ id: "hook", kind: "hook", purpose, talking_points: [point("p1", "the night shift")], story_slot: false, target_seconds: 60, target_words: 150, ending_point: false }] });
const scriptDoc = (text: string): ScriptDoc => ({ sections: [{ id: "hook", kind: "hook", title: "Opening", text, target_seconds: 60, ending_point: false, covered_point_ids: [], uncovered: [] }] });

// Lets a test hold a request at a named step and let it go later, so two requests can be interleaved on purpose.
function gate() { let open!: () => void; const wait = new Promise<void>((r) => { open = r; }); return { wait, open }; }

type Row = { id: string; version: number; doc: unknown };
function versionsDb(kind: "outline" | "script", first: Row) {
  const rows: Row[] = [first];
  let seq = 0;
  const holds: Promise<void>[] = [];
  const db = {
    rows,
    holdNextInsert(p: Promise<void>) { holds.push(p); },
    rpcNext: async () => ({ data: Math.max(...rows.map((r) => r.version)) + 1, error: null }),
    insert(values: { version: number; doc: unknown }) {
      const hold = holds.shift();
      const run = async () => {
        if (hold) await hold;
        if (rows.some((r) => r.version === values.version)) return { data: null, error: { message: "duplicate key", code: "23505" } };
        const row = { id: `${kind}-v${values.version}-${++seq}`, version: values.version, doc: values.doc };
        rows.push(row);
        return { data: { id: row.id, version: row.version }, error: null };
      };
      const q: Record<string, any> = { select: () => q, single: run };
      return q;
    },
  };
  return db;
}

beforeEach(() => { vi.resetAllMocks(); });
afterEach(() => vi.useRealTimers());

describe("outline editing in two tabs", () => {
  function setup() {
    const db = versionsDb("outline", { id: "ov1", version: 1, doc: outlineDoc("Open") });
    mocks.rpc.mockImplementation(async (name: string) => name === "next_outline_version" ? db.rpcNext() : { data: null, error: null });
    mocks.from.mockImplementation(() => {
      const q: Record<string, any> = { select: () => q, eq: () => q, maybeSingle: async () => ({ data: { outline_id: "o1", status: "draft", doc: db.rows[0].doc }, error: null }), insert: (v: any) => db.insert(v) };
      return q;
    });
    return db;
  }
  it.each([["tab A answers first", true], ["tab B answers first", false]])("both tabs save from version 1 at the same moment (%s): both edits are kept, as separate versions", async (_name, aFirst) => {
    const db = setup();
    const a = gate(), b = gate();
    db.holdNextInsert(a.wait); db.holdNextInsert(b.wait);
    const fromA = saveOutline("ov1", outlineDoc("Tab A wording"));
    const fromB = saveOutline("ov1", outlineDoc("Tab B wording"));
    await new Promise((r) => setTimeout(r, 0));
    // Both have asked for number 2 before either has written.
    (aFirst ? a : b).open(); await new Promise((r) => setTimeout(r, 0));
    (aFirst ? b : a).open();
    const [ra, rb] = await Promise.all([fromA, fromB]);
    expect(ra.ok && rb.ok).toBe(true);
    expect(db.rows.map((r) => r.version).sort()).toEqual([1, 2, 3]);
    const purposes = db.rows.slice(1).map((r) => (r.doc as OutlineDoc).sections[0].purpose).sort();
    expect(purposes).toEqual(["Tab A wording", "Tab B wording"]);
  });
  it("a save of text the version already holds writes nothing", async () => {
    const db = setup();
    const r = await saveOutline("ov1", outlineDoc("Open"));
    expect(r).toEqual({ ok: true, data: { versionId: "ov1", version: 0 } });
    expect(db.rows).toHaveLength(1);
  });
  it("a number that stays taken ends in a plain message, with nothing written", async () => {
    const db = setup();
    mocks.rpc.mockImplementation(async (name: string) => name === "next_outline_version" ? { data: 1, error: null } : { data: null, error: null });
    const r = await saveOutline("ov1", outlineDoc("Another"));
    expect(r).toMatchObject({ ok: false, code: "SAVE_FAILED", message: "Could not save the edit." });
    expect(db.rows).toHaveLength(1);
  });
});

describe("script editing in two tabs", () => {
  it.each([["tab A answers first", true], ["tab B answers first", false]])("two edits of version 1 at the same moment (%s) become versions 2 and 3, each with version 1 as its parent", async (_name, aFirst) => {
    const db = versionsDb("script", { id: "sv1", version: 1, doc: scriptDoc("Old words.") });
    const parents: unknown[] = [];
    mocks.rpc.mockImplementation(async (name: string) => name === "next_script_version" ? db.rpcNext() : { data: null, error: null });
    mocks.from.mockImplementation((table: string) => {
      const q: Record<string, any> = {
        select: () => q, eq: () => q,
        maybeSingle: async () => ({ data: table === "scripts" ? { id: "s1", talk_id: "t1", slot_minutes: 10, target_wpm: 150, talks: { measured_wpm: null }, outline_versions: { doc: outlineDoc("Open") } } : { id: "sv1", doc: db.rows[0].doc, word_count: 2 }, error: null }),
        insert: (v: any) => { parents.push(v.parent_version_id); return db.insert(v); },
      };
      return q;
    });
    const a = gate(), b = gate();
    db.holdNextInsert(a.wait); db.holdNextInsert(b.wait);
    const fromA = saveScriptEdit("s1", scriptDoc("Tab A words."), "sv1");
    const fromB = saveScriptEdit("s1", scriptDoc("Tab B words."), "sv1");
    await new Promise((r) => setTimeout(r, 0));
    (aFirst ? a : b).open(); await new Promise((r) => setTimeout(r, 0));
    (aFirst ? b : a).open();
    const [ra, rb] = await Promise.all([fromA, fromB]);
    expect(ra.ok && rb.ok).toBe(true);
    expect(db.rows.map((r) => r.version).sort()).toEqual([1, 2, 3]);
    expect(db.rows.slice(1).map((r) => (r.doc as ScriptDoc).sections[0].text).sort()).toEqual(["Tab A words.", "Tab B words."]);
    expect(parents.length).toBeGreaterThanOrEqual(2); expect(parents.every((p) => p === "sv1")).toBe(true);
  });
});

describe("scoring the script in two tabs", () => {
  // save_script_rubric keeps the newest request: an older one that finishes later is "superseded" and writes nothing.
  function setup() {
    let kept = "";
    mocks.from.mockImplementation(() => {
      const q: Record<string, any> = { select: () => q, eq: () => q, maybeSingle: async () => ({ data: { id: "sv1", word_count: 100, doc: scriptDoc("Words."), scripts: { talk_id: "t1", slot_minutes: 10, target_wpm: 150, talks: { measured_wpm: null } } }, error: null }) };
      return q;
    });
    mocks.rpc.mockImplementation(async (name: string, args: { p_requested_at?: string }) => {
      if (name !== "save_script_rubric") return { data: null, error: null };
      const at = args.p_requested_at ?? "";
      if (at < kept) return { data: "superseded", error: null };
      kept = at;
      return { data: "saved", error: null };
    });
    return () => kept;
  }
  it.each([["the older score finishes last", false], ["the newer score finishes last", true]])("two requests started a moment apart (%s)", async (_name, newerLast) => {
    vi.useFakeTimers({ toFake: ["Date"] });
    const kept = setup();
    const olderDone = gate(), newerDone = gate();
    mocks.runAction.mockImplementation(async () => { await callOrder.shift()!.wait; return { ok: true, result: { output: { scores: [], strongest_line: "s", weakest_line: "w", next_step: "n" }, linterRan: true } }; });
    const callOrder = [olderDone, newerDone];
    vi.setSystemTime(new Date("2027-01-10T10:00:00.000Z"));
    const older = scoreScript("sv1");
    await vi.advanceTimersByTimeAsync(0);
    vi.setSystemTime(new Date("2027-01-10T10:00:05.000Z"));
    const newer = scoreScript("sv1");
    await vi.advanceTimersByTimeAsync(0);
    if (newerLast) { olderDone.open(); await vi.advanceTimersByTimeAsync(0); newerDone.open(); }
    else { newerDone.open(); await vi.advanceTimersByTimeAsync(0); olderDone.open(); }
    const [ro, rn] = await Promise.all([older, newer]);
    expect(rn.ok).toBe(true);
    expect(kept()).toBe("2027-01-10T10:00:05.000Z");
    if (newerLast) expect(ro.ok).toBe(true);
    else expect(ro).toMatchObject({ ok: false, code: "SUPERSEDED", message: expect.stringMatching(/newer score was saved/) });
  });
  it("a score the database cannot keep says so and the member can score again", async () => {
    setup();
    mocks.runAction.mockResolvedValue({ ok: true, result: { output: {}, linterRan: true } });
    mocks.rpc.mockImplementation(async () => ({ data: null, error: { message: "down" } }));
    expect(await scoreScript("sv1")).toMatchObject({ ok: false, code: "SAVE_FAILED", message: expect.stringMatching(/could not be saved/) });
  });
});

describe("starting the script again in two tabs, and a draft that fails", () => {
  const outline = outlineDoc("Open");
  const scriptRow = (extra: Record<string, unknown> = {}) => ({ id: "script", outline_version_id: "old", draft_id: "d0", draft_doc: scriptDoc(""), draft_started_at: "t0", draft_outline_version_id: "old", ...extra });
  function table(...results: unknown[]) {
    const queue = [...results];
    const next = () => ({ data: queue.length > 1 ? queue.shift() : queue[0], error: null });
    const t: Record<string, any> = {};
    for (const m of ["select", "eq", "is", "limit", "order", "update", "insert"]) t[m] = vi.fn(() => t);
    t.maybeSingle = vi.fn(async () => next());
    t.single = vi.fn(async () => next());
    return t;
  }
  it("when the other tab started a new draft first, this tab writes nothing and is told to refresh", async () => {
    // The guarded update finds no row: the draft this tab saw is no longer the draft on the script.
    const scripts = table(scriptRow(), null);
    mocks.from.mockImplementation((n: string) => n === "scripts" ? scripts : table({ id: "new", doc: outline }));
    const r = await startScript("talk");
    expect(r).toMatchObject({ ok: false, code: "SAVE_FAILED", message: expect.stringMatching(/Refresh and try again/) });
    expect(scripts.eq).toHaveBeenCalledWith("draft_id", "d0");
  });
  it("the tab that answers second finds the draft the first tab started and carries on with it, with nothing to undo", async () => {
    const started = scriptRow({ outline_version_id: "new", draft_id: "d-new", draft_outline_version_id: "new" });
    mocks.from.mockImplementation((n: string) => n === "scripts" ? table(started) : table({ id: "new", doc: outline }));
    const r = await startScript("talk");
    expect(r).toEqual({ ok: true, data: { scriptId: "script" } });
  });
  it("a failed first section does not undo a draft another tab has since started", async () => {
    const scripts = table({ draft_doc: scriptDoc(""), draft_id: "tab-b-draft" });
    mocks.from.mockImplementation(() => scripts);
    const r = await undoDraftStart("script", { draftId: "tab-a-draft", prev: { outlineVersionId: "ov-old", draftDoc: null, draftId: null, draftStartedAt: null } });
    expect(r).toEqual({ ok: true });
    expect(scripts.update).not.toHaveBeenCalled();
  });
  it("nor does it undo a draft that already has a section written in it", async () => {
    const scripts = table({ draft_doc: scriptDoc("A section is written."), draft_id: "tab-a-draft" });
    mocks.from.mockImplementation(() => scripts);
    await undoDraftStart("script", { draftId: "tab-a-draft", prev: { outlineVersionId: "ov-old", draftDoc: null, draftId: null, draftStartedAt: null } });
    expect(scripts.update).not.toHaveBeenCalled();
  });
});
