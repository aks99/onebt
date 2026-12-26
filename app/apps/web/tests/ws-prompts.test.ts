import { validOutput } from "./recs-b-support";
import { describe, expect, it } from "vitest";
import { actionSpec, outputSchema, promptBody, registry } from "@onebigtalk/prompts";
import { checkOutput, USABLE } from "@/lib/ai/outputChecks";
import { runAiAction, validate, type Member } from "@/lib/ai/runAiAction";
import { DIMENSIONS } from "@/lib/workspace/types";
import { asAll, world } from "./recs-b-support";
// @ts-expect-error a plain script with no types, shared with the copy lint
import { aiProblem } from "../../../tools/copy-lint/ai-rule.mjs";

// The eight workspace actions: registry rows, prompt inputs, closed schemas and the output checks that the schemas cannot express.

const NEW = ["sentence_suggest", "polish_grammar", "polish_stronger", "audience_avatar", "story_card", "readiness_scorecard", "visibility_review", "stage_plan"] as const;
const TABLE: Record<string, { model: string; credits: number; lint: boolean; maxTokens: number; maxInputChars: number; gates: string[]; lintContext: string | null; vars: string[] }> = {
  sentence_suggest: { model: "sonnet", credits: 3, lint: true, maxTokens: 800, maxInputChars: 12000, gates: ["idea_locked"], lintContext: "application", vars: ["sentence_key", "blanks_json", "parts_json", "idea_json", "dossier", "profile"] },
  polish_grammar: { model: "haiku", credits: 1, lint: false, maxTokens: 1200, maxInputChars: 6000, gates: [], lintContext: null, vars: ["field_label", "text"] },
  polish_stronger: { model: "sonnet", credits: 2, lint: true, maxTokens: 1200, maxInputChars: 6000, gates: [], lintContext: "application", vars: ["max_words", "field_label", "idea_sentence", "text"] },
  audience_avatar: { model: "sonnet", credits: 10, lint: true, maxTokens: 3000, maxInputChars: 20000, gates: ["idea_locked"], lintContext: "application", vars: ["idea_json", "positioning", "dossier", "events", "research_notes"] },
  story_card: { model: "sonnet", credits: 5, lint: true, maxTokens: 1500, maxInputChars: 16000, gates: [], lintContext: "idea", vars: ["type_instruction", "themes", "locked_idea", "note_kind", "note"] },
  readiness_scorecard: { model: "haiku", credits: 5, lint: false, maxTokens: 3000, maxInputChars: 30000, gates: [], lintContext: null, vars: ["evidence_json"] },
  visibility_review: { model: "haiku", credits: 3, lint: false, maxTokens: 1500, maxInputChars: 12000, gates: [], lintContext: null, vars: ["name", "idea_sentence", "promise", "findings_json"] },
  stage_plan: { model: "sonnet", credits: 5, lint: true, maxTokens: 2500, maxInputChars: 20000, gates: [], lintContext: "application", vars: ["anchor_label", "template_json", "scorecard_json", "evidence_json"] },
};
const W = "Plain words that say something real.";
const bad = (key: string, out: unknown) => () => checkOutput(key, out);
// Schema first, then the checks, as runAiAction does.
const accepts = (key: string, out: unknown) => { validate(out, outputSchema(key)); checkOutput(key, out); };
const dim = (key: string, level: unknown = 3) => ({ key, level, reason: W, fix: W });
const goodCard = () => ({ dimensions: DIMENSIONS.map((k) => dim(k)), summary: W });
const week = (n: number, actions: unknown[] = [{ id: `w${n}a`, text: W }]) => ({ week: n, focus: W, actions });
const goodPlan = () => ({ where_start: W, weeks: [1, 2, 3, 4].map((n) => week(n)) });
const pillar = (key: string) => ({ key, finding: W });
const goodReview = () => ({ headline: W, pillars: ["search", "positioning", "proof", "footprint"].map(pillar), fixes: [{ pillar: "search", text: W }] });

describe("registry rows and prompt files", () => {
  it.each(NEW)("%s matches the plan table", (key) => {
    const a = actionSpec(key), t = TABLE[key];
    expect({ model: a.model, credits: a.credits, lint: a.lint, maxTokens: a.maxTokens, maxInputChars: a.maxInputChars, gates: a.gates }).toEqual({ model: t.model, credits: t.credits, lint: t.lint, maxTokens: t.maxTokens, maxInputChars: t.maxInputChars, gates: t.gates });
    expect(a.plan).toBe("member");
    expect(a.version).toBe("v1");
    expect(a).not.toHaveProperty("allowance");
    expect(a).not.toHaveProperty("fairUse");
    expect(a).not.toHaveProperty("allowanceOncePer");
    expect(Object.keys(registry.models)).toContain(a.model);
  });
  it.each(NEW)("%s reads exactly the variables the plan lists", (key) => {
    const found = [...new Set(Array.from(promptBody(key).matchAll(/\{\{(\w+)\}\}/g), (m) => m[1]))];
    expect(found.sort()).toEqual([...TABLE[key].vars].sort());
  });
  it.each(NEW)("%s has a closed schema and a usable-result row", (key) => {
    const walk = (s: any) => {
      if (s.type === "object") { expect(s.additionalProperties).toBe(false); expect([...s.required].sort()).toEqual(Object.keys(s.properties).sort()); Object.values(s.properties).forEach(walk); }
      if (s.type === "array") walk(s.items);
    };
    walk(outputSchema(key));
    expect(USABLE).toHaveProperty(key);
  });
  it.each(NEW)("%s prompt body has no media wording, em dash or exclamation mark", (key) => {
    const body = promptBody(key);
    expect(body).not.toMatch(/\u2014|--|[A-Za-z]!(\s|$)/);
    expect(body).not.toMatch(/(transcribe|listen to|watch the video|analy[sz]e the (audio|video|recording)|\brecord (the|your|a|yourself))/i);
    expect(aiProblem(body)).toBeNull();   // the wording rule of the copy lint
  });
  it("every R-rule a new prompt cites is one whose meaning matches its use", () => {
    // R2 no selling, R3 not a fit framing, R7 honesty, R8 voice, R11 write only from the speaker's words.
    const cited = new Set(NEW.flatMap((k) => Array.from(promptBody(k).matchAll(/\bR(\d+)\b/g), (m) => m[1])));
    expect([...cited].sort()).toEqual(["11", "2", "3", "7", "8"]);
  });
});

describe("lint context", () => {
  const member: Member = { id: "u1", role: "member", plan: "founding", hasMemberAccess: true, aiEnabled: true };
  // The linter prompt carries "Context: <name>", so what the linter was asked is what the app chose.
  const contextOf = async (key: string) => {
    const w = world({ reply: () => ({}) });
    const output = key === "story_card" ? { title: W, moment: W, turning_point: W, takeaway: W, placement: "hook", story_type: "origin", themes: [], missing: [] }
      : key === "sentence_suggest" ? { parts: [{ blank: "a", text: W }], notes: [] }
      : key === "polish_stronger" ? { text: W, changed: true, notes: [] }
      : key === "audience_avatar" ? validOutput("audience_avatar")
      : goodPlan();
    const seen: string[] = [];
    const inner = w.deps.callModel;
    w.deps.callModel = async (m, sys, u, schema, n) => {
      if (JSON.stringify(schema).includes("self_promotion_score")) { seen.push(u); return inner(m, sys, u, schema, n); }
      return { text: JSON.stringify(output), inputTokens: 1, outputTokens: 1, cacheReadTokens: 0, latencyMs: 1 };
    };
    const vars = Object.fromEntries(TABLE[key].vars.map((v) => [v, "x"]));
    await runAiAction(key, vars, member, asAll, `k-${key}`, w.deps);
    return seen.join("\n").match(/Context: (\w+)/)?.[1] ?? null;
  };
  it.each(NEW.filter((k) => TABLE[k].lint))("%s asks the linter for the context the plan names", async (key) => {
    expect(await contextOf(key)).toBe(TABLE[key].lintContext);
  });
});

describe("output checks", () => {
  it("good outputs pass schema and checks", () => {
    accepts("sentence_suggest", { parts: [{ blank: "who", text: W }], notes: [] });
    accepts("polish_grammar", { text: W, changed: false, notes: [] });
    accepts("polish_stronger", { text: W, changed: true, notes: [W] });
    accepts("readiness_scorecard", goodCard());
    accepts("visibility_review", goodReview());
    accepts("stage_plan", goodPlan());
  });
  it.each(["polish_grammar", "polish_stronger"])("%s: blank or space-only text is refused", (key) => {
    expect(bad(key, { text: "", changed: false, notes: [W] })).toThrow(/nothing usable/);
    expect(bad(key, { text: "  \n", changed: true, notes: [] })).toThrow(/nothing usable/);
  });
  it("sentence_suggest: all blanks empty with a note is an answer; no blank and no note is not", () => {
    expect(bad("sentence_suggest", { parts: [{ blank: "who", text: "" }, { blank: "what", text: "" }], notes: ["The notes do not say who it is for."] })).not.toThrow();
    expect(bad("sentence_suggest", { parts: [{ blank: "who", text: "" }], notes: [] })).toThrow(/no blank filled/);
    expect(bad("sentence_suggest", { parts: [], notes: [" "] })).toThrow();
    expect(bad("sentence_suggest", { parts: [], notes: [] })).toThrow();
  });
  it("readiness_scorecard: eight keys once each, levels 1 to 4", () => {
    expect(bad("readiness_scorecard", { dimensions: goodCard().dimensions.slice(0, 7), summary: W })).toThrow(/missing/);
    const repeat = goodCard().dimensions; repeat[7] = dim("idea_originality");
    expect(bad("readiness_scorecard", { dimensions: repeat, summary: W })).toThrow(/twice/);
    const unknown = goodCard().dimensions; unknown[0] = dim("vibes");
    expect(bad("readiness_scorecard", { dimensions: unknown, summary: W })).toThrow(/unknown dimension/);
    expect(bad("readiness_scorecard", { dimensions: [], summary: W })).toThrow();
    for (const level of [0, 5, 2.5, "3", null]) {
      const d = goodCard().dimensions; d[3] = dim("bio_authority", level);
      expect(bad("readiness_scorecard", { dimensions: d, summary: W }), String(level)).toThrow(/level/);
    }
    expect(bad("readiness_scorecard", { dimensions: [...goodCard().dimensions, dim("hook_clarity")], summary: W })).toThrow(/twice/);
  });
  it("readiness_scorecard: the real schema refuses a level outside 1 to 4 and a key outside the eight", () => {
    const d = goodCard(); d.dimensions[0].level = 5;
    expect(() => validate(d, outputSchema("readiness_scorecard"))).toThrow();
    const k = goodCard() as any; k.dimensions[0].key = "vibes";
    expect(() => validate(k, outputSchema("readiness_scorecard"))).toThrow();
    expect(() => validate({ ...goodCard(), extra: 1 }, outputSchema("readiness_scorecard"))).toThrow(/unexpected/);
  });
  it("stage_plan: weeks 1 to 4 once each, each with an action that has an id and text", () => {
    expect(bad("stage_plan", { where_start: W, weeks: [1, 2, 3].map((n) => week(n)) })).toThrow(/missing/);
    expect(bad("stage_plan", { where_start: W, weeks: [1, 2, 3, 3].map((n) => week(n)) })).toThrow(/twice/);
    expect(bad("stage_plan", { where_start: W, weeks: [1, 2, 3, 5].map((n) => week(n)) })).toThrow(/unknown week/);
    expect(bad("stage_plan", { where_start: W, weeks: [] })).toThrow();
    for (const actions of [[], [{ id: "", text: W }], [{ id: "a", text: " " }]]) {
      const weeks = [week(1), week(2, actions), week(3), week(4)];
      expect(bad("stage_plan", { where_start: W, weeks }), JSON.stringify(actions)).toThrow(/week 2 has no action/);
    }
    expect(bad("stage_plan", { where_start: W, weeks: [week(1), week(2, [{ id: "", text: W }, { id: "b", text: W }]), week(3), week(4)] })).not.toThrow();
    expect(() => validate({ where_start: W, weeks: [{ ...week(1), week: 9 }] }, outputSchema("stage_plan"))).toThrow(/above maximum/);
  });
  it("visibility_review: the four pillar keys once each", () => {
    expect(bad("visibility_review", { ...goodReview(), pillars: ["search", "positioning", "proof"].map(pillar) })).toThrow(/missing/);
    expect(bad("visibility_review", { ...goodReview(), pillars: ["search", "search", "proof", "footprint"].map(pillar) })).toThrow(/twice/);
    expect(bad("visibility_review", { ...goodReview(), pillars: ["search", "positioning", "proof", "vibes"].map(pillar) })).toThrow(/unknown pillar/);
    expect(bad("visibility_review", { headline: "", pillars: [], fixes: [] })).toThrow();
    expect(() => validate({ ...goodReview(), fixes: [{ pillar: "vibes", text: W }] }, outputSchema("visibility_review"))).toThrow(/enum/);
  });
  it("audience_avatar and story_card: empty results are refused, a thin story is kept", () => {
    const empty = { organizer: { looks_for: [], rejects: [] }, audience: { who: "", cares_about: [] }, myths: [], pitch_angles: [], needs_from_speaker: [] };
    expect(bad("audience_avatar", empty)).toThrow(/organizer half is empty/);
    expect(bad("audience_avatar", { ...validOutput("audience_avatar"), pitch_angles: [] })).toThrow(/nothing usable in pitch_angles/);
    const card = { title: "", moment: "", turning_point: "", takeaway: "", placement: "backup", story_type: "origin", themes: [], missing: [W] };
    expect(bad("story_card", card)).toThrow(/nothing usable/);
    expect(bad("story_card", { ...card, title: "The ladder" })).not.toThrow();
    expect(() => validate({ ...card, story_type: "saga" }, outputSchema("story_card"))).toThrow(/enum/);
  });
});

describe("a result with the shape but not the substance is refused before the charge", () => {
  const rows = () => (validOutput("readiness_scorecard").dimensions as Record<string, unknown>[]).map((d) => ({ ...d }));
  it("takes the complete sample of each", () => {
    for (const k of ["audience_avatar", "readiness_scorecard", "visibility_review", "stage_plan"]) expect(() => checkOutput(k, validOutput(k)), k).not.toThrow();
  });
  it("refuses a scorecard row with no reason or no fix", () => {
    for (const field of ["reason", "fix"]) { const dimensions = rows(); dimensions[3][field] = "  "; expect(() => checkOutput("readiness_scorecard", { dimensions, summary: "x" })).toThrow(/bio_authority has no reason or no fix/); }
  });
  it("refuses a pillar that says nothing", () => {
    const out = validOutput("visibility_review") as { pillars: { finding: string }[] };
    out.pillars[2].finding = "";
    expect(() => checkOutput("visibility_review", out)).toThrow(/proof says nothing/);
  });
  it("refuses an organizer and audience profile with an empty half", () => {
    const good = validOutput("audience_avatar");
    expect(() => checkOutput("audience_avatar", { ...good, organizer: { looks_for: [], rejects: [] } })).toThrow(/organizer half/);
    expect(() => checkOutput("audience_avatar", { ...good, audience: { who: "", cares_about: ["x"] } })).toThrow(/audience half/);
  });
});
