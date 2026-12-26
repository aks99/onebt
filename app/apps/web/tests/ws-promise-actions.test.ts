import { beforeEach, describe, expect, it, vi } from "vitest";

// The Speaker Promise actions against a small in-memory stand-in for the client: what is saved, what is refused, and
// that a suggestion never writes.

type Row = Record<string, any>;
const world = vi.hoisted(() => ({
  user: { id: "u1" } as { id: string } | null, access: true,
  tables: {} as Record<string, Row[]>, failOn: {} as Record<string, string>, seq: 0, revalidated: [] as string[], generate: vi.fn(),
}));

function client() {
  const builder = (name: string) => {
    const rows = (world.tables[name] ??= []);
    let op = "select"; let payload: any; let opts: any; const filters: ((r: Row) => boolean)[] = []; let one = false; let max = Infinity; const sorts: [string, boolean][] = [];
    const q: any = {
      select: () => q,
      eq: (c: string, v: unknown) => { filters.push((r) => r[c] === v); return q; },
      neq: (c: string, v: unknown) => { filters.push((r) => (c === "parts" ? JSON.stringify(r[c]) : r[c]) !== v); return q; },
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
  return { from: builder, rpc: async () => ({ data: world.access, error: null }) };
}

vi.mock("next/cache", () => ({ revalidatePath: (p: string) => { world.revalidated.push(p); } }));
vi.mock("@/lib/supabase/server", () => ({ currentUser: async () => world.user, supabaseServer: async () => client() }));
vi.mock("@/lib/talks", () => ({
  TalkLoadError: class extends Error {},
  currentTalk: async (uid: string, id?: string) => (world.tables.talks ?? []).find((t) => t.user_id === uid && (!id || t.id === id)) ?? null,
}));
vi.mock("@/lib/ai/server", () => ({
  complianceNotice: (r: { linterRan: boolean }) => (r.linterRan ? null : "notice"),
  generationId: (r: { llmCallId: string }) => `gen-${r.llmCallId}`,
  replacingAttempt: (x: unknown) => `attempt-${String(x ?? "")}`,
  profileText: (p: { display_name?: string } | null) => (p?.display_name ? `Name: ${p.display_name}` : ""),
}));
vi.mock("@/lib/workspace/generate", () => ({ runMemberGeneration: (...a: unknown[]) => world.generate(...a) }));
vi.mock("@/app/(app)/find/idea-lab/actions", () => ({}));

import { saveSentence, suggestSentence } from "@/app/(app)/find/promise/actions";
import { actionSpec } from "@onebigtalk/prompts";
import { inputChars } from "@/lib/ai/runAiAction";
import { compose, TEMPLATES } from "@/lib/workspace/sentences";

const rows = () => world.tables.talk_sentences ?? [];
const versions = () => world.tables.field_versions ?? [];
const FILLED = { who: "busy teachers", verb: "get", what: "their evenings back", result: "can teach with energy" };
const built = (over: Record<string, unknown> = {}) => ({ parts: FILLED, sentence: "", mode: "builder" as const, source: "member" as const, ...over });

beforeEach(() => {
  world.user = { id: "u1" }; world.access = true; world.tables = {}; world.failOn = {}; world.seq = 0; world.revalidated = []; world.generate.mockReset();
  world.tables.talks = [{ id: "t1", user_id: "u1" }, { id: "t2", user_id: "u2" }];
  world.tables.feature_flags = [{ key: "workspace_v2", enabled: true }];
});

describe("saveSentence", () => {
  it("composes the sentence on the server and ignores a forged one", async () => {
    const r = await saveSentence("t1", "promise", built({ sentence: "Send me your money." }));
    expect(r.ok).toBe(true);
    expect(rows()[0].sentence).toBe(compose("promise", FILLED));
    expect(rows()[0]).toMatchObject({ talk_id: "t1", user_id: "u1", key: "promise", mode: "builder", complete: true });
    expect(versions().map((v) => v.value)).toEqual([compose("promise", FILLED)]);
    expect(world.revalidated).toEqual(["/find/promise", "/today", "/find/pitch", "/write/brief", "/find/avatar"]);
  });
  it("saves the member's own words as they are, and a second save updates the same row", async () => {
    const own = "I help teachers get their evenings back so they teach well.";
    await saveSentence("t1", "promise", { parts: {}, sentence: own, mode: "freeform", source: "member" });
    await saveSentence("t1", "promise", { parts: {}, sentence: own + " Really.", mode: "freeform", source: "member" });
    expect(rows()).toHaveLength(1);
    expect(rows()[0]).toMatchObject({ sentence: own + " Really.", mode: "freeform", complete: true });
  });
  it("works for the party version, which has no blanks, even when sent as blanks", async () => {
    await saveSentence("t1", "party", { parts: {}, sentence: "I help teachers get their evenings back.", mode: "builder", source: "member" });
    expect(rows()[0]).toMatchObject({ key: "party", mode: "freeform", complete: true, sentence: "I help teachers get their evenings back." });
  });
  it("records a version only for a finished sentence or the member's own words", async () => {
    await saveSentence("t1", "promise", built({ parts: { who: "busy teachers" } }));
    expect(rows()[0]).toMatchObject({ complete: false });
    expect(rows()[0].sentence).toContain("[what]");
    expect(versions()).toHaveLength(0);
    await saveSentence("t1", "promise", { parts: { who: "x" }, sentence: "my half written own words", mode: "freeform", source: "member" });
    expect(versions()).toHaveLength(1);
  });
  it("does not replace saved freeform wording with empty blanks and clears a builder draft without storing the template", async () => {
    const own = "I help teachers get their evenings back.";
    await saveSentence("t1", "promise", { parts: {}, sentence: own, mode: "freeform", source: "member" });
    expect(await saveSentence("t1", "promise", built({ parts: {}, sentence: compose("promise", {}) }))).toEqual({ ok: true });
    expect(rows()[0]).toMatchObject({ sentence: own, complete: true });
    // Old rows can hold free text under a builder mode with no parts.
    rows()[0].mode = "builder";
    await saveSentence("t1", "promise", built({ parts: {} }));
    expect(rows()[0]).toMatchObject({ sentence: own, complete: true });

    await saveSentence("t1", "divergent", built({ parts: { usual: "Rest is lazy" } }));
    expect(await saveSentence("t1", "divergent", built({ parts: {} }))).toEqual({ ok: true });
    expect(rows()[1]).toMatchObject({ sentence: "", parts: {}, complete: false, mode: "builder" });
  });

  it("keeps free text containing template placeholders incomplete", async () => {
    const sentence = "I teach a workshop about how to [result].";
    await saveSentence("t1", "promise", { parts: {}, sentence, mode: "freeform", source: "member" });
    expect(rows()[0]).toMatchObject({ sentence, complete: false });
  });

  it("a version that could not be recorded does not fail the save", async () => {
    world.failOn["field_versions.insert"] = "boom";
    const r = await saveSentence("t1", "promise", built());
    expect(r.ok).toBe(true);
    expect(rows()).toHaveLength(1);
  });
  it("refuses a bad key, wrong types and a sentence over 1200 characters, saving nothing", async () => {
    const bad: [unknown, unknown, unknown][] = [
      ["t1", "nope", built()], ["t1", "__proto__", built()], ["t1", 5, built()], ["t1", "promise", null], ["t1", "promise", "text"],
      ["t1", "promise", built({ mode: "other" })], ["t1", "promise", built({ source: "llm" })], ["t1", "promise", built({ sentence: 5 })],
      ["t1", "promise", built({ parts: [] })], [5, "promise", built()], [null, "promise", built()],
    ];
    for (const [t, k, v] of bad) expect(await saveSentence(t as any, k as any, v as any)).toMatchObject({ ok: false });
    const long = await saveSentence("t1", "party", { parts: {}, sentence: "a".repeat(1201), mode: "freeform", source: "member" });
    expect(long).toMatchObject({ ok: false, code: "TOO_LONG" });
    expect(rows()).toHaveLength(0);
  });
  it("refuses a free member, a signed-out caller and another member's talk", async () => {
    world.access = false;
    expect(await saveSentence("t1", "promise", built())).toMatchObject({ ok: false, code: "PLAN_REQUIRED" });
    world.access = true;
    expect(await saveSentence("t2", "promise", built())).toMatchObject({ ok: false, code: "NOT_FOUND" });
    world.user = null;
    expect(await saveSentence("t1", "promise", built())).toMatchObject({ ok: false, code: "NOT_AUTHENTICATED" });
    expect(rows()).toHaveLength(0);
  });
  it("says so when the write changed no row or failed", async () => {
    world.failOn["talk_sentences.upsert"] = "down";
    expect(await saveSentence("t1", "promise", built())).toMatchObject({ ok: false, code: "SAVE_FAILED" });
    expect(versions()).toHaveLength(0);
  });
});

describe("suggestSentence", () => {
  const out = (parts: { blank: string; text: string }[], linterRan = true) => ({ ok: true, result: { llmCallId: "c1", linterRan, output: { parts, notes: ["No proof found"] } } });
  const lock = () => { world.tables.ideas = [{ id: "i1", talk_id: "t1", user_id: "u1", status: "locked", throughline: "Rest beats hustle" }]; };

  it("returns the blanks as a map and the notes, and never saves", async () => {
    lock();
    world.generate.mockResolvedValue(out([{ blank: "who", text: "busy teachers" }, { blank: "bogus", text: "x" }, { blank: "verb", text: "see" }], false));
    const r = await suggestSentence("t1", "promise", { who: "me" }, "g0");
    expect(r).toEqual({ ok: true, data: { parts: { who: "busy teachers", verb: "see" }, notes: ["No proof found"], generation: "gen-c1", notice: "notice" } });
    const [action, req] = world.generate.mock.calls[0];
    expect(action).toBe("sentence_suggest");
    expect(req).toMatchObject({ talkId: "t1", attempt: "attempt-g0" });
    expect(Object.keys(req.vars).sort()).toEqual(["blanks_json", "dossier", "idea_json", "parts_json", "profile", "sentence_key"]);
    expect(JSON.parse(req.vars.parts_json)).toEqual({ who: "me" });
    expect(rows()).toHaveLength(0);
    expect(versions()).toHaveLength(0);
  });
  it("fits full idea fields, the interview, and the largest set of typed blanks into the prompt budget", async () => {
    lock();
    const long = '"'.repeat(2000);
    Object.assign(world.tables.ideas[0], Object.fromEntries(
      ["title_working", "throughline", "belief_challenged", "antagonist", "evidence_notes", "audience_action", "why_this_speaker", "talk_type"].map((key) => [key, long]),
    ));
    world.tables.idea_dossiers = [{ user_id: "u1", talk_id: "t1", pasted_material: "notes ".repeat(2000) }];
    world.tables.profiles = [{ user_id: "u1", display_name: long }];
    world.generate.mockResolvedValue(out([]));
    const parts = Object.fromEntries(TEMPLATES.bio.slots.map((slot) => [slot.id, slot.options?.[0] ?? '"'.repeat(slot.maxChars)]));
    expect((await suggestSentence("t1", "bio", parts)).ok).toBe(true);
    const vars = world.generate.mock.calls[0][1].vars;
    expect(inputChars(vars)).toBeLessThanOrEqual(actionSpec("sentence_suggest").maxInputChars!);
    expect(JSON.parse(vars.idea_json).evidence_notes.length).toBeLessThan(long.length);
    expect(JSON.parse(vars.parts_json)).toEqual(parts);
    expect(vars.dossier).toHaveLength(6000);
  });

  it("needs a locked idea and says to lock it first", async () => {
    world.tables.ideas = [{ id: "i1", talk_id: "t1", user_id: "u1", status: "candidate" }];
    const r = await suggestSentence("t1", "promise", {});
    expect(r).toMatchObject({ ok: false, code: "IDEA_NOT_LOCKED" });
    expect((r as { message: string }).message).toMatch(/Lock your idea first/);
    expect(world.generate).not.toHaveBeenCalled();
  });
  it("is not offered for the party version, and refuses bad input and non-members", async () => {
    lock();
    expect(await suggestSentence("t1", "party", {})).toMatchObject({ ok: false, code: "NOT_OFFERED" });
    expect(await suggestSentence("t1", "nope", {})).toMatchObject({ ok: false, code: "BAD_INPUT" });
    expect(await suggestSentence("t1", "promise", [] as any)).toMatchObject({ ok: false, code: "BAD_INPUT" });
    expect(await suggestSentence("t2", "promise", {})).toMatchObject({ ok: false, code: "NOT_FOUND" });
    world.access = false;
    expect(await suggestSentence("t1", "promise", {})).toMatchObject({ ok: false, code: "PLAN_REQUIRED" });
    expect(world.generate).not.toHaveBeenCalled();
  });
  it("passes a refusal from the generator on, with its code", async () => {
    lock();
    world.generate.mockResolvedValue({ ok: false, code: "ALLOWANCE_EXHAUSTED", message: "used this month's 5" });
    expect(await suggestSentence("t1", "promise", {})).toMatchObject({ ok: false, code: "ALLOWANCE_EXHAUSTED" });
  });
});
