import { actionSpec } from "@onebigtalk/prompts";
import { inputChars } from "@/lib/ai/runAiAction";
import { beforeEach, describe, expect, it, vi } from "vitest";

// The pure core-story rules, the two story actions and the What's new actions, against a small in-memory client so the
// tests look at what was written and not at which calls were made.

type Row = Record<string, any>;
const world = vi.hoisted(() => ({
  user: { id: "u1" } as { id: string } | null, member: true,
  tables: {} as Record<string, Row[]>, failOn: {} as Record<string, { message: string; code?: string }>,
  seq: 0, revalidated: [] as string[], generate: vi.fn(), fetch: vi.fn(), lockedIdea: null as string | null,
}));

function client() {
  const builder = (name: string) => {
    const rows = (world.tables[name] ??= []);
    let op = "select"; let payload: any; const filters: ((r: Row) => boolean)[] = []; let one = false; let max = Infinity; const sorts: [string, boolean][] = [];
    const q: any = {
      select: () => q,
      eq: (c: string, v: unknown) => { filters.push((r) => r[c] === v); return q; },
      neq: (c: string, v: unknown) => { filters.push((r) => r[c] !== v); return q; },
      order: (c: string, o?: { ascending?: boolean }) => { sorts.push([c, o?.ascending !== false]); return q; },
      limit: (n: number) => { max = n; return q; },
      maybeSingle: () => { one = true; return q; },
      insert: (p: any) => { op = "insert"; payload = p; return q; },
      update: (p: any) => { op = "update"; payload = p; return q; },
      then: (a: any, b: any) => Promise.resolve(run()).then(a, b),
    };
    const run = () => {
      const failure = world.failOn[`${name}.${op}`];
      if (failure) return { data: null, error: failure };
      const hit = () => rows.filter((r) => filters.every((f) => f(r)));
      let out: Row[];
      if (op === "insert") { const r = { id: `${name}-${++world.seq}`, created_at: `2026-12-25T10:00:${String(world.seq).padStart(2, "0")}Z`, status: "new", draft: null, story_id: null, ...payload }; rows.push(r); out = [r]; }
      else if (op === "update") { out = hit(); out.forEach((r) => Object.assign(r, payload)); }
      else {
        out = hit();
        for (const [c, asc] of [...sorts].reverse()) out = [...out].sort((a, b) => (a[c] < b[c] ? -1 : a[c] > b[c] ? 1 : 0) * (asc ? 1 : -1));
        out = out.slice(0, max);
      }
      return { data: one ? out[0] ?? null : out, error: null };
    };
    return q;
  };
  return { from: builder };
}

vi.mock("next/cache", () => ({ revalidatePath: (p: string) => { world.revalidated.push(p); } }));
vi.mock("@/lib/supabase/server", () => ({ currentUser: async () => world.user, supabaseServer: async () => client() }));
vi.mock("@/lib/ai/server", () => ({
  complianceNotice: (r: { linterRan: boolean }) => (r.linterRan ? null : "notice"),
  generationId: (r: { llmCallId: string }, rep?: string) => `gen-${r.llmCallId}-${rep ?? ""}`,
  replacingAttempt: (x: unknown) => `attempt-${String(x ?? "")}`,
  attemptToken: (parts: unknown[]) => JSON.stringify(parts),
}));
vi.mock("@/lib/workspace/generate", () => ({ runMemberGeneration: (...a: unknown[]) => world.generate(...a) }));
vi.mock("@/lib/phase2b-server", () => ({ lockedIdeaText: async () => world.lockedIdea ?? "Slow customers. People buy from people." }));
vi.mock("@/lib/workspace/access", () => ({
  memberForAction: async (talkId: unknown) => {
    if (typeof talkId !== "string" || !talkId) return { ok: false, code: "BAD_INPUT", message: "bad" };
    if (!world.user) return { ok: false, code: "NOT_AUTHENTICATED", message: "Log in to use this." };
    const talk = (world.tables.talks ?? []).find((t) => t.id === talkId && t.user_id === world.user!.id);
    if (!talk) return { ok: false, code: "NOT_FOUND", message: "That talk is not here." };
    if (!world.member) return { ok: false, code: "PLAN_REQUIRED", message: "This is a member feature." };
    return { ok: true, userId: world.user.id, talk, sb: client() };
  },
}));
vi.stubGlobal("fetch", world.fetch);

import { CORE_STORY_TYPES, coreCount, coreSlots, themeOptions, validateCoreStory } from "@/lib/workspace/stories";
import { draftStoryFromNotes, saveCoreStory } from "@/app/(app)/write/stories/actions";
import { addUpdate, archiveUpdate, editUpdate, saveDraftToBank, turnIntoStory } from "@/app/(app)/journey/whats-new/actions";

const card = (o: Record<string, unknown> = {}) => ({ prompt_key: "origin", raw_notes: "notes", title: "The night the lights went out", moment: "We sat in the dark.", turning_point: "", takeaway: "", placement: "hook", story_type: "origin", themes: [], ...o });
const table = (n: string) => world.tables[n] ?? [];
const modelOut = (o: Record<string, unknown> = {}) => ({ ok: true, result: { llmCallId: "c1", linterRan: true, output: { title: "A title", moment: "A moment", turning_point: "A turn", takeaway: "A lesson", placement: "close", story_type: "proof", themes: ["slow", "invented"], missing: ["Who was there?"], ...o } } });

beforeEach(() => {
  world.user = { id: "u1" }; world.member = true; world.tables = {}; world.failOn = {}; world.seq = 0; world.revalidated = []; world.generate.mockReset(); world.fetch.mockReset();
  world.tables.talks = [{ id: "t1", user_id: "u1" }, { id: "t2", user_id: "u2" }];
  world.tables.feature_flags = [{ key: "story_extract", enabled: true }];
  world.tables.ideas = [{ id: "i1", talk_id: "t1", status: "locked", title_working: "Slow customers", belief_challenged: "Speed wins everything" }];
  world.tables.idea_expansions = [{ idea_id: "i1", key_points: ["Trust takes patience"], created_at: "2026-01-01" }];
});

describe("core story rules", () => {
  it("lists the seven types in the plan's order with their exact prompts", () => {
    expect(CORE_STORY_TYPES.map((t) => [t.type, t.label, t.prompt])).toEqual([
      ["origin", "Origin", "Where did this idea start for you?"], ["turning_point", "Turning point", "When did you change your mind?"],
      ["proof", "Proof", "When did you see it work?"], ["failure_lesson", "Failure or lesson", "When did you get it wrong?"],
      ["audience_win", "Client or audience win", "Who used this and what changed for them?"], ["contrarian", "Contrarian insight", "What do most people in your field get wrong?"],
      ["vision", "Vision", "What does the world look like if this idea spreads?"],
    ]);
  });
  it("offers short lower-case tags without common words, at most ten", () => {
    const t = themeOptions({ title: "Slow Customers and the Quiet Revolution", beliefChallenged: "Speed wins everything" }, ["Trust takes patience", "Alpha beta gamma delta epsilon zeta"]);
    expect(t).toEqual(expect.arrayContaining(["slow", "customers", "quiet", "revolution", "speed", "wins", "everything", "trust", "patience"]));
    expect(t).not.toContain("and"); expect(t).not.toContain("the");
    expect(t.length).toBeLessThanOrEqual(10); expect(t.every((x) => x === x.toLowerCase())).toBe(true);
    expect(themeOptions(null, null)).toEqual([]);
  });
  it("counts a type once it has a title and a moment, newest complete one first", () => {
    const rows = [
      { story_type: "origin", title: "A", moment: "m", created_at: "2026-02" }, { story_type: "origin", title: "Old", moment: "m", created_at: "2026-01" },
      { story_type: "proof", title: "B", moment: "" }, { story_type: null, title: "C", moment: "m" }, { story_type: "vision", title: "D", moment: "m" },
    ];
    expect(coreCount(rows)).toBe(2);
    expect(coreSlots(rows).origin?.row.title).toBe("A");
    expect(coreSlots(rows).proof).toMatchObject({ complete: false });
    // A complete older story beats a newer one that is only started.
    expect(coreSlots([{ story_type: "origin", title: "New", moment: "", created_at: "2026-03" }, { story_type: "origin", title: "Done", moment: "m", created_at: "2026-01" }]).origin?.row.title).toBe("Done");
  });
  it("validates a card: trims, dedupes themes, refuses over-long and over-many", () => {
    const ok = validateCoreStory(card({ title: "  T  ", themes: [" Slow ", "slow", "", "quiet"] }));
    expect(ok).toMatchObject({ ok: true, card: { title: "T", themes: ["Slow", "quiet"] } });
    for (const bad of [null, "x", [], card({ title: 5 }), card({ title: "  " }), card({ placement: "top" }), card({ story_type: "other" }), card({ themes: "slow" }), card({ themes: [3] }),
      card({ title: "x".repeat(301) }), card({ moment: "x".repeat(12001) }), card({ themes: ["x".repeat(41)] }), card({ themes: ["a", "b", "c", "d", "e", "f"] })]) {
      const r = validateCoreStory(bad); expect(r.ok).toBe(false); expect(typeof (r as any).message).toBe("string");
    }
    expect(validateCoreStory(card({ themes: ["a", "b", "c", "d", "e"] })).ok).toBe(true);
    expect(validateCoreStory(card({ story_type: null }))).toMatchObject({ ok: true });
  });
});

describe("saveCoreStory", () => {
  it("inserts with story_type, themes and origin core_prompt", async () => {
    const r = await saveCoreStory("t1", card({ themes: ["slow"], origin: "notes" }));
    expect(r).toMatchObject({ ok: true, data: { story_type: "origin", themes: ["slow"], origin: "core_prompt" } });
    expect(table("story_bank")[0]).toMatchObject({ talk_id: "t1", user_id: "u1", origin: "core_prompt", story_type: "origin" });
    expect(world.revalidated).toEqual(expect.arrayContaining(["/write/stories", "/today"]));
  });
  it("updates its own row and keeps the row's origin", async () => {
    world.tables.story_bank = [{ id: "s1", talk_id: "t1", user_id: "u1", origin: "whats_new", title: "Old", moment: "", story_type: "proof", themes: [] }];
    const r = await saveCoreStory("t1", card({ id: "s1", story_type: "proof", title: "New" }));
    expect(r).toMatchObject({ ok: true, data: { id: "s1", title: "New", origin: "whats_new" } });
    expect(table("story_bank")).toHaveLength(1);
  });
  it("fails when an update changes no row (another member's story, or one deleted)", async () => {
    world.tables.story_bank = [{ id: "s9", talk_id: "t1", user_id: "u2", title: "Theirs" }];
    expect(await saveCoreStory("t1", card({ id: "s9" }))).toMatchObject({ ok: false, code: "NOT_FOUND" });
    expect(await saveCoreStory("t1", card({ id: "gone" }))).toMatchObject({ ok: false });
    expect(table("story_bank")[0].title).toBe("Theirs");
  });
  it("refuses a free member, another member's talk, a signed-out visitor, bad input and a closed switch", async () => {
    world.member = false; expect(await saveCoreStory("t1", card())).toMatchObject({ ok: false, code: "PLAN_REQUIRED" });
    world.member = true; expect(await saveCoreStory("t2", card())).toMatchObject({ ok: false, code: "NOT_FOUND" });
    expect(await saveCoreStory(5 as any, card())).toMatchObject({ ok: false });
    expect(await saveCoreStory("t1", card({ story_type: null }))).toMatchObject({ ok: false, code: "BAD_CARD" });
    expect(await saveCoreStory("t1", card({ title: "x".repeat(301) }))).toMatchObject({ ok: false, code: "BAD_CARD", message: expect.stringContaining("too long") });
    world.tables.feature_flags = [{ key: "story_extract", enabled: false }];
    expect(await saveCoreStory("t1", card())).toMatchObject({ ok: false, code: "FEATURE_OFF" });
    world.user = null; world.tables.feature_flags = [{ key: "story_extract", enabled: true }];
    expect(await saveCoreStory("t1", card())).toMatchObject({ ok: false, code: "NOT_AUTHENTICATED" });
    expect(table("story_bank")).toHaveLength(0);
  });
  it("says plainly when the bank is full, security refuses or the write fails", async () => {
    world.failOn["story_bank.insert"] = { message: "ROW_LIMIT_REACHED", code: "23514" };
    expect(await saveCoreStory("t1", card())).toMatchObject({ ok: false, code: "ROW_LIMIT_REACHED", message: expect.stringContaining("full") });
    world.failOn["story_bank.insert"] = { message: "new row violates row-level security policy", code: "42501" };
    expect(await saveCoreStory("t1", card())).toMatchObject({ ok: false, code: "MEMBERSHIP_REQUIRED" });
    world.failOn["story_bank.insert"] = { message: "boom" };
    expect(await saveCoreStory("t1", card())).toMatchObject({ ok: false, code: "SAVE_FAILED" });
  });
});

describe("draftStoryFromNotes", () => {
  const NOTES = "I was twelve and the power went out in the middle of my first sale.";
  it("runs story_card with every prompt variable, forces the type, keeps only offered themes and never saves", async () => {
    world.generate.mockResolvedValue(modelOut());
    const r = await draftStoryFromNotes("t1", { storyType: "origin", notes: NOTES, replaces: "g0" });
    const call = world.generate.mock.calls[0];
    expect(call[0]).toBe("story_card");
    expect(call[1]).toMatchObject({ talkId: "t1", attempt: "attempt-g0", vars: { type_instruction: "Use story_type origin.", locked_idea: "Slow customers. People buy from people.", note_kind: "core story note", note: NOTES } });
    expect(call[1].vars.themes).toContain("slow");
    expect(r).toMatchObject({ ok: true, data: { missing: ["Who was there?"], generation: expect.stringContaining("gen-c1"), notice: null, card: { story_type: "origin", themes: ["slow"], title: "A title", raw_notes: NOTES } } });
    expect(table("story_bank")).toHaveLength(0);
  });
  it("sends all 12,000 accepted note characters with bounded idea context", async () => {
    world.generate.mockResolvedValue(modelOut());
    world.tables.ideas[0].belief_challenged = "ignored ".repeat(2000);
    const notes = "y".repeat(12000);
    const r = await draftStoryFromNotes("t1", { storyType: "origin", notes });
    const vars = world.generate.mock.calls[0][1].vars;
    expect(vars.note).toBe(notes);
    expect(inputChars(vars)).toBeLessThanOrEqual(actionSpec("story_card").maxInputChars!);
    expect(r).toMatchObject({ ok: true, data: { card: { raw_notes: notes } } });
  });
  it("says none yet when there is no locked idea, and shows the compliance notice", async () => {
    world.tables.ideas = []; world.generate.mockResolvedValue({ ok: true, result: { llmCallId: "c2", linterRan: false, output: {} } });
    const r = await draftStoryFromNotes("t1", { storyType: "vision", notes: NOTES });
    expect(world.generate.mock.calls[0][1].vars.themes).toBe("none");
    expect(r).toMatchObject({ ok: true, data: { notice: "notice", card: { story_type: "vision", title: "" } } });
  });
  it("refuses short or over-long notes, a bad type, a free member and a generation error without calling the model", async () => {
    expect(await draftStoryFromNotes("t1", { storyType: "origin", notes: "too short" })).toMatchObject({ ok: false, code: "TEXT_TOO_SHORT" });
    expect(await draftStoryFromNotes("t1", { storyType: "origin", notes: "x".repeat(12001) })).toMatchObject({ ok: false, code: "TOO_LONG" });
    expect(await draftStoryFromNotes("t1", { storyType: "nope" as any, notes: NOTES })).toMatchObject({ ok: false, code: "BAD_INPUT" });
    expect(await draftStoryFromNotes("t1", { storyType: "origin", notes: NOTES, replaces: 5 as any })).toMatchObject({ ok: false, code: "BAD_INPUT" });
    world.member = false; expect(await draftStoryFromNotes("t1", { storyType: "origin", notes: NOTES })).toMatchObject({ ok: false, code: "PLAN_REQUIRED" });
    world.member = true; world.tables.feature_flags = [];
    expect(await draftStoryFromNotes("t1", { storyType: "origin", notes: NOTES })).toMatchObject({ ok: false, code: "FEATURE_OFF" });
    expect(world.generate).not.toHaveBeenCalled();
    world.tables.feature_flags = [{ key: "story_extract", enabled: true }];
    world.generate.mockResolvedValue({ ok: false, code: "RATE_LIMITED", message: "slow down" });
    expect(await draftStoryFromNotes("t1", { storyType: "origin", notes: NOTES })).toMatchObject({ ok: false, code: "RATE_LIMITED", message: "slow down" });
  });
});

describe("What's new: add, edit, archive", () => {
  const add = (o: Record<string, unknown> = {}) => addUpdate("t1", { kind: "win", body: "Won a regional award.", ...o } as any);
  const yesterday = () => new Date(Date.now() - 86_400_000).toISOString().slice(0, 10);
  it("adds an update, with a link stored as text and never fetched", async () => {
    const r = await add({ happenedOn: yesterday(), link: " https://example.com/post " });
    expect(r).toMatchObject({ ok: true, data: { kind: "win", body: "Won a regional award.", link: "https://example.com/post", happened_on: yesterday() } });
    expect(table("whats_new_items")[0]).toMatchObject({ talk_id: "t1", user_id: "u1" });
    expect(world.fetch).not.toHaveBeenCalled();
  });
  it("refuses every bad input and saves nothing", async () => {
    const bad: [Record<string, unknown>, string][] = [
      [{ kind: "party" }, "BAD_INPUT"], [{ body: 5 }, "BAD_INPUT"], [{ body: "   " }, "BODY_REQUIRED"], [{ body: "x".repeat(4001) }, "TOO_LONG"],
      [{ happenedOn: "2026-02-31" }, "BAD_DATE"], [{ happenedOn: "next week" }, "BAD_DATE"], [{ happenedOn: new Date(Date.now() + 3 * 86_400_000).toISOString().slice(0, 10) }, "BAD_DATE"],
      [{ link: "javascript:alert(1)" }, "BAD_LINK"], [{ link: "ftp://example.com" }, "BAD_LINK"], [{ link: "not a link" }, "BAD_LINK"], [{ link: `https://example.com/${"a".repeat(500)}` }, "BAD_LINK"], [{ link: 7 }, "BAD_INPUT"],
    ];
    for (const [o, code] of bad) expect(await add(o)).toMatchObject({ ok: false, code });
    expect(await addUpdate("t1", null as any)).toMatchObject({ ok: false, code: "BAD_INPUT" });
    expect(table("whats_new_items")).toHaveLength(0);
  });
  it("accepts a day or two ahead for time zones, and an empty date or link as none", async () => {
    expect(await add({ happenedOn: new Date().toISOString().slice(0, 10), link: "", })).toMatchObject({ ok: true, data: { link: null, happened_on: expect.any(String) } });
    expect(await add({ happenedOn: "", link: null })).toMatchObject({ ok: true, data: { happened_on: null } });
  });
  it("refuses a free member and another member's talk, and maps the 300 limit", async () => {
    world.member = false; expect(await add()).toMatchObject({ ok: false, code: "PLAN_REQUIRED" });
    world.member = true; expect(await addUpdate("t2", { kind: "win", body: "x" })).toMatchObject({ ok: false, code: "NOT_FOUND" });
    world.failOn["whats_new_items.insert"] = { message: "ROW_LIMIT_REACHED" };
    expect(await add()).toMatchObject({ ok: false, code: "ROW_LIMIT_REACHED", message: expect.stringContaining("300") });
    world.failOn["whats_new_items.insert"] = { message: "boom" };
    expect(await add()).toMatchObject({ ok: false, code: "SAVE_FAILED" });
  });
  it("edits and archives its own rows, and treats another member's row as missing", async () => {
    world.tables.whats_new_items = [{ id: "w1", talk_id: "t1", user_id: "u1", kind: "win", body: "old", status: "new", link: null, draft: null, story_id: null }, { id: "w9", talk_id: "t2", user_id: "u2", kind: "win", body: "theirs", status: "new" }];
    expect(await editUpdate("w1", { kind: "media", body: "new body" })).toMatchObject({ ok: true, data: { kind: "media", body: "new body" } });
    expect(await editUpdate("w1", { kind: "media", body: "" })).toMatchObject({ ok: false, code: "BODY_REQUIRED" });
    expect(await editUpdate("w9", { kind: "media", body: "hijack" })).toMatchObject({ ok: false, code: "NOT_FOUND" });
    expect(await archiveUpdate("w9")).toMatchObject({ ok: false });
    expect(table("whats_new_items")[1].body).toBe("theirs");
    expect(await archiveUpdate("w1")).toEqual({ ok: true });
    expect(table("whats_new_items")[0].status).toBe("archived");
    expect(await archiveUpdate("w1")).toMatchObject({ ok: false, code: "NOT_FOUND" });
    expect(await archiveUpdate(9 as any)).toMatchObject({ ok: false, code: "BAD_INPUT" });
    world.member = false; world.tables.whats_new_items[0].status = "new";
    expect(await archiveUpdate("w1")).toMatchObject({ ok: false, code: "PLAN_REQUIRED" });
  });
});

describe("What's new: turn into a story and save to the bank", () => {
  const seed = (o: Record<string, unknown> = {}) => { world.tables.whats_new_items = [{ id: "w1", talk_id: "t1", user_id: "u1", kind: "media", body: "Featured on a local podcast.", status: "new", link: null, draft: null, story_id: null, happened_on: null, ...o }]; };
  it("drafts with the kind's label and 'Suggest the best story_type.', stores the draft and marks it drafted", async () => {
    seed(); world.generate.mockResolvedValue(modelOut());
    const r = await turnIntoStory("w1");
    expect(world.generate.mock.calls[0][1].vars).toMatchObject({ note_kind: "Media mention", type_instruction: "Suggest the best story_type.", note: "Featured on a local podcast.", locked_idea: expect.any(String) });
    expect(r).toMatchObject({ ok: true, data: { item: { status: "drafted" }, card: { story_type: "proof", themes: ["slow"] }, missing: ["Who was there?"] } });
    expect(table("whats_new_items")[0]).toMatchObject({ status: "drafted", draft: { title: "A title", story_type: "proof" } });
    expect(table("story_bank")).toHaveLength(0);
  });
  it("G-4: a long locked idea is bounded here and in the Story Bank, and a full update is sent whole", async () => {
    world.lockedIdea = "i".repeat(4100);
    try {
      seed({ body: "b".repeat(4000) }); world.generate.mockResolvedValue(modelOut());
      expect(await turnIntoStory("w1")).toMatchObject({ ok: true });
      expect(await draftStoryFromNotes("t1", { storyType: "origin", notes: "n".repeat(12000) })).toMatchObject({ ok: true });
      const [fromUpdate, fromNotes] = world.generate.mock.calls.map((x) => x[1].vars);
      expect(fromUpdate.note).toHaveLength(4000); expect(fromNotes.note).toHaveLength(12000);
      for (const vars of [fromUpdate, fromNotes]) {
        expect(vars.locked_idea).toHaveLength(2000);
        expect(inputChars(vars)).toBeLessThanOrEqual(actionSpec("story_card").maxInputChars!);
      }
    } finally { world.lockedIdea = null; }
  });
  it("uses one attempt for a retry and a new one once the draft has changed", async () => {
    seed(); world.generate.mockResolvedValue(modelOut());
    world.failOn["whats_new_items.update"] = { message: "boom" };
    expect(await turnIntoStory("w1")).toMatchObject({ ok: false, code: "SAVE_FAILED", message: expect.stringContaining("not charged") });
    delete world.failOn["whats_new_items.update"];
    await turnIntoStory("w1");
    await turnIntoStory("w1");
    const [a, b, c] = world.generate.mock.calls.map((x) => x[1].attempt);
    expect(a).toBe(b); expect(c).not.toBe(b);
  });
  it("refuses a saved item, a free member, a closed switch and keeps the model's error", async () => {
    seed({ status: "saved", story_id: "s1" }); expect(await turnIntoStory("w1")).toMatchObject({ ok: false, code: "ALREADY_SAVED" });
    seed(); world.member = false; expect(await turnIntoStory("w1")).toMatchObject({ ok: false, code: "PLAN_REQUIRED" });
    world.member = true; world.tables.feature_flags = []; expect(await turnIntoStory("w1")).toMatchObject({ ok: false, code: "FEATURE_OFF" });
    expect(world.generate).not.toHaveBeenCalled();
    world.tables.feature_flags = [{ key: "story_extract", enabled: true }];
    world.generate.mockResolvedValue({ ok: false, code: "ALLOWANCE_EXHAUSTED", message: "used this month's 5" });
    expect(await turnIntoStory("w1")).toMatchObject({ ok: false, code: "ALLOWANCE_EXHAUSTED" });
    expect(await turnIntoStory("w1", 4 as any)).toMatchObject({ ok: false, code: "BAD_INPUT" });
  });
  it("saves the edited card with origin whats_new, links it and sets saved", async () => {
    seed({ status: "drafted" });
    const r = await saveDraftToBank("w1", card({ story_type: "proof", title: "Edited" }));
    expect(r).toMatchObject({ ok: true, data: { already: false, item: { status: "saved" } } });
    expect(table("story_bank")).toHaveLength(1);
    expect(table("story_bank")[0]).toMatchObject({ origin: "whats_new", title: "Edited", story_type: "proof", prompt_key: "whats_new:w1" });
    expect(table("whats_new_items")[0]).toMatchObject({ status: "saved", story_id: table("story_bank")[0].id });
  });
  it("never inserts a second story when the link failed the first time", async () => {
    seed({ status: "drafted" });
    world.failOn["whats_new_items.update"] = { message: "boom" };
    expect(await saveDraftToBank("w1", card())).toMatchObject({ ok: false, code: "LINK_FAILED", message: expect.stringContaining("will not be saved twice") });
    expect(table("story_bank")).toHaveLength(1);
    delete world.failOn["whats_new_items.update"];
    const again = await saveDraftToBank("w1", card({ title: "Edited after the failure" }));
    expect(again).toMatchObject({ ok: true });
    expect(table("story_bank")).toHaveLength(1);
    expect(table("story_bank")[0].title).toBe("Edited after the failure");
    expect(table("whats_new_items")[0]).toMatchObject({ status: "saved", story_id: table("story_bank")[0].id });
  });
  it("does not save an item that is already saved", async () => {
    seed({ status: "saved", story_id: "s1" });
    expect(await saveDraftToBank("w1", card())).toMatchObject({ ok: true, data: { storyId: "s1", already: true } });
    expect(table("story_bank")).toHaveLength(0);
  });
  it("refuses a bad card, a full bank, a free member and another member's item", async () => {
    seed({ status: "drafted" });
    expect(await saveDraftToBank("w1", card({ title: "" }))).toMatchObject({ ok: false, code: "BAD_CARD" });
    world.failOn["story_bank.insert"] = { message: "ROW_LIMIT_REACHED" };
    expect(await saveDraftToBank("w1", card())).toMatchObject({ ok: false, code: "ROW_LIMIT_REACHED" });
    delete world.failOn["story_bank.insert"];
    world.member = false; expect(await saveDraftToBank("w1", card())).toMatchObject({ ok: false, code: "PLAN_REQUIRED" });
    world.member = true; world.user = { id: "u2" };
    world.tables.whats_new_items[0].user_id = "u1";
    expect(await saveDraftToBank("w1", card())).toMatchObject({ ok: false });
    expect(table("story_bank")).toHaveLength(0);
  });
});
