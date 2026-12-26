import { beforeEach, describe, expect, it, vi } from "vitest";

// updateIdeaField and the version list of "Your idea in one sentence" (plan 4.4). The real action runs against a small
// in-memory client; the question is which idea a version is recorded for. A talk holds several candidates, and each keeps its
// own list, so "Put this back" can never move one idea's sentence into another.

type Row = Record<string, any>;
const world = vi.hoisted(() => ({ user: { id: "u1" } as { id: string } | null, tables: {} as Record<string, Row[]>, failOn: {} as Record<string, string>, seq: 0, clock: 0 }));

function client() {
  const builder = (name: string) => {
    const rows = (world.tables[name] ??= []);
    let op = "select"; let payload: any; const filters: ((r: Row) => boolean)[] = []; let one = false; let max = Infinity; const sorts: [string, boolean][] = [];
    const q: any = {
      select: () => q,
      eq: (c: string, v: unknown) => { filters.push((r) => r[c] === v); return q; },
      is: (c: string, v: null) => { filters.push((r) => r[c] === v); return q; },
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
      if (failure) return { data: null, error: { message: failure } };
      const hit = () => rows.filter((r) => filters.every((f) => f(r)));
      let out: Row[];
      if (op === "insert") { const r = { id: `${name}-${++world.seq}`, created_at: `2026-12-25T10:00:${String(world.seq).padStart(2, "0")}Z`, ...payload }; rows.push(r); out = [r]; }
      // The database's touch trigger: every update moves updated_at forward.
      else if (op === "update") { out = hit(); out.forEach((r) => Object.assign(r, payload, { updated_at: `2026-12-25T11:00:${String(++world.clock).padStart(2, "0")}Z` })); }
      else {
        out = hit();
        for (const [c, asc] of [...sorts].reverse()) out = [...out].sort((a, b) => (a[c] < b[c] ? -1 : a[c] > b[c] ? 1 : 0) * (asc ? 1 : -1));
        out = out.slice(0, max).map((r) => ({ ...r }));   // a read is a copy, as over the wire
      }
      return { data: one ? out[0] ?? null : out, error: null };
    };
    return q;
  };
  return { from: builder };
}

vi.mock("next/cache", () => ({ revalidatePath: () => {} }));
vi.mock("@/lib/analytics/server", () => ({ trackLater: () => {} }));
vi.mock("@/lib/errors/report", () => ({ reportError: () => {} }));
vi.mock("@/lib/supabase/server", () => ({ currentUser: async () => world.user, supabaseServer: async () => client() }));
vi.mock("@/lib/ai/server", () => ({ attemptToken: () => "a", complianceNotice: () => null, generationId: () => "g", replacingAttempt: () => "r", runActionForUser: vi.fn(), profileText: () => "" }));

import { ideaFieldKey } from "@/lib/workspace/fieldKeys";
import { pickIdea, updateIdeaField } from "@/app/(app)/find/idea-lab/actions";

const idea = (id: string, over: Row = {}) => ({ id: ID[id], talk_id: "t1", user_id: "u1", status: "candidate", source: "user", throughline: "", score: null, updated_at: `2026-12-25T09:00:0${id.slice(-1)}Z`, ...over });
const ID: Record<string, string> = { i1: "11111111-1111-4111-8111-111111111111", i2: "22222222-2222-4222-8222-222222222222" };
const versions = (id = "i1") => (world.tables.field_versions ?? []).filter((v) => v.field_key === ideaFieldKey(ID[id])).map((v) => `${v.value}|${v.source}`);
const edit = async (id: string, text: string, source: "user" | "llm" = "user") => {
  return updateIdeaField(ID[id], "throughline", text, source);
};

beforeEach(() => { world.user = { id: "u1" }; world.tables = {}; world.failOn = {}; world.seq = 0; world.clock = 0; });

describe("recording versions of the idea sentence", () => {
  it("the first edit keeps the sentence it replaces, with its own source, then records the new one", async () => {
    world.tables.ideas = [idea("i1", { throughline: "System wrote this first", source: "llm", score: { field_sources: { throughline: "llm" } } })];
    expect(await edit("i1", "My own words about it")).toMatchObject({ ok: true });
    expect(versions()).toEqual(["System wrote this first|system", "My own words about it|member"]);
  });

  it("an old sentence the member wrote is recorded as theirs; an accepted draft is recorded as From OneBigTalk", async () => {
    world.tables.ideas = [idea("i1", { throughline: "Mine before", source: "user" })];
    await edit("i1", "A draft from the system", "llm");
    expect(versions()).toEqual(["Mine before|member", "A draft from the system|system"]);
  });

  it("falls back to the row source when the field has no recorded author", async () => {
    world.tables.ideas = [idea("i1", { throughline: "Old", source: "interview", score: { field_sources: { antagonist: "user" } } })];
    await edit("i1", "New");
    expect(versions()).toEqual(["Old|system", "New|member"]);
  });

  it("does not record the same sentence twice, and an empty old sentence is not a version", async () => {
    world.tables.ideas = [idea("i1")];
    await edit("i1", "First sentence");
    await edit("i1", "First sentence");
    expect(versions()).toEqual(["First sentence|member"]);
  });

  it("a failure to record never fails the save", async () => {
    world.tables.ideas = [idea("i1", { throughline: "Before" })];
    world.failOn["field_versions.insert"] = "boom";
    expect(await edit("i1", "After")).toMatchObject({ ok: true });
    expect(world.tables.ideas[0].throughline).toBe("After");
    world.failOn = { "ideas.select": "down" };
    world.tables.ideas = [idea("i1", { throughline: "Before" })];
    expect(await edit("i1", "After")).toMatchObject({ ok: false });   // the row read itself failed: that is the old behavior
  });

  it("two candidates: each edit goes to its own list, never into the other's", async () => {
    world.tables.ideas = [idea("i1", { throughline: "One" }), idea("i2", { throughline: "Two" })];
    await edit("i2", "Two edited"); await edit("i1", "One edited"); await edit("i2", "Two again");
    expect(versions("i1")).toEqual(["One|member", "One edited|member"]);
    expect(versions("i2")).toEqual(["Two|member", "Two edited|member", "Two again|member"]);
  });

  it("a candidate keeps its versions while another idea is locked", async () => {
    world.tables.ideas = [idea("i1", { throughline: "Locked one", status: "locked" }), idea("i2", { throughline: "Candidate" })];
    await edit("i2", "Candidate edited");
    expect(versions("i1")).toEqual([]);
    expect(versions("i2")).toEqual(["Candidate|member", "Candidate edited|member"]);
  });

  it("an edit to the locked idea is recorded", async () => {
    world.tables.ideas = [idea("i1", { throughline: "Locked one", status: "locked" }), idea("i2", { throughline: "Candidate" })];
    await edit("i1", "Locked edited");
    expect(versions()).toEqual(["Locked one|member", "Locked edited|member"]);
  });

  it("an archived idea records nothing", async () => {
    world.tables.ideas = [idea("i1", { throughline: "Old", status: "archived" }), idea("i2", { throughline: "Live" })];
    await edit("i1", "Edited while archived");
    expect(world.tables.field_versions ?? []).toEqual([]);
  });

  it("rejects overlong edits without changing the row or recording a shortened version", async () => {
    const current: Row = idea("i1", { throughline: "Before", evidence_notes: "Existing evidence" });
    world.tables.ideas = [current];
    expect(await edit("i1", "word ".repeat(16))).toMatchObject({ ok: false, code: "TOO_LONG" });
    expect(await updateIdeaField(ID.i1, "evidence_notes", "x".repeat(2001))).toMatchObject({ ok: false, code: "TOO_LONG" });
    expect(current).toMatchObject({ throughline: "Before", evidence_notes: "Existing evidence" });
    expect(versions()).toEqual([]);

    const boundary = "word ".repeat(15).trim();
    expect(await edit("i1", boundary)).toMatchObject({ ok: true });
    expect(versions()).toEqual(["Before|member", boundary + "|member"]);
    expect(await updateIdeaField(ID.i1, "evidence_notes", "x".repeat(2000))).toMatchObject({ ok: true });
    expect(current.evidence_notes).toHaveLength(2000);
  });

  it("other fields never touch the version list", async () => {
    world.tables.ideas = [idea("i1")];
    await updateIdeaField(ID.i1, "antagonist", "Some critics");
    expect(versions()).toEqual([]);
  });
});

it("a stale onboarding pick cannot replace the locked idea's title", async () => {
  const talk = { id: "t1", user_id: "u1", title: "The locked title", idea_id: ID.i2 as string | null };
  world.tables.talks = [talk];
  world.tables.ideas = [idea("i1", { title_working: "Candidate title" })];
  expect(await pickIdea(ID.i1)).toMatchObject({ ok: false, code: "ANOTHER_IDEA_LOCKED" });
  expect(talk.title).toBe("The locked title");
  talk.idea_id = null;
  expect(await pickIdea(ID.i1)).toMatchObject({ ok: true });
  expect(talk.title).toBe("Candidate title");
});
