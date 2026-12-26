import { beforeEach, describe, expect, it, vi } from "vitest";
import { briefCompleteness, finalizeOutline, generateOutline, saveBrief, saveOutline, saveScriptEdit, startScript, undoDraftStart, writeNextSection } from "@/app/(app)/write/actions";
import { rescoreIdea, updateIdeaField } from "@/app/(app)/find/idea-lab/actions";
import { AiActionError, SPARK_BIO_LIMIT_MESSAGE, runAiAction, validate, type AiDeps, type Member } from "@/lib/ai/runAiAction";
import { checkOutput } from "@/lib/ai/outputChecks";
import { outputSchema } from "@onebigtalk/prompts";
import { OUTLINE_EMPTY_MESSAGE, BRIEF_MIN, briefChars, coverage, numbersCovered, numbersIn, outlineUsable, type OutlineDoc, type ScriptDoc } from "@/lib/write/rules";
import { mergeBriefAnswers } from "@/lib/write/briefMerge";
import { coverageOnSave, editSectionText, markChangedSections, sectionsWaiting, settleSection } from "@/lib/write/coverage";
import { draftFromEarlierOutline, startableOutline } from "@/lib/write/draft";
import { overlongMessage, STORY_LIMITS } from "@/lib/phase2b/limits";
import { validateStoryBank } from "@/lib/phase2b/validators";
import { POST as phase2bPost } from "@/app/api/phase2b/route";

// Astra 6.3, group C (Write): A2-H1, H3, M1 to M6, M9 (stories), M21, M22, L1 on the server side.

const mocks = vi.hoisted(() => ({ from: vi.fn(), rpc: vi.fn(), runAction: vi.fn(), talk: vi.fn() }));
vi.mock("next/cache", () => ({ revalidatePath: vi.fn() }));
vi.mock("@/lib/analytics/server", () => ({ trackLater: vi.fn() }));
vi.mock("@/lib/supabase/server", () => ({
  currentUser: async () => ({ id: "member", email: "member@example.com" }),
  supabaseServer: async () => ({ from: mocks.from, rpc: mocks.rpc }),
}));
vi.mock("@/lib/talks", () => ({ currentTalk: mocks.talk }));
vi.mock("@/lib/phase2-gate", () => ({ phase2Gate: async () => ({ ok: true }) }));
vi.mock("@/lib/ai/server", async (load) => ({ ...await load<typeof import("@/lib/ai/server")>(), runActionForUser: mocks.runAction }));

type Result = { data: unknown; error: { message: string; code?: string } | null };
function table(...results: Partial<Result>[]) {
  const queue = results.map((r) => ({ data: r.data ?? null, error: r.error ?? null }));
  const next = () => (queue.length > 1 ? queue.shift()! : queue[0] ?? { data: null, error: null });
  const t: Record<string, any> = {};
  for (const method of ["select", "eq", "in", "is", "not", "order", "limit", "update", "insert", "upsert", "delete"]) t[method] = vi.fn(() => t);
  t.single = vi.fn(async () => next());
  t.maybeSingle = vi.fn(async () => next());
  t.then = (done: (value: Result) => unknown) => Promise.resolve(next()).then(done);
  return t;
}
function tables(map: Record<string, ReturnType<typeof table>>) { mocks.from.mockImplementation((n: string) => map[n] ?? (map[n] = table({ data: null }))); return map; }

const section = (id: string, text: string, extra: Partial<ScriptDoc["sections"][number]> = {}) => ({ id, kind: "hook" as const, title: id, text, target_seconds: 60, ending_point: false, covered_point_ids: [], uncovered: [], ...extra });
const point = (id: string, text: string) => ({ id, kind: "claim" as const, text, source: "brief" as const, consent: "not_a_story" as const });
const outlineSection = (id: string, purpose: string, talking_points: ReturnType<typeof point>[] = []) => ({ id, kind: "hook" as const, purpose, talking_points, story_slot: false, target_seconds: 60, target_words: 150, ending_point: false });
const usableOutline: OutlineDoc = { sections: [outlineSection("hook", "Open", [point("p1", "the night shift"), point("p2", "the stop rule")])] };

beforeEach(() => {
  vi.resetAllMocks();
  mocks.rpc.mockImplementation(async () => ({ data: null, error: null }));
});

// ---------------------------------------------------------------------------------------------------
describe("A2-M3 one count for the brief", () => {
  it("counts like meaningful_chars: runs of white space once, none at the ends, code points", () => {
    expect(briefChars({ a: " ".repeat(500) })).toBe(0);
    expect(briefChars({ a: "  one   two \n\n three  ", b: "x" })).toBe("one two three".length + 1);
    expect(briefChars({ a: "😀😀" })).toBe(2);
    expect(briefChars({ a: "a".repeat(499), b: " ".repeat(10) })).toBeLessThan(BRIEF_MIN);
  });
  it("a final save of 500 spaces is refused before the database is asked", async () => {
    const r = await saveBrief("talk", { idea: " ".repeat(600) }, true, { briefId: null, revision: null });
    expect(r).toMatchObject({ ok: false, code: "BRIEF_TOO_SHORT" });
    expect(mocks.rpc).not.toHaveBeenCalled();
  });
});

describe("A2-H1 saveBrief goes through save_idea_brief with the brief and revision the screen was made from", () => {
  it("sends the id and revision and returns id, revision, isDraft and chars", async () => {
    mocks.rpc.mockResolvedValue({ data: { status: "saved", id: "b1", version: 1, revision: 4, is_draft: true, char_count: 5 }, error: null });
    const r = await saveBrief("talk", { idea: "Hello" }, false, { briefId: "b1", revision: 3 });
    expect(mocks.rpc).toHaveBeenCalledWith("save_idea_brief", { p_talk: "talk", p_brief: "b1", p_revision: 3, p_answers: { idea: "Hello" }, p_final: false });
    expect(r).toEqual({ ok: true, data: { id: "b1", briefId: "b1", revision: 4, isDraft: true, chars: 5, saved: false } });
  });
  it("a conflict writes nothing and hands back the stored answers", async () => {
    mocks.rpc.mockResolvedValue({ data: { status: "conflict", id: "b1", version: 2, revision: 7, is_draft: false, char_count: 9, answers: { idea: "Theirs" } }, error: null });
    const r = await saveBrief("talk", { idea: "Mine" }, false, { briefId: "b1", revision: 3 });
    expect(r).toMatchObject({ ok: false, code: "CONFLICT", detail: { briefId: "b1", revision: 7, isDraft: false, answers: { idea: "Theirs" } } });
    expect(mocks.rpc).toHaveBeenCalledTimes(1);
  });
  it("merges per question: untouched takes the other tab, my own change stays, a clash is named", () => {
    const base = { a: "old a", b: "old b", c: "old c", d: "old d" };
    const mine = { a: "old a", b: "my b", c: "my c", d: "old d" };
    const theirs = { a: "their a", b: "old b", c: "their c", d: "old d" };
    const { merged, clashes } = mergeBriefAnswers(base, mine, theirs);
    expect(merged).toEqual({ a: "their a", b: "my b", c: "my c", d: "old d" });
    expect(clashes).toEqual(["c"]);
    expect(mergeBriefAnswers({ a: "x" }, { a: "same" }, { a: "same" }).clashes).toEqual([]);
  });
});

describe("A2-M2 completeness belongs to the revision it was made for", () => {
  const brief = { id: "b1", talk_id: "talk", revision: 5, char_count: 600, answers: { idea: "x" } };
  const ok = { ok: true, result: { output: { answers: [], ready_for_outline: true, note: "fine" } } };
  it("puts the revision in the retry key and stores through save_brief_completeness", async () => {
    tables({ idea_briefs: table({ data: brief }) });
    mocks.runAction.mockResolvedValue(ok);
    mocks.rpc.mockResolvedValue({ data: true, error: null });
    expect(await briefCompleteness("b1")).toMatchObject({ ok: true });
    expect(mocks.runAction.mock.calls[0][1].idempotencyKey).toBe("brief-completeness:b1:5");
    expect(mocks.rpc).toHaveBeenCalledWith("save_brief_completeness", { p_brief: "b1", p_revision: 5, p_completeness: ok.result.output });
  });
  it("says so when the answers changed meanwhile or the store failed", async () => {
    tables({ idea_briefs: table({ data: brief }) });
    mocks.runAction.mockResolvedValue(ok);
    mocks.rpc.mockResolvedValue({ data: false, error: null });
    expect(await briefCompleteness("b1")).toMatchObject({ ok: false, code: "BRIEF_CHANGED" });
    mocks.rpc.mockResolvedValue({ data: null, error: { message: "down" } });
    const r = await briefCompleteness("b1");
    expect(r).toMatchObject({ ok: false, code: "SAVE_FAILED" });
    expect((r as { message: string }).message).toContain("Nothing extra was charged; press Check completeness again.");
  });
});

// ---------------------------------------------------------------------------------------------------
describe("A2-M4 an empty outline is not saved, finalized or started from", () => {
  it("outlineUsable wants a purpose or a talking point with words", () => {
    expect(outlineUsable({ sections: [] })).toBe(false);
    expect(outlineUsable({ sections: [outlineSection("a", "  ", [point("p", " ")])] })).toBe(false);
    expect(outlineUsable({ sections: [outlineSection("a", "", [point("p", "words")])] })).toBe(true);
    expect(startableOutline({ sections: [] })).toBe(false);
  });
  it("saveOutline refuses it and writes nothing", async () => {
    const versions = table({ data: { outline_id: "o", status: "draft", doc: usableOutline } });
    tables({ outline_versions: versions });
    const r = await saveOutline("v1", { sections: [] });
    expect(r).toMatchObject({ ok: false, code: "OUTLINE_EMPTY" });
    expect(versions.insert).not.toHaveBeenCalled();
  });
  it("finalizeOutline refuses it, and maps the database's OUTLINE_EMPTY", async () => {
    tables({ outline_versions: table({ data: { doc: { sections: [] } } }) });
    expect(await finalizeOutline("v1")).toMatchObject({ ok: false, code: "OUTLINE_EMPTY", message: OUTLINE_EMPTY_MESSAGE });
    expect(mocks.rpc).not.toHaveBeenCalled();
    tables({ outline_versions: table({ data: { doc: usableOutline } }) });
    mocks.rpc.mockResolvedValue({ data: null, error: { message: "OUTLINE_EMPTY: add at least one section" } });
    expect(await finalizeOutline("v1")).toMatchObject({ ok: false, code: "OUTLINE_EMPTY" });
  });
  it("startScript never starts from zero usable sections", async () => {
    tables({ outline_versions: table({ data: { id: "final", doc: { sections: [] } } }) });
    expect(await startScript("talk")).toMatchObject({ ok: false, code: "OUTLINE_EMPTY" });
  });
  it("a model answer with no usable section is BAD_OUTPUT", () => {
    expect(() => checkOutput("outline", { sections: [] })).toThrow();
    expect(() => checkOutput("outline", usableOutline)).not.toThrow();
  });
  it("generateOutline turns a failed talk read into TRY_AGAIN", async () => {
    mocks.talk.mockRejectedValue(Object.assign(new Error("x"), { name: "TalkLoadError" }));
    tables({});
    expect(await generateOutline("talk")).toMatchObject({ ok: false, code: "TRY_AGAIN" });
    expect(mocks.runAction).not.toHaveBeenCalled();
  });
});

// ---------------------------------------------------------------------------------------------------
describe("A2-M5 and A2-M21 output checks run before the charge and on saved results", () => {
  const member: Member = { id: "u1", role: "member", plan: "founding", hasMemberAccess: true, aiEnabled: true };
  const empty = { text: "   \n ", word_count: 0, covered_point_ids: [], uncovered: [], claims: [] };
  const good = { text: "It is three in the morning.", word_count: 5, covered_point_ids: [], uncovered: [], claims: [] };
  function deps(output: unknown, cached?: unknown) {
    const state = { released: [] as unknown[], finished: [] as { cacheKey: string | null; result: unknown }[], calls: 0 };
    const d: AiDeps = {
      flagEnabled: async () => true,
      reserveUsage: async () => ({ ledgerId: 1, credits: 60, allowanceTaken: true, fairUseTaken: false }),
      releaseUsage: async (id, note) => { state.released.push({ id, note }); },
      finishUsage: async (done) => { state.finished.push({ cacheKey: done.cacheKey, result: done.result }); },
      callModel: async (_m, _s, _u, schema) => { state.calls++; const isLinter = !!(schema as any).properties?.self_promotion_score; return { text: JSON.stringify(isLinter ? { flags: [], self_promotion_score: 0, blocking: false } : output), inputTokens: 1, outputTokens: 1, latencyMs: 1 }; },
      logCall: async () => "log",
      getCachedResult: async () => (cached as never) ?? null,
    };
    return { d, state };
  }
  const vars = { section_id: "s1", kind: "hook", target_words: 100, writing_sample: "", outline_json: "{}", prior_text: "", profile: "" };
  it("an empty script section is BAD_OUTPUT: released, not saved, not charged", async () => {
    const { d, state } = deps(empty);
    await expect(runAiAction("script_section", vars, member, { outlineStatus: "final", allowanceScopeId: "d1", cacheResult: true }, "k", d)).rejects.toMatchObject({ code: "BAD_OUTPUT" });
    expect(state.released).toHaveLength(1);
    expect(state.finished).toHaveLength(0);
  });
  it("checkOutput and the schema both refuse empty text", () => {
    expect(() => checkOutput("script_section", empty)).toThrow();
    expect(() => checkOutput("script_section", good)).not.toThrow();
    expect(() => validate(empty, outputSchema("script_section"))).not.toThrow();   // whitespace passes the schema, the check refuses it
    expect(() => validate({ ...empty, text: "" }, outputSchema("script_section"))).toThrow(/shorter than 1/);
  });
  it("a result saved earlier with empty text is not handed out again", async () => {
    const cachedEmpty = { output: empty, flags: [], blocking: false, linterRan: true, llmCallId: "old", promptVersion: "script_section.v1", model: "m", creditsCharged: 60 };
    const { d, state } = deps(good, cachedEmpty);
    const r = await runAiAction<typeof good>("script_section", vars, member, { outlineStatus: "final", allowanceScopeId: "d1", cacheResult: true }, "k", d);
    expect(r.output.text).toBe(good.text);
    expect(state.calls).toBeGreaterThan(0);
  });
  it("a saved good result still comes back without a model call", async () => {
    const cachedGood = { output: good, flags: [], blocking: false, linterRan: true, llmCallId: "old", promptVersion: "script_section.v1", model: "m", creditsCharged: 60 };
    const { d, state } = deps(good, cachedGood);
    const r = await runAiAction("script_section", vars, member, { outlineStatus: "final", allowanceScopeId: "d1", cacheResult: true }, "k", d);
    expect(r.llmCallId).toBe("old");
    expect(state.calls).toBe(0);
  });
  it("a bio with prohibited wording is refused by the same rules updateBio applies", () => {
    expect(() => checkOutput("bio_updater", { linkedin_about: "I am a TED speaker.", website_bio: "Fine.", signature_line: "Fine." })).toThrow(/compliance/);
    expect(() => checkOutput("bio_updater", { linkedin_about: "I spoke at an independently organized TEDx event.", website_bio: "Fine.", signature_line: "Fine." })).not.toThrow();
  });
  it("A2-M22 translates SPARK_BIO_LIMIT", async () => {
    const { d } = deps({ linkedin_about: "a", website_bio: "b", signature_line: "c" });
    d.reserveUsage = async () => { throw new Error("SPARK_BIO_LIMIT: the free plan includes one bio rewrite"); };
    const err = await runAiAction("bio_updater", { event_name: "E", year: "2027", current_texts: "{}", idea_json: "{}", profile: "" }, { ...member, plan: "spark", hasMemberAccess: false }, {}, "k", d).catch((e) => e);
    expect(err).toBeInstanceOf(AiActionError);
    expect(err).toMatchObject({ code: "SPARK_BIO_LIMIT", message: SPARK_BIO_LIMIT_MESSAGE });
    expect(SPARK_BIO_LIMIT_MESSAGE).toBe("The free plan includes one bio rewrite, and you have used it. Members can rewrite as often as they need.");
  });
});

// ---------------------------------------------------------------------------------------------------
describe("A2-M6 coverage of a section whose text changed", () => {
  const base: ScriptDoc = { sections: [section("hook", "Night shift and the stop rule.", { covered_point_ids: ["p1", "p2"] }), section("close", "Close.", { covered_point_ids: [] })] };
  it("typing marks the section; typing it back restores the saved state; other sections are untouched", () => {
    const typed = editSectionText(base, base, "hook", "Something else.");
    expect(typed.sections[0].coverage_checked).toBe(false);
    expect(typed.sections[1]).toEqual(base.sections[1]);
    expect(editSectionText(base, typed, "hook", base.sections[0].text).sections[0]).toEqual(base.sections[0]);
  });
  it("a marked section does not count as covered or uncovered, and totals say how many wait", () => {
    const marked = editSectionText(base, base, "hook", "Something else.");
    const cov = coverage(usableOutline, marked);
    expect(cov.covered).toBe(0);
    expect(cov.missing).toEqual(["p1", "p2"]);
    expect(cov.waiting).toBe(1);
    expect(sectionsWaiting(marked)).toBe(1);
    expect(coverage(usableOutline, base).covered).toBe(2);
  });
  it("settling ticks the points, lists the rest as uncovered and removes the mark", () => {
    const marked = editSectionText(base, base, "hook", "Only the night shift now.").sections[0];
    const settled = settleSection(marked, ["p1", "p2"], ["p1"]);
    expect(settled.coverage_checked).toBeUndefined();
    expect("coverage_checked" in settled).toBe(false);
    expect(settled.covered_point_ids).toEqual(["p1"]);
    expect(settled.uncovered.map((u) => u.id)).toEqual(["p2"]);
  });
  it("an AI pass marks only the sections whose text it changed", () => {
    const after = markChangedSections(base, { sections: [{ ...base.sections[0], text: "Tighter." }, base.sections[1]] });
    expect(after.sections[0].coverage_checked).toBe(false);
    expect("coverage_checked" in after.sections[1]).toBe(false);
  });
  it("saving a script edit marks changed sections, keeps the saved lists and lets the member settle one", async () => {
    const versions = table({ data: { id: "v1", doc: base, word_count: 6 } }, { data: { id: "v3", version: 3 } });
    tables({ scripts: table({ data: { id: "script", talk_id: "talk", slot_minutes: 10, target_wpm: 150, talks: { measured_wpm: null }, outline_versions: { doc: usableOutline } } }), script_versions: versions });
    mocks.rpc.mockImplementation(async (name: string) => ({ data: name === "next_script_version" ? 3 : null, error: null }));
    const typed: ScriptDoc = { sections: [{ ...base.sections[0], text: "Only the night shift now." }, base.sections[1]] };
    await saveScriptEdit("script", typed, "v1");
    const saved = versions.insert.mock.calls[0][0];
    expect(saved.doc.sections[0]).toMatchObject({ coverage_checked: false, covered_point_ids: ["p1", "p2"] });
    expect(saved.coverage).toMatchObject({ covered_point_ids: [], waiting: 1, missing: ["p1", "p2"] });
    // The member settles it: their ticks are kept and the mark is gone.
    const settled = coverageOnSave(base, { sections: [settleSection({ ...typed.sections[0], coverage_checked: false }, ["p1", "p2"], ["p1"]), typed.sections[1]] }, usableOutline, ["hook"]);
    expect(settled.sections[0]).toMatchObject({ covered_point_ids: ["p1"] });
    expect("coverage_checked" in settled.sections[0]).toBe(false);
  });
});

// ---------------------------------------------------------------------------------------------------
describe("A2-H3 a draft belongs to the outline version it was started from", () => {
  it("draftFromEarlierOutline: unknown or different origin is earlier, a matching origin is not", () => {
    const draft = { sections: [section("a", "x")] };
    expect(draftFromEarlierOutline({ draft_id: "d", draft_doc: draft, outline_version_id: "new", draft_outline_version_id: "old" })).toBe(true);
    expect(draftFromEarlierOutline({ draft_id: "d", draft_doc: draft, outline_version_id: "new", draft_outline_version_id: null })).toBe(true);
    expect(draftFromEarlierOutline({ draft_id: "d", draft_doc: draft, outline_version_id: "new", draft_outline_version_id: "new" })).toBe(false);
    expect(draftFromEarlierOutline({ draft_id: null, draft_doc: null, outline_version_id: "new", draft_outline_version_id: null })).toBe(false);
  });
  const row = (extra: Record<string, unknown>) => ({ id: "script", talk_id: "talk", slot_minutes: 10, target_wpm: 150, talks: { measured_wpm: null }, outline_version_id: "new", draft_revision: 1, draft_id: "d1", draft_doc: { sections: [section("hook", "Written already."), section("close", "")] }, outline_versions: { doc: usableOutline, status: "final" }, ...extra });
  it("writeNextSection does not continue a draft from an earlier outline, even with the same section ids", async () => {
    const outline: OutlineDoc = { sections: [outlineSection("hook", "Open"), outlineSection("close", "Close")] };
    tables({ scripts: table({ data: row({ draft_outline_version_id: "old", outline_versions: { doc: outline, status: "final" } }) }) });
    const r = await writeNextSection("script");
    expect(r).toMatchObject({ ok: false, code: "DRAFT_FROM_EARLIER_OUTLINE" });
    expect(mocks.runAction).not.toHaveBeenCalled();
  });
  it("it starts a fresh draft only when the member asked for that", async () => {
    const outline: OutlineDoc = { sections: [outlineSection("hook", "Open"), outlineSection("close", "Close")] };
    const scripts = table({ data: row({ draft_outline_version_id: "old", outline_versions: { doc: outline, status: "final" } }) }, { data: { id: "script" } });
    tables({ scripts, profiles: table({ data: null }), writing_samples: table({ data: null }), idea_briefs: table({ data: null }) });
    mocks.runAction.mockResolvedValue({ ok: false, code: "ALLOWANCE_EXHAUSTED", message: "none" });
    await writeNextSection("script", true);
    const update = scripts.update.mock.calls[0][0];
    expect(update.draft_doc.sections.every((s: { text: string }) => s.text === "")).toBe(true);
    expect(update.draft_id).not.toBe("d1");
  });
  it("a draft from the current outline is continued as before", async () => {
    const outline: OutlineDoc = { sections: [outlineSection("hook", "Open"), outlineSection("close", "Close")] };
    tables({ scripts: table({ data: row({ draft_outline_version_id: "new", outline_versions: { doc: outline, status: "final" } }) }), profiles: table({ data: null }), writing_samples: table({ data: null }), idea_briefs: table({ data: null }) });
    mocks.runAction.mockResolvedValue({ ok: false, code: "ALLOWANCE_EXHAUSTED", message: "none" });
    await writeNextSection("script");
    expect(mocks.runAction).toHaveBeenCalled();
  });
  it("startScript carries the old draft's outline version in the undo, and starts again on request", async () => {
    const finalV = { id: "new", doc: usableOutline };
    const old = { id: "script", outline_version_id: "old", draft_id: "d0", draft_doc: { sections: [section("hook", "Old text.")] }, draft_started_at: "t0", draft_outline_version_id: "old" };
    const scripts = table({ data: old }, { data: { id: "script" } });
    tables({ outline_versions: table({ data: finalV }), scripts });
    const r = await startScript("talk");
    expect(r).toMatchObject({ ok: true, data: { undo: { prev: { outlineVersionId: "old", draftId: "d0", draftOutlineVersionId: "old" } } } });
    // The script already stands on the new outline but holds a draft from the old one: only "fresh" replaces it.
    const stale = { ...old, outline_version_id: "new" };
    tables({ outline_versions: table({ data: finalV }), scripts: table({ data: stale }) });
    expect(await startScript("talk")).toEqual({ ok: true, data: { scriptId: "script" } });
    const again = table({ data: stale }, { data: { id: "script" } });
    tables({ outline_versions: table({ data: finalV }), scripts: again });
    expect(await startScript("talk", true)).toMatchObject({ ok: true, data: { undo: { prev: { draftOutlineVersionId: "old" } } } });
  });
  it("undo sends the old draft's outline version back with it", async () => {
    const scripts = table({ data: { draft_doc: { sections: [section("a", "")] }, draft_id: "mine" } }, { data: { id: "script" } });
    tables({ scripts });
    const written: ScriptDoc = { sections: [section("a", "Old text.")] };
    await undoDraftStart("script", { draftId: "mine", prev: { outlineVersionId: "ov-old", draftDoc: written, draftId: "d0", draftStartedAt: "t0", draftOutlineVersionId: "ov-old" } });
    expect(scripts.update).toHaveBeenCalledWith({ outline_version_id: "ov-old", draft_doc: written, draft_id: "d0", draft_started_at: "t0", draft_outline_version_id: "ov-old" });
  });
  it("SCRIPT_OUTLINE_CHANGED from the database becomes a clear message", async () => {
    const outline: OutlineDoc = { sections: [outlineSection("hook", "Open"), outlineSection("close", "Close")] };
    tables({ scripts: table({ data: row({ draft_outline_version_id: "new", draft_doc: { sections: [section("hook", ""), section("close", "")] }, outline_versions: { doc: outline, status: "final" } }) }), profiles: table({ data: null }), writing_samples: table({ data: null }), idea_briefs: table({ data: null }) });
    mocks.runAction.mockResolvedValue({ ok: true, result: { output: { text: "Words here.", word_count: 2, covered_point_ids: [], uncovered: [], claims: [] }, linterRan: true } });
    mocks.rpc.mockResolvedValue({ data: null, error: { message: "SCRIPT_OUTLINE_CHANGED" } });
    const r = await writeNextSection("script");
    expect(r).toMatchObject({ ok: false, code: "SCRIPT_OUTLINE_CHANGED" });
    expect((r as { message: string }).message).toMatch(/earlier outline|outline changed/);
  });
});

// ---------------------------------------------------------------------------------------------------
describe("A2-M1 a score belongs to the idea revision it was made for", () => {
  const idea = { id: "i1", talk_id: "talk", revision: 6, title_working: "T", throughline: "x", belief_challenged: "", antagonist: "", evidence_notes: "", audience_action: "", why_this_speaker: "", talk_type: "" };
  const card = { scores: [{ criterion: 1, level: 3, reason: "ok" }], gate_passed: true, fixes: [] };
  it("scores the row it read, keys the retry to the revision and stores through save_idea_score", async () => {
    tables({ ideas: table({ data: idea }) });
    mocks.runAction.mockResolvedValue({ ok: true, result: { output: card, flags: [] } });
    mocks.rpc.mockImplementation(async (name: string) => ({ data: name === "save_idea_score" ? "saved" : null, error: null }));
    expect(await rescoreIdea("i1")).toMatchObject({ ok: true });
    expect(mocks.runAction.mock.calls[0][1].idempotencyKey).toBe("scorecard:i1:6");
    expect(mocks.rpc).toHaveBeenCalledWith("save_idea_score", expect.objectContaining({ p_idea: "i1", p_revision: 6 }));
    expect(mocks.rpc.mock.calls.find((c) => c[0] === "save_idea_score")![1].p_score.field_sources).toBeUndefined();
  });
  it("says the idea was edited while it was scored, and to score it again", async () => {
    tables({ ideas: table({ data: idea }) });
    mocks.runAction.mockResolvedValue({ ok: true, result: { output: card, flags: [] } });
    mocks.rpc.mockResolvedValue({ data: "changed", error: null });
    const r = await rescoreIdea("i1");
    expect(r).toMatchObject({ ok: false, code: "IDEA_CHANGED" });
    expect((r as { message: string }).message).toMatch(/edited this idea while it was being scored.*Score it again/);
  });
  it("an edit of scored text reports that the score was cleared", async () => {
    const ideas = table({ data: { score: { ...card, field_sources: {} }, updated_at: "t", throughline: "old", id: "i1" } }, { data: { id: "i1" } });
    tables({ ideas });
    expect(await updateIdeaField("i1", "throughline", "new words")).toEqual({ ok: true, data: { unscored: true } });
  });
});

// ---------------------------------------------------------------------------------------------------
describe("A2-L1 numbers are compared whole", () => {
  it("5 is not 50, 1,000 is 1000, 3.50 is 3.5, 40% is 40 percent", () => {
    expect(numbersCovered(["5"], ["It rose by 50 points"]).missing).toEqual(["5"]);
    expect(numbersCovered(["5"], ["There were 5 of them"]).covered).toEqual(["5"]);
    expect(numbersCovered(["1,000"], ["about 1000 people"]).covered).toEqual(["1,000"]);
    expect(numbersCovered(["3.50"], ["costs 3.5 dollars"]).covered).toEqual(["3.50"]);
    expect(numbersCovered(["40%"], ["40 percent of them"]).covered).toEqual(["40%"]);
    expect(numbersCovered(["40%"], ["40 people"]).missing).toEqual(["40%"]);
    expect(numbersCovered(["3", "10"], ["3 of 10 surgeries"]).missing).toEqual([]);
  });
  it("lists each distinct number once, whole", () => {
    expect(numbersIn("In 3 of 10 surgeries, 1,000 times, 3 more; 25% and 25 percent.")).toEqual(["3", "10", "1,000", "25%"]);
  });
});

// ---------------------------------------------------------------------------------------------------
describe("A2-M9 story limits are shared and overlong text is refused, never cut", () => {
  it("the validator and the limits module use the same numbers", () => {
    expect(STORY_LIMITS.title.max).toBe(300);
    const ok = validateStoryBank({ placement: "hook", title: "t".repeat(300), moment: "m".repeat(STORY_LIMITS.moment.max) })!;
    expect(ok.title).toHaveLength(300);
    expect(ok.moment).toHaveLength(STORY_LIMITS.moment.max);
  });
  it("names the field and the limit", () => {
    expect(overlongMessage("story_save", { title: "t".repeat(301) })).toBe("Title is too long. The limit is 300 characters. Shorten it and save again. Nothing was saved.");
    expect(overlongMessage("story_save", { moment: "m".repeat(12001) })).toContain("The moment is too long. The limit is 12,000 characters");
    expect(overlongMessage("story_save", { title: "fine" })).toBeNull();
    expect(overlongMessage("research_save", { theme: "x".repeat(1001) })).toContain("Theme is too long. The limit is 1,000 characters");
    expect(overlongMessage("title_save", { candidates: [{ title: "ok" }, { catchphrase: "c".repeat(501) }] })).toContain("Catchphrase (idea 2) is too long");
    expect(overlongMessage("one_sheet_save", { content: { bio: "b".repeat(12001) } })).toContain("Bio is too long");
    expect(overlongMessage("stage_ladder_save", { steps: [{ title: "s".repeat(301) }] })).toContain("Step title (step 1) is too long");
  });
  it("the route refuses it with that message and writes nothing", async () => {
    const stories = table({ data: null });
    tables({ talks: table({ data: { id: "talk" } }), feature_flags: table({ data: { enabled: true } }), story_bank: stories });
    const res = await phase2bPost(new Request("http://x/api/phase2b", { method: "POST", body: JSON.stringify({ kind: "story_save", talkId: "talk", title: "t".repeat(301), placement: "hook" }) }));
    expect(res.status).toBe(400);
    expect(await res.json()).toMatchObject({ error: "TOO_LONG", message: expect.stringContaining("Title is too long. The limit is 300 characters.") });
    expect(stories.insert).not.toHaveBeenCalled();
  });
});
