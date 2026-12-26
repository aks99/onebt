import { readFileSync } from "node:fs";
import { join } from "node:path";
import { beforeEach, describe, expect, it, vi } from "vitest";

// The field registry, the version record and the four field actions, against a small in-memory stand-in for the
// client, so the tests look at what was written and not at which calls were made.

type Row = Record<string, any>;
const world = vi.hoisted(() => ({
  user: { id: "u1" } as { id: string } | null,
  tables: {} as Record<string, Row[]>,
  failOn: {} as Record<string, string>,         // "table.op" -> error message
  seq: 0,
  revalidated: [] as string[],
  generate: vi.fn(),
  packWrites: [] as any[], ideaWrites: [] as any[],
  packResult: { ok: true } as any, ideaResult: { ok: true } as any,
}));

function client() {
  const builder = (name: string) => {
    const rows = (world.tables[name] ??= []);
    let op = "select"; let payload: any; let opts: any; const filters: ((r: Row) => boolean)[] = []; let one = false; let max = Infinity; const sorts: [string, boolean][] = [];
    const q: any = {
      select: () => q,
      eq: (c: string, v: unknown) => { filters.push((r) => r[c] === v); return q; },
      neq: (c: string, v: unknown) => { filters.push((r) => r[c] !== v); return q; },
      order: (c: string, o?: { ascending?: boolean }) => { sorts.push([c, o?.ascending !== false]); return q; },
      limit: (n: number) => { max = n; return q; },
      maybeSingle: () => { one = true; return q; },
      insert: (p: any) => { op = "insert"; payload = p; return q; },
      update: (p: any) => { op = "update"; payload = p; return q; },
      upsert: (p: any, o: any) => { op = "upsert"; payload = p; opts = o; return q; },
      delete: () => { op = "delete"; return q; },
      then: (a: any, b: any) => Promise.resolve(run()).then(a, b),
    };
    const run = () => {
      const failure = world.failOn[`${name}.${op}`];
      if (failure) return { data: null, error: { message: failure } };
      const hit = () => rows.filter((r) => filters.every((f) => f(r)));
      let out: Row[];
      if (op === "insert") { const r = { id: `${name}-${++world.seq}`, created_at: `2026-12-25T10:00:${String(world.seq).padStart(2, "0")}Z`, ...payload }; rows.push(r); out = [r]; }
      else if (op === "upsert") {
        const cols = String(opts?.onConflict ?? "id").split(",");
        const found = rows.find((r) => cols.every((c) => r[c] === payload[c]));
        if (found) { Object.assign(found, payload); out = [found]; } else { const r = { ...payload }; rows.push(r); out = [r]; }
      }
      else if (op === "update") { out = hit(); out.forEach((r) => Object.assign(r, payload)); }
      else if (op === "delete") { out = hit(); out.forEach((r) => rows.splice(rows.indexOf(r), 1)); }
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

vi.mock("next/cache", () => ({ revalidatePath: (p: string, t?: string) => { world.revalidated.push(t ? `${p}#${t}` : p); } }));
vi.mock("@/lib/supabase/server", () => ({ currentUser: async () => world.user, supabaseServer: async () => client() }));
vi.mock("@/lib/ai/server", () => ({
  complianceNotice: (r: { linterRan: boolean }) => (r.linterRan ? null : "notice"),
  generationId: (r: { llmCallId: string }) => `gen-${r.llmCallId}`,
  replacingAttempt: (x: unknown) => `attempt-${String(x ?? "")}`,
}));
vi.mock("@/lib/workspace/generate", () => ({ runMemberGeneration: (...a: unknown[]) => world.generate(...a) }));
vi.mock("@/app/(app)/find/pitch/actions", () => ({
  updatePackField: async (id: string, key: string, value: string, source?: string) => {
    world.packWrites.push({ id, key, value, source });
    if (world.packResult.ok) { const p = world.tables.pitch_packs.find((r) => r.id === id); if (p) p.fields = { ...p.fields, [key]: value }; }
    return world.packResult;
  },
}));
vi.mock("@/app/(app)/find/idea-lab/actions", () => ({
  updateIdeaField: async (id: string, field: string, value: string, source: string) => {
    world.ideaWrites.push({ id, field, value, source });
    return world.ideaResult;
  },
}));

import { ideaFieldKey, ideaIdOf } from "@/lib/workspace/fieldKeys";
import { FIELD_REGISTRY, fieldFor, listFieldVersions, recordFieldVersion } from "@/lib/workspace/fields";
import { listVersions, polishField, restoreVersion, skipStep } from "@/lib/workspace/field-actions";

const sb = () => client() as any;
const versions = () => world.tables.field_versions ?? [];
const [IDEA_A, IDEA_B, IDEA_C] = ["11111111-1111-4111-8111-111111111111", "22222222-2222-4222-8222-222222222222", "33333333-3333-4333-8333-333333333333"];
const OWN = "I help founders keep customers so they can grow without burning out.";

beforeEach(() => {
  world.user = { id: "u1" }; world.tables = {}; world.failOn = {}; world.seq = 0; world.revalidated = []; world.generate.mockReset();
  world.packWrites = []; world.ideaWrites = []; world.packResult = { ok: true }; world.ideaResult = { ok: true };
  world.tables.talks = [{ id: "t1", user_id: "u1" }, { id: "t2", user_id: "u2" }];
  world.tables.feature_flags = [{ key: "workspace_v2", enabled: true }];
});

describe("FIELD_REGISTRY and fieldFor", () => {
  it("knows exactly the boxes of plan 4.4, each with a label and a limit", () => {
    const keys = Object.keys(FIELD_REGISTRY);
    expect(keys.filter((k) => k.startsWith("sentence."))).toHaveLength(6);
    expect(keys.filter((k) => k.startsWith("pitch."))).toHaveLength(8);
    for (const k of ["avatar.notes", "plan.where_start"]) expect(keys).toContain(k);
    expect(keys).toHaveLength(16);
    expect(fieldFor("sentence.hook")).toMatchObject({ label: expect.any(String), maxWords: 15 });
    expect(fieldFor("sentence.promise")?.maxWords).toBe(40);
    expect(fieldFor(ideaFieldKey(IDEA_A))).toMatchObject({ label: "Your idea in one sentence", maxWords: 15 });
    expect(ideaIdOf(ideaFieldKey(IDEA_A))).toBe(IDEA_A);
    expect(fieldFor("pitch.bio_150")?.maxWords).toBe(150);
  });
  it("answers null for anything else, prototype keys and non-strings included", () => {
    for (const k of ["idea.throughline", "idea.throughline.", "idea.throughline.i1", `idea.throughline.${IDEA_A}x`, `idea.throughline.${IDEA_A}.y`, `idea.antagonist.${IDEA_A}`, "", "sentence.nope", "pitch.titles", "pitch.links", "__proto__", "constructor", "toString", "hasOwnProperty", "sentence.__proto__", 5, null, undefined, {}]) expect(fieldFor(k)).toBeNull();
  });
});

describe("recordFieldVersion", () => {
  const base = { userId: "u1", talkId: "t1", fieldKey: "sentence.promise", source: "member" as const };
  it("writes a version, and skips one equal to the newest", async () => {
    await recordFieldVersion(sb(), { ...base, value: "one" });
    await recordFieldVersion(sb(), { ...base, value: "one" });
    await recordFieldVersion(sb(), { ...base, value: "two", source: "polish", llmCallId: "call-1" });
    expect(versions().map((v) => [v.value, v.source])).toEqual([["one", "member"], ["two", "polish"]]);
    expect(versions()[1]).toMatchObject({ talk_id: "t1", user_id: "u1", field_key: "sentence.promise", llm_call_id: "call-1" });
    await recordFieldVersion(sb(), { ...base, value: "one" });           // back to an older value is a new version
    expect(versions()).toHaveLength(3);
  });
  it("ignores empty text, an unknown box and a bad source", async () => {
    await recordFieldVersion(sb(), { ...base, value: "   " });
    await recordFieldVersion(sb(), { ...base, value: "" });
    await recordFieldVersion(sb(), { ...base, fieldKey: "sentence.nope", value: "x" });
    await recordFieldVersion(sb(), { ...base, value: "x", source: "llm" as any });
    expect(versions()).toHaveLength(0);
  });
  it("never throws, whether the read, the write or the client fails", async () => {
    world.failOn["field_versions.insert"] = "boom";
    await expect(recordFieldVersion(sb(), { ...base, value: "x" })).resolves.toBeUndefined();
    world.failOn = { "field_versions.select": "boom" };
    await expect(recordFieldVersion(sb(), { ...base, value: "y" })).resolves.toBeUndefined();
    await expect(recordFieldVersion({ from: () => { throw new Error("down"); } } as any, { ...base, value: "z" })).resolves.toBeUndefined();
    expect(versions()).toHaveLength(0);
  });
});

describe("listFieldVersions", () => {
  it("returns the newest first, 20 at most", async () => {
    for (let i = 1; i <= 25; i++) await recordFieldVersion(sb(), { userId: "u1", talkId: "t1", fieldKey: "avatar.notes", value: `v${i}`, source: "member" });
    await recordFieldVersion(sb(), { userId: "u1", talkId: "t1", fieldKey: "plan.where_start", value: "other", source: "member" });
    const list = (await listFieldVersions(sb(), "t1", "avatar.notes"))!;
    expect(list).toHaveLength(20);
    expect(list[0].value).toBe("v25");
    expect(list.every((v) => v.field_key === "avatar.notes")).toBe(true);
  });
  it("is null when the read fails and empty for an unknown box", async () => {
    world.failOn["field_versions.select"] = "boom";
    expect(await listFieldVersions(sb(), "t1", "avatar.notes")).toBeNull();
    expect(await listFieldVersions(sb(), "t1", "nope")).toEqual([]);
  });
});

describe("polishField", () => {
  const ok = (text: string, changed = true, linterRan = true) => ({ ok: true, result: { output: { text, changed, notes: ["fixed a comma", 5] }, llmCallId: "c1", linterRan } });
  const input = { talkId: "t1", fieldKey: "sentence.promise", text: OWN, mode: "grammar" as const };

  it("returns a usable suggestion with its generation and notice", async () => {
    world.generate.mockResolvedValue(ok("I help founders keep customers, so they can grow without burning out."));
    const r = await polishField(input);
    expect(r).toEqual({ ok: true, data: { suggestion: "I help founders keep customers, so they can grow without burning out.", changed: true, notes: ["fixed a comma"], generation: "gen-c1", notice: null } });
    expect(world.generate).toHaveBeenCalledWith("polish_grammar", expect.objectContaining({ talkId: "t1", idempotencyKey: "polish:t1:sentence.promise:grammar", vars: expect.objectContaining({ text: OWN, max_words: 40 }) }));
    expect(world.tables.field_versions).toBeUndefined();                  // nothing is written by a polish
  });
  it("keeps the member's text when the suggestion is over the limit, empty or identical", async () => {
    for (const suggestion of ["word ".repeat(41), "   ", OWN]) {
      world.generate.mockResolvedValue(ok(suggestion));
      const r = await polishField(input);
      expect(r).toMatchObject({ ok: true, data: { suggestion: OWN, changed: false } });
    }
  });
  it("lets the browser lower the word limit but never raise it", async () => {
    const eighteen = "one two three four five six seven eight nine ten eleven twelve thirteen fourteen fifteen sixteen";
    world.generate.mockResolvedValue(ok(eighteen));
    const hook = { talkId: "t1", fieldKey: "sentence.hook", text: OWN, mode: "stronger" as const };
    expect(await polishField({ ...hook, maxWords: 99 })).toMatchObject({ data: { suggestion: OWN, changed: false } });
    expect(world.generate.mock.calls[0][1].vars.max_words).toBe(15);
    world.generate.mockResolvedValue(ok("one two three four five six seven eight nine ten"));
    expect(await polishField({ ...hook, maxWords: 8 })).toMatchObject({ data: { suggestion: OWN, changed: false } });
    expect(world.generate.mock.calls[1][1].vars.max_words).toBe(8);
    // a field with no server limit takes the browser's
    world.generate.mockResolvedValue(ok("one two three four five six seven"));
    expect(await polishField({ talkId: "t1", fieldKey: "pitch.why_now", text: OWN, mode: "grammar", maxWords: 5 })).toMatchObject({ data: { changed: false } });
  });
  it("shows the compliance notice when the check could not run", async () => {
    world.generate.mockResolvedValue(ok("I help founders keep customers well so they grow without burning out.", true, false));
    expect(await polishField(input)).toMatchObject({ data: { notice: "notice" } });
  });
  it("refuses an unknown box, short or long text and bad arguments, without calling the runner", async () => {
    const bad: any[] = [
      { ...input, fieldKey: "__proto__" }, { ...input, fieldKey: "pitch.titles" }, { ...input, text: "too short" }, { ...input, text: "x".repeat(4001) },
      { ...input, mode: "other" }, { ...input, text: 5 }, { ...input, talkId: {} }, { ...input, replaces: 5 }, null, "x", undefined,
    ];
    for (const b of bad) { const r = await polishField(b); expect(r.ok).toBe(false); }
    expect(world.generate).not.toHaveBeenCalled();
  });
  it("answers plainly when signed out, and passes a refusal from the runner on", async () => {
    world.user = null;
    expect(await polishField(input)).toMatchObject({ ok: false, code: "NOT_AUTHENTICATED" });
    world.user = { id: "u1" };
    world.generate.mockResolvedValue({ ok: false, code: "PLAN_REQUIRED", message: "This is a member feature." });
    expect(await polishField(input)).toEqual({ ok: false, code: "PLAN_REQUIRED", message: "This is a member feature.", detail: undefined });
  });
  it("turns an unexpected failure into a plain answer", async () => {
    world.generate.mockRejectedValue(new Error("db down"));
    expect(await polishField(input)).toMatchObject({ ok: false, code: "TRY_AGAIN" });
  });
});

describe("listVersions", () => {
  it("lists the caller's versions and refuses an unknown box or bad arguments", async () => {
    await recordFieldVersion(sb(), { userId: "u1", talkId: "t1", fieldKey: "plan.where_start", value: "a", source: "member" });
    const r = await listVersions("t1", "plan.where_start");
    expect(r).toMatchObject({ ok: true, data: [{ value: "a" }] });
    expect(await listVersions("t1", "nope")).toMatchObject({ ok: false, code: "BAD_FIELD" });
    expect(await listVersions(5 as any, "plan.where_start")).toMatchObject({ ok: false });
    world.user = null;
    expect(await listVersions("t1", "plan.where_start")).toMatchObject({ ok: false, code: "NOT_AUTHENTICATED" });
    world.user = { id: "u1" }; world.failOn["field_versions.select"] = "boom";
    expect(await listVersions("t1", "plan.where_start")).toMatchObject({ ok: false, code: "TRY_AGAIN" });
  });
});

describe("restoreVersion", () => {
  const seed = async (fieldKey: string, ...values: string[]) => {
    for (const value of values) await recordFieldVersion(sb(), { userId: "u1", talkId: "t1", fieldKey, value, source: "polish" });
    return versions().filter((v) => v.field_key === fieldKey);
  };

  it("puts a sentence back as the member's text, keeps its blanks, and records it as the newest version", async () => {
    world.tables.talk_sentences = [{ talk_id: "t1", user_id: "u1", key: "promise", parts: { who: "founders" }, sentence: "newer text that is long enough", mode: "builder", source: "member", complete: false }];
    const [old] = await seed("sentence.promise", OWN, "newer text that is long enough");
    const r = await restoreVersion("t1", "sentence.promise", old.id);
    expect(r).toEqual({ ok: true, data: { value: OWN, source: "polish" } });
    expect(world.tables.talk_sentences[0]).toMatchObject({ sentence: OWN, mode: "freeform", parts: { who: "founders" }, complete: true, source: "polish" });
    expect(versions().at(-1)?.value).toBe(OWN);
    expect(versions()).toHaveLength(3);
    expect(world.revalidated).toContain("/find/promise");
  });
  it("saves a restored sentence as incomplete when it is over the word limit", async () => {
    const long = "word ".repeat(20).trim() + " and then some more words here";
    const [v] = await seed("sentence.hook", long);
    await restoreVersion("t1", "sentence.hook", v.id);
    expect(world.tables.talk_sentences[0]).toMatchObject({ key: "hook", sentence: long, complete: false });
  });
  it("sends a Pitch Pack box through the pack writer, and says so plainly when there is no pack", async () => {
    const [v] = await seed("pitch.bio_150", "An old bio that was good.");
    const none = await restoreVersion("t1", "pitch.bio_150", v.id);
    expect(none).toMatchObject({ ok: false, code: "NOT_RESTORED" });
    expect(world.packWrites).toHaveLength(0);
    expect(versions()).toHaveLength(1);
    world.tables.pitch_packs = [{ id: "p-old", talk_id: "t1", version: 1, fields: {} }, { id: "p-new", talk_id: "t1", version: 2, fields: {} }];
    const r = await restoreVersion("t1", "pitch.bio_150", v.id);
    expect(r).toMatchObject({ ok: true, data: { value: "An old bio that was good." } });
    expect(world.packWrites).toEqual([{ id: "p-new", key: "bio_150", value: "An old bio that was good.", source: "polish" }]);
  });
  it("passes on a refusal from the writer and records nothing", async () => {
    world.tables.pitch_packs = [{ id: "p1", talk_id: "t1", version: 1, fields: {} }];
    const [v] = await seed("pitch.why_now", "Old why now text.");
    world.packResult = { ok: false, code: "TOO_LONG", message: "Too long." };
    expect(await restoreVersion("t1", "pitch.why_now", v.id)).toEqual({ ok: false, code: "TOO_LONG", message: "Too long." });
    expect(versions()).toHaveLength(1);
  });
  it("puts an idea sentence back into the idea it came from, whichever one is locked, and never cuts it", async () => {
    world.tables.ideas = [{ id: IDEA_A, talk_id: "t1", user_id: "u1", status: "candidate" }, { id: IDEA_B, talk_id: "t1", user_id: "u1", status: "locked" }];
    const [v, tooLong] = await seed(ideaFieldKey(IDEA_A), "Burnout is a planning problem.", "one two three four five six seven eight nine ten eleven twelve thirteen fourteen fifteen sixteen");
    expect(await restoreVersion("t1", ideaFieldKey(IDEA_A), v.id)).toMatchObject({ ok: true });
    expect(world.ideaWrites).toEqual([{ id: IDEA_A, field: "throughline", value: "Burnout is a planning problem.", source: "llm" }]);
    const before = versions().length;
    expect(await restoreVersion("t1", ideaFieldKey(IDEA_A), tooLong.id)).toMatchObject({ ok: false, code: "NOT_RESTORED" });
    expect(world.ideaWrites).toHaveLength(1);
    expect(versions()).toHaveLength(before);
  });
  it("never mixes the sentences of two ideas on one talk", async () => {
    world.tables.ideas = [{ id: IDEA_A, talk_id: "t1", user_id: "u1", status: "candidate" }, { id: IDEA_B, talk_id: "t1", user_id: "u1", status: "candidate" }];
    const [a] = await seed(ideaFieldKey(IDEA_A), "Sentence of idea A.");
    await seed(ideaFieldKey(IDEA_B), "Sentence of idea B.");
    const list = await listVersions("t1", ideaFieldKey(IDEA_B));
    expect(list.ok && list.data!.map((x) => x.value)).toEqual(["Sentence of idea B."]);
    expect(await restoreVersion("t1", ideaFieldKey(IDEA_B), a.id)).toMatchObject({ ok: false, code: "NOT_FOUND" });
    expect(world.ideaWrites).toEqual([]);
  });
  it("refuses an idea that is archived, on another talk, or another member's", async () => {
    world.tables.ideas = [{ id: IDEA_A, talk_id: "t1", user_id: "u1", status: "archived" }, { id: IDEA_B, talk_id: "t9", user_id: "u1", status: "candidate" }, { id: IDEA_C, talk_id: "t1", user_id: "u2", status: "candidate" }];
    for (const id of [IDEA_A, IDEA_B, IDEA_C]) {
      const [v] = await seed(ideaFieldKey(id), "Some sentence here.");
      expect(await restoreVersion("t1", ideaFieldKey(id), v.id)).toMatchObject({ ok: false, code: "NOT_RESTORED" });
    }
    expect(world.ideaWrites).toEqual([]);
  });
  it("writes avatar notes and the plan's starting point directly, and fails when no row was changed", async () => {
    const [a] = await seed("avatar.notes", "Notes from before");
    expect(await restoreVersion("t1", "avatar.notes", a.id)).toMatchObject({ ok: false, code: "NOT_RESTORED" });
    world.tables.audience_avatars = [{ talk_id: "t1", user_id: "u1", notes: "now" }, { talk_id: "t2", user_id: "u2", notes: "someone else" }];
    expect(await restoreVersion("t1", "avatar.notes", a.id)).toMatchObject({ ok: true, data: { value: "Notes from before" } });
    expect(world.tables.audience_avatars.map((r) => r.notes)).toEqual(["Notes from before", "someone else"]);

    const [p] = await seed("plan.where_start", "Start with the hook");
    world.tables.stage_plans = [{ id: "sp-old", talk_id: "t1", user_id: "u1", status: "archived", where_start: "x" }];
    expect(await restoreVersion("t1", "plan.where_start", p.id)).toMatchObject({ ok: false, code: "NOT_RESTORED" });
    world.tables.stage_plans.push({ id: "sp1", talk_id: "t1", user_id: "u1", status: "active", where_start: "y" });
    expect(await restoreVersion("t1", "plan.where_start", p.id)).toMatchObject({ ok: true });
    expect(world.tables.stage_plans.map((r) => r.where_start)).toEqual(["x", "Start with the hook"]);
  });
  it("needs the id, the talk and the box to match", async () => {
    world.tables.audience_avatars = [{ talk_id: "t1", user_id: "u1", notes: "now" }];
    const [v] = await seed("avatar.notes", "old notes");
    expect(await restoreVersion("t1", "plan.where_start", v.id)).toMatchObject({ ok: false, code: "NOT_FOUND" });
    expect(await restoreVersion("t2", "avatar.notes", v.id)).toMatchObject({ ok: false, code: "NOT_FOUND" });
    expect(await restoreVersion("t1", "avatar.notes", "nope")).toMatchObject({ ok: false, code: "NOT_FOUND" });
    expect(world.tables.audience_avatars[0].notes).toBe("now");
  });
  it("is open to a free member (no membership check) but needs a signed-in account", async () => {
    world.tables.audience_avatars = [{ talk_id: "t1", user_id: "u1", notes: "now" }];
    const [v] = await seed("avatar.notes", "old notes");
    expect(await restoreVersion("t1", "avatar.notes", v.id)).toMatchObject({ ok: true });
    world.user = null;
    expect(await restoreVersion("t1", "avatar.notes", v.id)).toMatchObject({ ok: false, code: "NOT_AUTHENTICATED" });
  });
  it("gives plain answers for untrusted arguments and unexpected failures", async () => {
    for (const args of [[5, "a", "b"], ["t1", {}, "b"], ["t1", "avatar.notes", null], ["t1", "__proto__", "x"], ["t1", "constructor", "x"]] as any[]) {
      expect((await (restoreVersion as any)(...args)).ok).toBe(false);
    }
    world.failOn["field_versions.select"] = "boom";
    expect(await restoreVersion("t1", "avatar.notes", "v1")).toMatchObject({ ok: false, code: "TRY_AGAIN" });
  });
});

describe("skipStep", () => {
  it("marks and unmarks a step, and refreshes Today and the layout", async () => {
    expect(await skipStep("t1", "promise", true)).toEqual({ ok: true });
    expect(await skipStep("t1", "promise", true)).toEqual({ ok: true });      // pressing twice is one mark
    expect(world.tables.workspace_step_marks).toEqual([{ talk_id: "t1", user_id: "u1", step_key: "promise" }]);
    expect(world.revalidated).toEqual(expect.arrayContaining(["/today", "/#layout"]));
    await skipStep("t1", "avatar", true);
    expect(await skipStep("t1", "promise", false)).toEqual({ ok: true });
    expect(world.tables.workspace_step_marks.map((r) => r.step_key)).toEqual(["avatar"]);
  });
  it("accepts only the steps the next-step rule can insert", async () => {
    for (const s of ["promise", "stories", "avatar", "pitch", "scorecard", "plan30", "visibility"]) expect(await skipStep("t1", s as any, true)).toEqual({ ok: true });
    for (const s of ["idea", "journey", "launch", "whats_new", "brief", "__proto__", "constructor", "", 5, null]) expect((await skipStep("t1", s as any, true)).ok).toBe(false);
    expect(world.tables.workspace_step_marks).toHaveLength(7);
  });
  it("refuses another member's talk, bad arguments and a signed-out caller", async () => {
    expect(await skipStep("t2", "promise", true)).toMatchObject({ ok: false, code: "NOT_FOUND" });
    expect(await skipStep("t1", "promise", "yes" as any)).toMatchObject({ ok: false });
    expect(await skipStep(null as any, "promise", true)).toMatchObject({ ok: false });
    expect(world.tables.workspace_step_marks).toBeUndefined();
    world.user = null;
    expect(await skipStep("t1", "promise", true)).toMatchObject({ ok: false, code: "NOT_AUTHENTICATED" });
  });
  it("says so when the write fails", async () => {
    world.failOn["workspace_step_marks.upsert"] = "boom";
    expect(await skipStep("t1", "promise", true)).toMatchObject({ ok: false, code: "SAVE_FAILED" });
  });
});

describe("the workspace switch", () => {
  it("off: every field action refuses, and nothing is generated, restored or marked", async () => {
    world.tables.audience_avatars = [{ talk_id: "t1", user_id: "u1", notes: "now" }];
    await recordFieldVersion(sb(), { userId: "u1", talkId: "t1", fieldKey: "avatar.notes", value: "old notes", source: "member" });
    const id = versions()[0].id;
    const all = () => Promise.all([
      polishField({ talkId: "t1", fieldKey: "sentence.promise", text: OWN, mode: "grammar" }), listVersions("t1", "avatar.notes"),
      restoreVersion("t1", "avatar.notes", id), skipStep("t1", "promise", true),
    ]);
    for (const flags of [[{ key: "workspace_v2", enabled: false }], []]) {
      world.tables.feature_flags = flags;
      expect((await all()).map((r) => !r.ok && r.code)).toEqual(Array(4).fill("FEATURE_OFF"));
    }
    world.failOn["feature_flags.select"] = "down";
    expect((await all()).map((r) => !r.ok && r.code)).toEqual(Array(4).fill("TRY_AGAIN"));
    expect(world.generate).not.toHaveBeenCalled();
    expect(world.tables.audience_avatars[0].notes).toBe("now");
    expect(world.tables.workspace_step_marks ?? []).toEqual([]);
  });
});

describe("polishing an idea sentence", () => {
  const key = ideaFieldKey(IDEA_A);
  const ask = () => polishField({ talkId: "t1", fieldKey: key, text: "Rest is a skill that teams can learn", mode: "stronger" });
  it("takes its context from that idea, not from the locked one", async () => {
    world.tables.ideas = [{ id: IDEA_A, talk_id: "t1", user_id: "u1", status: "candidate", throughline: "Idea A" }, { id: IDEA_B, talk_id: "t1", user_id: "u1", status: "locked", throughline: "Idea B" }];
    world.generate.mockResolvedValue({ ok: true, result: { llmCallId: "c1", linterRan: true, output: { text: "Rest is a skill teams learn", notes: [] } } });
    expect(await ask()).toMatchObject({ ok: true, data: { changed: true } });
    expect(world.generate.mock.calls[0][1].vars.idea_sentence).toBe("Idea A");
  });
  it("refuses an idea that is not on the member's talk, before anything is generated", async () => {
    world.tables.ideas = [{ id: IDEA_A, talk_id: "t1", user_id: "u2", status: "candidate", throughline: "Theirs" }];
    expect(await ask()).toMatchObject({ ok: false, code: "NOT_FOUND" });
    expect(world.generate).not.toHaveBeenCalled();
  });
});

// The database accepts only the boxes the app has (0041). The two lists must stay the same.
describe("field keys and the database", () => {
  const sql = readFileSync(join(__dirname, "../../../packages/db/supabase/migrations/0041_workspace_brand_features.sql"), "utf8");
  const body = sql.slice(sql.indexOf("constraint field_versions_field_key_check check (field_key ~ ("), sql.indexOf("value text not null check (char_length(value) <= 20000)"));
  const pattern = new RegExp([...body.matchAll(/'([^']*)'/g)].map((x) => x[1]).join(""));
  it("every box of the app is accepted, and nothing else", () => {
    for (const k of [...Object.keys(FIELD_REGISTRY), ideaFieldKey(IDEA_A)]) expect(pattern.test(k), k).toBe(true);
    for (const k of ["idea.throughline", "idea.throughline.i1", "sentence.nope", "pitch.titles", "pitch.bio_150.x", "xavatar.notes", "avatar.notesx", ""]) expect(pattern.test(k), k).toBe(false);
    const listed = (group: string) => new RegExp(`${group}\\\\\\.\\(([^)]*)\\)`).exec(body)![1].split("|").map((x) => `${group}.${x}`);
    expect([...listed("sentence"), ...listed("pitch")].sort()).toEqual(Object.keys(FIELD_REGISTRY).filter((k) => /^(sentence|pitch)\./.test(k)).sort());
  });
});
