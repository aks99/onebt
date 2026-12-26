import { beforeEach, describe, expect, it, vi } from "vitest";

// updateIdeaField and the version list of "Your idea in one sentence" (plan 4.4). The real action runs against a small
// in-memory client; the question is which idea a version is recorded for, since "Put this back" writes to the locked
// idea, else the most recently updated one that is not archived.

type Row = Record<string, any>;
const world = vi.hoisted(() => ({ user: { id: "u1" } as { id: string } | null, tables: {} as Record<string, Row[]>, failOn: {} as Record<string, string>, seq: 0, clock: 0 }));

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

import { updateIdeaField } from "@/app/(app)/find/idea-lab/actions";

const idea = (id: string, over: Row = {}) => ({ id, talk_id: "t1", user_id: "u1", status: "candidate", source: "user", throughline: "", score: null, updated_at: `2026-12-25T09:00:0${id.slice(-1)}Z`, ...over });
const versions = () => (world.tables.field_versions ?? []).map((v) => `${v.value}|${v.source}`);
const edit = async (id: string, text: string, source: "user" | "llm" = "user") => {
  return updateIdeaField(id, "throughline", text, source);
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

  it("two candidates and none locked: the one that was just edited is the one put-back would write to, so it is recorded", async () => {
    world.tables.ideas = [idea("i1", { throughline: "One" }), idea("i2", { throughline: "Two" })];
    await edit("i2", "Two edited");
    expect(versions()).toEqual(["Two|member", "Two edited|member"]);
  });

  it("another idea is locked: an edit to a candidate records nothing, so its sentence cannot be put into the locked idea", async () => {
    world.tables.ideas = [idea("i1", { throughline: "Locked one", status: "locked" }), idea("i2", { throughline: "Candidate" })];
    await edit("i2", "Candidate edited");
    expect(versions()).toEqual([]);
    expect(world.tables.ideas[1].throughline).toBe("Candidate edited");
  });

  it("an edit to the locked idea is recorded", async () => {
    world.tables.ideas = [idea("i1", { throughline: "Locked one", status: "locked" }), idea("i2", { throughline: "Candidate" })];
    await edit("i1", "Locked edited");
    expect(versions()).toEqual(["Locked one|member", "Locked edited|member"]);
  });

  it("an archived idea records nothing", async () => {
    world.tables.ideas = [idea("i1", { throughline: "Old", status: "archived" }), idea("i2", { throughline: "Live" })];
    await edit("i1", "Edited while archived");
    expect(versions()).toEqual([]);
  });

  it("other fields never touch the version list", async () => {
    world.tables.ideas = [idea("i1")];
    await updateIdeaField("i1", "antagonist", "Some critics");
    expect(versions()).toEqual([]);
  });
});
