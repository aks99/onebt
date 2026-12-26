import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { PDFDocument } from "pdf-lib";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { generateOutline, restoreVersion, runFactcheck, runPass, saveScriptEdit, scoreScript, setStructure, startScript, writeNextSection } from "@/app/(app)/write/actions";
import { GET as exportScript } from "@/app/api/export/script/[file]/route";
import { GET as exportFactcheck } from "@/app/api/export/factcheck/[file]/route";
import { gateFor } from "@/components/Gate";
import { COMPLIANCE_NOTICE } from "@/lib/ai/server";
import { buildOneSheetPdf } from "@/lib/phase2b/validators";
import { factcheckBlocks, factcheckPdf, scriptPdfBlocks } from "@/lib/write/exporters";
import { effectiveWpm, factcheckText, lockCheck, rubricComplete, type ClaimRow, type OutlineDoc, type ScriptDoc, type ScriptRubric } from "@/lib/write/rules";

// Batch 4, stream 4A (Write): ASTRA-7, 11, 12, 22, 23, 24, 41, 42, and the One-Sheet page length left over from Batch 3.

const mocks = vi.hoisted(() => ({ from: vi.fn(), rpc: vi.fn(), runAction: vi.fn(), talk: vi.fn(), scriptPdf: vi.fn() }));
vi.mock("next/cache", () => ({ revalidatePath: vi.fn() }));
vi.mock("@/lib/analytics/server", () => ({ trackLater: vi.fn() }));
vi.mock("@/lib/supabase/server", () => ({
  currentUser: async () => ({ id: "member", email: "member@example.com" }),
  supabaseServer: async () => ({ from: mocks.from, rpc: mocks.rpc }),
}));
vi.mock("@/lib/talks", () => ({ currentTalk: mocks.talk }));
// The real attempt and notice helpers; only the model call is replaced.
vi.mock("@/lib/ai/server", async (load) => ({ ...await load<typeof import("@/lib/ai/server")>(), runActionForUser: mocks.runAction }));
vi.mock("@/lib/write/exporters", async (load) => {
  const real = await load<typeof import("@/lib/write/exporters")>();
  return { ...real, scriptPdf: (...args: Parameters<typeof real.scriptPdf>) => { mocks.scriptPdf(...args); return real.scriptPdf(...args); } };
});

type Result = { data: unknown; error: { message: string; code?: string } | null };
// One table: every builder call returns the table, and each awaited read takes the next queued result (the last one repeats).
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
function tables(map: Record<string, ReturnType<typeof table>>) {
  mocks.from.mockImplementation((name: string) => map[name] ?? (map[name] = table({ data: null })));
  return map;
}
const read = (file: string) => readFileSync(resolve(process.cwd(), file), "utf8");
const section = (id: string, text: string, extra: Partial<ScriptDoc["sections"][number]> = {}) => ({ id, kind: "hook" as const, title: id, text, target_seconds: 60, ending_point: false, covered_point_ids: [], uncovered: [], ...extra });
const v1: ScriptDoc = { sections: [section("hook", "Version one opening."), section("close", "Version one close.")] };
const v2: ScriptDoc = { sections: [section("hook", "Version two opening."), section("close", "Version two close.")] };
const script = { id: "script", talk_id: "talk", user_id: "member", slot_minutes: 10, target_wpm: 150, talks: { measured_wpm: null }, outline_versions: { doc: { sections: [] }, status: "final" } };

beforeEach(() => {
  vi.resetAllMocks();
  mocks.rpc.mockImplementation(async (name: string) => ({ data: name === "next_script_version" || name === "next_outline_version" ? 3 : null, error: null }));
});

describe("ASTRA-7 an edit, a pass and a restore act on the version on screen", () => {
  it("an edit made on version 1 while version 2 is the latest is saved from version 1, with version 1 as its parent", async () => {
    const versions = table({ data: { id: "v1", doc: v1, word_count: 6 } }, { data: { id: "v3", version: 3 } });
    tables({ scripts: table({ data: script }), script_versions: versions });
    const edited: ScriptDoc = { sections: [section("hook", "Version one opening, edited."), v1.sections[1]] };
    expect(await saveScriptEdit("script", edited, "v1")).toEqual({ ok: true, data: { versionId: "v3", version: 3 } });
    // The base is looked up by its own id, inside this script and for this member. "Latest" is never asked for.
    expect(versions.eq).toHaveBeenCalledWith("id", "v1");
    expect(versions.eq).toHaveBeenCalledWith("script_id", "script");
    expect(versions.eq).toHaveBeenCalledWith("user_id", "member");
    expect(versions.order).not.toHaveBeenCalled();
    expect(versions.insert).toHaveBeenCalledWith(expect.objectContaining({ parent_version_id: "v1", doc: { sections: [{ ...edited.sections[0], coverage_checked: false }, v1.sections[1]] }, source: "user", script_id: "script", user_id: "member" }));
  });

  it("saving the text exactly as the base version has it makes no new version", async () => {
    const versions = table({ data: { id: "v1", doc: v1, word_count: 6 } });
    tables({ scripts: table({ data: script }), script_versions: versions });
    expect(await saveScriptEdit("script", v1, "v1")).toEqual({ ok: true, data: { versionId: "v1", version: 0 } });
    expect(versions.insert).not.toHaveBeenCalled();
  });

  it("a base version from another script, or another member, is not found and nothing is written", async () => {
    const versions = table({ data: null });
    tables({ scripts: table({ data: script }), script_versions: versions });
    expect(await saveScriptEdit("script", v2, "other-script-version")).toMatchObject({ ok: false, code: "NOT_FOUND" });
    expect(await runPass("script", "simplify", "other-script-version")).toMatchObject({ ok: false, code: "NOT_FOUND" });
    expect(await restoreVersion("script", "other-script-version")).toMatchObject({ ok: false, code: "NOT_FOUND" });
    expect(versions.insert).not.toHaveBeenCalled();
    expect(mocks.runAction).not.toHaveBeenCalled();
  });

  it("a pass sends the sections of the version on screen to the model, keys the retry to it and makes it the parent", async () => {
    const versions = table({ data: { id: "v1", doc: v1, word_count: 6 } }, { data: { id: "v3", version: 3 } });
    tables({ scripts: table({ data: script }), script_versions: versions, idea_briefs: table({ data: null }), writing_samples: table({ data: null }) });
    mocks.runAction.mockResolvedValue({ ok: true, result: { output: { sections: [{ id: "hook", text: "Tighter opening." }], notes: ["Cut the warm-up."], removed: [] }, linterRan: true } });
    const r = await runPass("script", "simplify", "v1");
    expect(r).toMatchObject({ ok: true, data: { versionId: "v3", changed: ["hook"], notes: ["Cut the warm-up."], notice: null } });
    const [, request] = mocks.runAction.mock.calls[0];
    expect(request.vars.sections_json).toContain("Version one opening.");
    expect(request.vars.sections_json).not.toContain("Version two");
    expect(request.idempotencyKey).toBe("editing:script:simplify:v1:10:150:0");
    expect(versions.insert).toHaveBeenCalledWith(expect.objectContaining({ parent_version_id: "v1", pass_key: "simplify", source: "llm",
      doc: { sections: [{ ...v1.sections[0], text: "Tighter opening.", coverage_checked: false }, v1.sections[1]] } }));
  });

  it("a restore returns the version it made, so the page can show that one", async () => {
    const versions = table({ data: { id: "v1", doc: v1, word_count: 6 } }, { data: { id: "v4", version: 4 } });
    tables({ scripts: table({ data: script }), script_versions: versions });
    expect(await restoreVersion("script", "v1")).toEqual({ ok: true, data: { versionId: "v4", version: 4 } });
    expect(versions.insert).toHaveBeenCalledWith(expect.objectContaining({ parent_version_id: "v1", pass_key: "restore", doc: v1 }));
  });

  it("the editors bind their text to the version shown and move to the version an action made", () => {
    const outline = read("components/write/OutlineEditor.tsx");
    const studio = read("components/write/ScriptStudio.tsx");
    expect(outline).toContain("useServerState<OutlineDoc | null>(initial, versionId, { dirty })");
    expect(studio).toContain("useServerState<ScriptDoc | null>(p.doc ?? p.draft, p.versionId, { dirty })");
    expect(outline).toContain("router.replace(`/write/outline?v=${made}`)");
    expect(studio).toContain("router.replace(`/write/script?v=${made}`)");
    expect(studio).toContain("router.replace(`/write/script?v=${r.data!.versionId}`)");
    // Every version-making call names the version on screen.
    expect(studio).toContain("saveScriptEdit(p.scriptId!, doc, p.versionId!, settledIds)");
    expect(studio.match(/runPass\(p\.scriptId!, [^)]*\)/g)).toEqual(['runPass(p.scriptId!, "cut_to_time", p.versionId!)', "runPass(p.scriptId!, ps.key, p.versionId!)"]);
    // The pages read only this member's outline and script.
    expect(read("app/(app)/write/outline/page.tsx")).toContain('sb.from("outlines").select("id").eq("talk_id", talk.id).eq("user_id", user.id)');
    expect(read("app/(app)/write/script/page.tsx")).toContain('sb.from("scripts").select("*").eq("talk_id", talk.id).eq("user_id", user.id)');
  });
});

describe("ASTRA-11 a retry after a failed save is the same generation", () => {
  const talk = { id: "talk", user_id: "member", slot_minutes: 10, target_wpm: 150 };
  const outlineDoc: OutlineDoc = { sections: [{ id: "s1", kind: "hook", purpose: "Open", talking_points: [], story_slot: false, target_seconds: 60, target_words: 150, ending_point: false }] };
  function outlineTables(latestVersion: { id: string } | null, insert: Partial<Result>) {
    mocks.talk.mockResolvedValue(talk);
    return tables({
      idea_briefs: table({ data: { id: "brief", answers: { idea: "x".repeat(600) } } }), ideas: table({ data: { id: "idea", title_working: "T" } }),
      profiles: table({ data: null }), idea_expansions: table({ data: null }), outlines: table({ data: { id: "outline", structure_template: "ted_four_beat" } }),
      outline_versions: table({ data: latestVersion }, insert),
    });
  }
  const generated = { ok: true, result: { output: outlineDoc, linterRan: true } };

  it("the outline action takes nothing from the browser and derives the attempt from the latest version", async () => {
    expect(generateOutline.length).toBe(1);
    expect(read("components/write/OutlineEditor.tsx")).not.toContain("randomUUID");
    expect(read("components/write/ScriptStudio.tsx")).not.toContain("randomUUID");

    mocks.runAction.mockResolvedValue(generated);
    outlineTables({ id: "ov1" }, { error: { message: "insert failed" } });
    expect(await generateOutline("talk")).toMatchObject({ ok: false, code: "SAVE_FAILED", message: expect.stringContaining("charged once") });
    // Nothing was saved, so the latest version is still ov1: the retry carries the same attempt and gets the saved result.
    outlineTables({ id: "ov1" }, { data: { id: "ov2", version: 2 } });
    expect(await generateOutline("talk")).toMatchObject({ ok: true, data: { versionId: "ov2" } });
    const [first, retry] = mocks.runAction.mock.calls.map(([, request]) => request.attempt);
    expect(first).toMatch(/^[0-9a-f]{32}$/);
    expect(retry).toBe(first);
    // Once ov2 exists, "Regenerate" is a new generation.
    outlineTables({ id: "ov2" }, { data: { id: "ov3", version: 3 } });
    await generateOutline("talk");
    expect(mocks.runAction.mock.calls[2][1].attempt).not.toBe(first);
  });

  it("when the earlier outline cannot be read, nothing is sent to the model", async () => {
    outlineTables(null, {});
    mocks.from.mockImplementation((name: string) => name === "outline_versions" ? table({ error: { message: "down" } })
      : name === "idea_briefs" ? table({ data: { id: "brief", answers: {} } }) : name === "ideas" ? table({ data: { id: "idea" } })
      : name === "outlines" ? table({ data: { id: "outline", structure_template: "ted_four_beat" } }) : table({ data: null }));
    expect(await generateOutline("talk")).toMatchObject({ ok: false, code: "TRY_AGAIN" });
    expect(mocks.runAction).not.toHaveBeenCalled();
  });
});

describe("ASTRA-12 blocked drafts are not saved, and unchecked drafts say so", () => {
  it("a draft the content check refused is reported and never written", async () => {
    const versions = table({ data: { id: "v1", doc: v1, word_count: 6 } });
    tables({ scripts: table({ data: script }), script_versions: versions, idea_briefs: table({ data: null }), writing_samples: table({ data: null }) });
    const blocked = { ok: false, code: "COMPLIANCE_BLOCKED", message: "This draft did not pass the content guidelines check. It was not saved and you were not charged. Try again.", detail: { flags: [] } };
    mocks.runAction.mockResolvedValue(blocked);
    expect(await runPass("script", "simplify", "v1")).toEqual(blocked);
    expect(versions.insert).not.toHaveBeenCalled();
  });

  it("a pass, a section and a fact-check whose check could not run carry the notice", async () => {
    const versions = table({ data: { id: "v1", doc: v1, word_count: 6 } }, { data: { id: "v3", version: 3 } });
    tables({ scripts: table({ data: script }), script_versions: versions, idea_briefs: table({ data: null }), writing_samples: table({ data: null }) });
    mocks.runAction.mockResolvedValue({ ok: true, result: { output: { sections: [], notes: [], removed: [] }, linterRan: false } });
    expect(await runPass("script", "simplify", "v1")).toMatchObject({ ok: true, data: { notice: COMPLIANCE_NOTICE } });

    const outline: OutlineDoc = { sections: [{ id: "hook", kind: "hook", purpose: "Open", talking_points: [], story_slot: false, target_seconds: 60, target_words: 150, ending_point: false }, { id: "close", kind: "close", purpose: "Close", talking_points: [], story_slot: false, target_seconds: 60, target_words: 150, ending_point: false }] };
    const draft: ScriptDoc = { sections: [section("hook", ""), section("close", "")] };
    tables({ scripts: table({ data: { ...script, outline_version_id: "final", draft_doc: draft, draft_id: "draft-1", draft_outline_version_id: "final", draft_revision: 1, outline_versions: { doc: outline, status: "final" } } }), profiles: table({ data: null }), writing_samples: table({ data: null }), idea_briefs: table({ data: null }) });
    mocks.runAction.mockResolvedValue({ ok: true, result: { output: { text: "Opening.", word_count: 1, covered_point_ids: [], uncovered: [], claims: [] }, linterRan: false } });
    mocks.rpc.mockImplementation(async (name: string) => ({ data: name === "save_script_section" ? { doc: { sections: [section("hook", "Opening."), section("close", "")] }, revision: 2 } : null, error: null }));
    expect(await writeNextSection("script")).toMatchObject({ ok: true, data: { done: false, sectionId: "hook", notice: COMPLIANCE_NOTICE } });
  });

  it("the gate treats a refused draft and a failed read as messages, and an ended plan as the upgrade notice", () => {
    expect(gateFor("COMPLIANCE_BLOCKED", "This draft did not pass.", "Outlines")).toBeNull();
    expect(gateFor("TRY_AGAIN", "We could not load your settings.", "Outlines")).toBeNull();
    expect(gateFor("MEMBERSHIP_REQUIRED", "Saving runs is part of membership.", "Saved runs")).toEqual({ what: "Saved runs", reason: "Saving runs is part of membership." });
    expect(gateFor("SPARK_PACK_LIMIT", "The free plan includes one Pitch Pack.", "Pitch Pack")).toMatchObject({ what: "Pitch Pack" });
    // The editors show the notice the actions return.
    for (const file of ["components/write/OutlineEditor.tsx", "components/write/ScriptStudio.tsx", "components/write/FactcheckPanel.tsx"]) expect(read(file)).toContain("{notice && <p role=\"status\"");
  });
});

describe("ASTRA-22 one outline and one script per talk", () => {
  it("the structure is saved with one upsert on the talk", async () => {
    const outlines = table({ data: { id: "outline" } });
    tables({ idea_briefs: table({ data: { id: "brief" } }), outlines });
    expect(await setStructure("talk", "story_spine")).toEqual({ ok: true, data: { outlineId: "outline" } });
    expect(outlines.upsert).toHaveBeenCalledWith({ user_id: "member", talk_id: "talk", structure_template: "story_spine", brief_id: "brief" }, { onConflict: "talk_id" });
    expect(outlines.insert).not.toHaveBeenCalled();
  });

  it("a second first request that loses the race continues with the script the first one made", async () => {
    // No script on the first read; the insert hits the unique index; the second read finds the winner's script.
    const scripts = table({ data: null }, { error: { message: "duplicate key value violates unique constraint \"scripts_one_per_talk\"", code: "23505" } }, { data: { id: "existing", outline_version_id: "final" } });
    tables({ outline_versions: table({ data: { id: "final", doc: { sections: [{ id: "hook", purpose: "Open", talking_points: [] }] } } }), scripts });
    expect(await startScript("talk")).toEqual({ ok: true, data: { scriptId: "existing" } });
    expect(scripts.insert).toHaveBeenCalledTimes(1);
    expect(scripts.update).not.toHaveBeenCalled();
  });

  it("any other insert failure is still a failure", async () => {
    tables({ outline_versions: table({ data: { id: "final", doc: { sections: [{ id: "hook", purpose: "Open", talking_points: [] }] } } }), scripts: table({ data: null }, { error: { message: "permission denied", code: "42501" } }) });
    expect(await startScript("talk")).toMatchObject({ ok: false, code: "SAVE_FAILED" });
  });
});

describe("ASTRA-23 the lock gate reads a rubric the same way as the database", () => {
  const score = (criterion: number, level: 1 | 2 | 3 | 4) => ({ criterion, level, reason: "" });
  const rubric = (scores: ScriptRubric["scores"]) => ({ scores, lock_gate_passed: false, quirks: [], strongest_line: "", weakest_line: "", next_step: "" });
  const full = (levels: Partial<Record<number, 1 | 2 | 3 | 4>> = {}) => rubric(Array.from({ length: 11 }, (_, i) => score(i + 1, levels[i + 1] ?? 3)));
  const override = "The organizer asked for this exact wording.";

  // The same cases as packages/db/tests/astra_audit_checks.sql (script_lock_check).
  it.each([
    ["no rubric", null, { ok: false, failing: [1, 3, 9, 11], overridable: false }],
    ["empty scores", rubric([]), { ok: false, failing: [1, 3, 9, 11], overridable: false }],
    ["all eleven at Level 3", full(), { ok: true, failing: [] }],
    ["criterion 11 missing", rubric([score(1, 3), score(3, 4), score(9, 3)]), { ok: false, failing: [11], overridable: true }],
    ["a locking criterion scored twice, once low", rubric([...full().scores, score(9, 2)]), { ok: false, failing: [9], overridable: true }],
    ["a low score on a criterion that does not gate the lock", full({ 5: 1 }), { ok: true, failing: [] }],
  ] as const)("%s", (_name, r, expected) => {
    expect(lockCheck(r as ScriptRubric | null)).toMatchObject(expected);
  });

  it("a missing criterion can be locked over with a written reason, and a stale score cannot", () => {
    const missing = rubric([score(1, 3), score(3, 4), score(9, 3)]);
    expect(lockCheck(missing, "too short")).toMatchObject({ ok: false, failing: [11] });
    expect(lockCheck(missing, override)).toMatchObject({ ok: true, failing: [11], overridable: true });
    expect(lockCheck(full(), override, true)).toMatchObject({ ok: false, overridable: false });
  });

  it("a rubric is complete only with criteria 1 to 11, each scored once from 1 to 4", () => {
    expect(rubricComplete(full())).toBe(true);
    expect(rubricComplete(rubric(full().scores.slice(0, 10)))).toBe(false);
    expect(rubricComplete(rubric([...full().scores.slice(0, 10), score(10, 3)]))).toBe(false);
    expect(rubricComplete(rubric([...full().scores.slice(0, 10), { criterion: 11, level: 5 as 4, reason: "" }]))).toBe(false);
    expect(rubricComplete(rubric([...full().scores.slice(0, 10), score(12, 3)]))).toBe(false);
    expect(rubricComplete(null)).toBe(false);
  });

  it("a rubric the database refuses as incomplete is reported, not shown as saved", async () => {
    tables({ script_versions: table({ data: { id: "v1", doc: v1, word_count: 6, scripts: { talk_id: "talk", slot_minutes: 10, target_wpm: 150, talks: { measured_wpm: null } } } }) });
    mocks.runAction.mockResolvedValue({ ok: true, result: { output: full(), linterRan: true } });
    mocks.rpc.mockResolvedValue({ data: "invalid_rubric", error: null });
    expect(await scoreScript("v1")).toEqual({ ok: false, code: "INVALID_RUBRIC", message: "The score came back incomplete. Score it again." });
    mocks.rpc.mockResolvedValue({ data: "saved", error: null });
    expect(await scoreScript("v1")).toMatchObject({ ok: true });
  });
});

describe("ASTRA-24 a new fact-check replaces the old one in one database step", () => {
  const claims = [{ text: "Checklists cut deaths by 47%.", section_id: "hook", type: "number", risk: "high", fact_checker_asks: "Which study?", r5_flag: false, overclaim_flag: true },
    { text: "I ran the ward for nine years.", section_id: "gone", type: "firsthand", risk: "low", fact_checker_asks: "", r5_flag: false, overclaim_flag: false }];
  beforeEach(() => {
    tables({ script_versions: table({ data: { doc: v1, scripts: { talk_id: "talk" } } }) });
    mocks.runAction.mockResolvedValue({ ok: true, result: { output: { claims, note: "" }, linterRan: true } });
  });

  it("sends the whole list to replace_factcheck_claims and never touches the claims table itself", async () => {
    mocks.rpc.mockResolvedValue({ data: 2, error: null });
    expect(await runFactcheck("v1")).toEqual({ ok: true, data: { count: 2, notice: null } });
    expect(mocks.rpc).toHaveBeenCalledWith("replace_factcheck_claims", { p_version: "v1", p_claims: [
      { text: claims[0].text, section_id: "hook", type: "number", risk: "high", note: "Which study?", r5_flag: false, overclaim_flag: true },
      { text: claims[1].text, section_id: "gone", type: "firsthand", risk: "low", note: "", r5_flag: false, overclaim_flag: false },
    ] });
    expect(mocks.from).not.toHaveBeenCalledWith("claims");
  });

  it("a failed replacement is an error and leaves every claim and decision as it was", async () => {
    mocks.rpc.mockResolvedValue({ data: null, error: { message: "deadlock detected" } });
    expect(await runFactcheck("v1")).toMatchObject({ ok: false, code: "SAVE_FAILED", message: expect.stringContaining("review decisions are unchanged") });
    expect(mocks.from).not.toHaveBeenCalledWith("claims");
  });

  it("the action no longer reads, inserts or deletes claims", () => {
    const source = read("app/(app)/write/actions.ts");
    expect(source).not.toContain('.from("claims").insert');
    expect(source).not.toContain('from("claims").delete');
  });
});

describe("ASTRA-41 the script PDF uses the pace Script Studio shows", () => {
  const words = (n: number) => Array.from({ length: n }, () => "word").join(" ");
  const long: ScriptDoc = { sections: [section("Body", words(1500)), section("Close", "Thank you.")] };

  it("prefers the measured pace, then the target, then 150", () => {
    expect(effectiveWpm(120, 150)).toBe(120);
    expect(effectiveWpm(null, 140)).toBe(140);
    expect(effectiveWpm(undefined, undefined)).toBe(150);
    expect(effectiveWpm(0, 0)).toBe(150);
  });

  it("1,500 words at a measured 120 reads 120 wpm and puts the last cue at 12:30, not 10:00", () => {
    const blocks = scriptPdfBlocks("Talk", long, { slotMinutes: 12, wpm: effectiveWpm(120, 150), version: 2, locked: false });
    expect(blocks[1].text).toContain("1502 words at 120 wpm");
    const cues = blocks.filter((b) => b.kind === "cue").map((b) => b.text);
    expect(cues[0]).toBe("cue 0:00 · 1500 words · about 12:30");
    expect(cues[1]).toMatch(/^cue 12:30 · /);
    expect(scriptPdfBlocks("Talk", long, { slotMinutes: 12, wpm: 150, version: 2, locked: false }).filter((b) => b.kind === "cue")[1].text).toMatch(/^cue 10:00 · /);
  });

  it("the export route reads the measured pace with the version and passes it on", async () => {
    const id = "11111111-1111-4111-8111-111111111111";
    const versions = table({ data: { version: 2, doc: long, scripts: { slot_minutes: 12, target_wpm: 150, locked_version_id: id, talks: { title: "Talk", measured_wpm: 120 } } } });
    tables({ script_versions: versions });
    const response = await exportScript(new Request("https://example.com"), { params: Promise.resolve({ file: `${id}.pdf` }) });
    expect(response.status).toBe(200);
    expect(versions.select).toHaveBeenCalledWith(expect.stringContaining("talks(title, measured_wpm)"));
    expect(mocks.scriptPdf).toHaveBeenCalledWith("Talk", long, { slotMinutes: 12, wpm: 120, version: 2, locked: true }, expect.any(String));
    expect(read("components/write/ScriptStudio.tsx")).toContain("const wpm = effectiveWpm(p.measuredWpm, p.targetWpm);");
  });
});

describe("ASTRA-42 the fact-check PDF lists every claim it counts", () => {
  const claim = (text: string, section_id: string | null): ClaimRow => ({ text, section_id, claim_type: "number", risk: "low", status: "needs_source", source_url: null, note: null, r5_flag: false, overclaim_flag: false });
  const claims = [claim("In the opening.", "hook"), claim("In a section this version does not have.", "s9"), claim("With no section at all.", null)];

  it("claims without a section in this version go under Other, as in the text export", () => {
    const blocks = factcheckBlocks("Talk", v1, claims);
    expect(blocks[1].text).toMatch(/^3 checkable claims\./);
    expect(blocks.filter((b) => b.kind === "p").map((b) => b.text)).toEqual(claims.map((c) => c.text));
    expect(blocks.filter((b) => b.kind === "h").map((b) => b.text)).toEqual(["hook", "Other"]);
    const text = factcheckText(v1, claims, "Talk");
    expect(text).toContain("OTHER");
    for (const c of claims) expect(text).toContain(c.text);
  });

  it("no Other heading when every claim has its section, and the PDF renders", async () => {
    expect(factcheckBlocks("Talk", v1, [claims[0]]).filter((b) => b.kind === "h").map((b) => b.text)).toEqual(["hook"]);
    expect((await PDFDocument.load(await factcheckPdf("Talk", v1, claims, "footer"))).getPageCount()).toBe(1);
  });
});

describe("ASTRA-36 Write exports answer 503 when the data cannot be read", () => {
  const id = "22222222-2222-4222-8222-222222222222";
  it("a fact-check sheet is not sent with zero claims because the claims could not be read", async () => {
    tables({ script_versions: table({ data: { version: 1, doc: v1, scripts: { talks: { title: "Talk" } } } }), claims: table({ error: { message: "timeout" } }) });
    const response = await exportFactcheck(new Request("https://example.com"), { params: Promise.resolve({ file: `${id}.pdf` }) });
    expect(response.status).toBe(503);
    expect(response.headers.get("cache-control")).toBe("no-store");
    expect(response.headers.get("retry-after")).toBe("300");
    expect(response.headers.get("content-type")).toContain("text/plain");
  });
  it("a script that could not be read is not reported as missing", async () => {
    tables({ script_versions: table({ error: { message: "timeout" } }) });
    expect((await exportScript(new Request("https://example.com"), { params: Promise.resolve({ file: `${id}.txt` }) })).status).toBe(503);
    tables({ script_versions: table({ data: null }) });
    expect((await exportScript(new Request("https://example.com"), { params: Promise.resolve({ file: `${id}.txt` }) })).status).toBe(404);
  });
});

describe("Speaker One-Sheet PDF (left over from Batch 3)", () => {
  it("a full sheet fits on one page", async () => {
    const sheet = {
      speaker_name: "Dr. Amara Okafor", headline: "Why checklists fail without a stop rule",
      locked_idea: "Hospital checklists fail when the most junior person in the room cannot stop the procedure. ".repeat(3).trim(),
      bio: "Amara Okafor has led surgical teams for nineteen years across three countries and trains ward leaders in safety culture. ".repeat(6).trim(),
      talk_takeaways: ["A checklist is a conversation, not a form.", "Give the most junior person the stop word.", "Measure near misses, not only harm.", "Practice the stop in a drill before you need it.", "Leaders speak last."],
      prior_stages: ["Hospital leadership summit, Mumbai, 400 people", "Nurses' association, Pune, 60 people", "Regional safety forum, Lagos, 250 people"],
      contact_email: "amara@example.org", contact_website: "https://example.org/amara", location: "Lagos, Nigeria",
    };
    expect((await PDFDocument.load(await buildOneSheetPdf(sheet))).getPageCount()).toBe(1);
    // A short sheet is one page as well, and a sheet far too long for one page still exports, on several.
    expect((await PDFDocument.load(await buildOneSheetPdf({ speaker_name: "Amara Okafor", bio: "Short bio." }))).getPageCount()).toBe(1);
    expect((await PDFDocument.load(await buildOneSheetPdf({ ...sheet, bio: sheet.bio.repeat(12) }))).getPageCount()).toBeGreaterThan(1);
  });
});
