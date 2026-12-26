import { beforeEach, describe, expect, it, vi } from "vitest";
import type { RuleEvidence } from "@/lib/workspace/types";

// The scorecard rules and merge, the evidence read and the run action. The client is a small in-memory stand-in, so the
// tests look at the rows that were written and not at which calls were made.

type Row = Record<string, any>;
const w = vi.hoisted(() => ({
  tables: {} as Record<string, Row[]>, failOn: {} as Record<string, string>, seq: 0, revalidated: [] as string[],
  generate: vi.fn(), member: null as any, journey: null as any,
}));

function client() {
  const builder = (name: string) => {
    const rows = (w.tables[name] ??= []);
    let op = "select"; let payload: any; const filters: ((r: Row) => boolean)[] = []; let one = false; let max = Infinity; const sorts: [string, boolean][] = [];
    const q: any = {
      select: () => q,
      eq: (c: string, v: unknown) => { filters.push((r) => r[c] === v); return q; },
      in: (c: string, v: unknown[]) => { filters.push((r) => v.includes(r[c])); return q; },
      order: (c: string, o?: { ascending?: boolean }) => { sorts.push([c, o?.ascending !== false]); return q; },
      limit: (n: number) => { max = n; return q; },
      maybeSingle: () => { one = true; return q; },
      insert: (p: any) => { op = "insert"; payload = p; return q; },
      then: (a: any, b: any) => Promise.resolve(run()).then(a, b),
    };
    const run = () => {
      const failure = w.failOn[`${name}.${op}`];
      if (failure) return { data: null, error: { message: failure } };
      let out: Row[];
      if (op === "insert") { const r = { id: `${name}-${++w.seq}`, created_at: `2026-12-25T10:00:${String(w.seq).padStart(2, "0")}Z`, ...payload }; rows.push(r); out = [r]; }
      else {
        out = rows.filter((r) => filters.every((f) => f(r)));
        for (const [c, asc] of [...sorts].reverse()) out = [...out].sort((a, b) => (a[c] < b[c] ? -1 : a[c] > b[c] ? 1 : 0) * (asc ? 1 : -1));
        out = out.slice(0, max);
      }
      return { data: one ? out[0] ?? null : out, error: null };
    };
    return q;
  };
  return { from: builder };
}

vi.mock("next/cache", () => ({ revalidatePath: (p: string) => { w.revalidated.push(p); } }));
vi.mock("@/lib/ai/server", () => ({ attemptToken: (parts: unknown[]) => `attempt-${JSON.stringify(parts)}` }));
vi.mock("@/lib/workspace/generate", () => ({ runMemberGeneration: (...a: unknown[]) => w.generate(...a) }));
vi.mock("@/lib/workspace/access", () => ({ memberForAction: async () => w.member }));
vi.mock("@/lib/workspace/load", () => ({ journeyStateFor: async () => w.journey }));

import { DIMENSION_LABELS, dimensionRules, hrefFor, mergeScorecard, parseSavedScorecard, CAPS } from "@/lib/workspace/scorecard";
import { EVIDENCE_MAX_CHARS, NO_FOOTAGE_NOTE, SHOT_ITEMS, evidenceHash, fitEvidence, loadRuleEvidence, scorecardEvidence } from "@/lib/workspace/scorecardEvidence";
import { runScorecard } from "@/app/(app)/journey/scorecard/actions";
import { DIMENSIONS, DIMENSION_TIE_ORDER, type DimensionKey, type StoryType } from "@/lib/workspace/types";

const TYPES: StoryType[] = ["origin", "turning_point", "proof", "failure_lesson", "audience_win", "contrarian", "vision"];
const story = (type: StoryType) => ({ type, title: `T ${type}`, moment: "m", turningPoint: "tp", takeaway: "tk" });
const FULL: RuleEvidence = {
  ideaLocked: true, ideaGatePassed: true, beliefChallenged: "Rest is lazy", ideaSentence: "Rest is the hardest work you will do", whyYou: "I ran ten studios",
  partySaved: true, promiseComplete: true, coreStories: TYPES.map(story), bio: "A bio", priorStages: 1, pitchVideoLink: true, shotsTicked: 6, selfReviewAnswers: 4,
  trackedEvents: 3, savedEventsActionable: 1, avatarSaved: true, pitchPack: true, pitchPackStale: false, ideaStatementWords: 200, briefReady: true,
  accepted: false, scriptLocked: true, fitToTime: true, beatsMastered: 8, beatsTotal: 10,
};
const EMPTY: RuleEvidence = {
  ideaLocked: false, ideaGatePassed: false, beliefChallenged: "", ideaSentence: "", whyYou: "", partySaved: false, promiseComplete: false, coreStories: [], bio: "", priorStages: 0,
  pitchVideoLink: false, shotsTicked: 0, selfReviewAnswers: 0, trackedEvents: 0, savedEventsActionable: 0, avatarSaved: false, pitchPack: false, pitchPackStale: false,
  ideaStatementWords: 0, briefReady: false, accepted: false, scriptLocked: false, fitToTime: null, beatsMastered: 0, beatsTotal: 0,
};
const rulesOf = (e: RuleEvidence) => Object.fromEntries(dimensionRules(e).map((d) => [d.key, d]));
const passed = (e: RuleEvidence, key: DimensionKey) => rulesOf(e)[key].checks.map((c) => c.ok);
const words = (n: number) => Array.from({ length: n }, (_, i) => `w${i}`).join(" ");

describe("the rules table", () => {
  it("gives three checks for each of the eight dimensions, in order, with stable ids and links from the table", () => {
    const r = dimensionRules(FULL);
    expect(r.map((d) => d.key)).toEqual([...DIMENSIONS]);
    for (const d of r) { expect(d.checks).toHaveLength(3); expect(d.rulesPct).toBe(100); expect(new Set(d.checks.map((c) => c.id)).size).toBe(3); }
    expect(r.map((d) => d.href)).toEqual(["/find/idea-lab", "/find/promise", "/write/stories", "/find/pitch", "/find/pitch", "/find/events", "/find/pitch", "/write/brief"]);
    expect(dimensionRules(EMPTY).every((d) => d.rulesPct === 0)).toBe(true);
    expect(dimensionRules(FULL).flatMap((d) => d.checks.map((c) => c.id))).toEqual(dimensionRules(EMPTY).flatMap((d) => d.checks.map((c) => c.id)));
  });

  // The last number is how many checks still pass: a missing idea, sentence, story or pack also fails the checks built on it.
  const cases: [DimensionKey, number, Partial<RuleEvidence>, number?][] = [
    ["idea_originality", 0, { ideaLocked: false }, 1], ["idea_originality", 1, { ideaGatePassed: false }], ["idea_originality", 2, { beliefChallenged: "  " }],
    ["hook_clarity", 0, { ideaSentence: "" }, 1], ["hook_clarity", 1, { ideaSentence: words(16) }], ["hook_clarity", 2, { partySaved: false }],
    ["story_strength", 0, { coreStories: TYPES.slice(0, 2).map(story) }, 1], ["story_strength", 1, { coreStories: TYPES.slice(0, 6).map(story) }],
    ["story_strength", 2, { coreStories: [...TYPES.map(story), { ...story("origin"), takeaway: "" }] }],
    ["bio_authority", 0, { bio: "" }], ["bio_authority", 1, { whyYou: "" }], ["bio_authority", 2, { priorStages: 0 }],
    ["video_presence", 0, { pitchVideoLink: false }], ["video_presence", 1, { shotsTicked: 5 }], ["video_presence", 2, { selfReviewAnswers: 3 }],
    ["target_fit", 0, { trackedEvents: 2 }], ["target_fit", 1, { savedEventsActionable: 0 }], ["target_fit", 2, { avatarSaved: false }],
    ["pitch_sharpness", 0, { pitchPack: false }, 1], ["pitch_sharpness", 0, { pitchPackStale: true }], ["pitch_sharpness", 1, { ideaStatementWords: 149 }],
    ["pitch_sharpness", 1, { ideaStatementWords: 261 }], ["pitch_sharpness", 2, { promiseComplete: false }],
    ["stage_readiness", 0, { briefReady: false }], ["stage_readiness", 1, { priorStages: 0 }], ["stage_readiness", 2, { selfReviewAnswers: 0 }],
    ["stage_readiness", 0, { accepted: true, scriptLocked: false }], ["stage_readiness", 1, { accepted: true, fitToTime: false }],
    ["stage_readiness", 1, { accepted: true, fitToTime: null }], ["stage_readiness", 2, { accepted: true, beatsMastered: 7 }],
  ];
  it.each(cases)("%s check %i fails on its own fact", (key, index, change, left = 2) => {
    const ok = passed({ ...FULL, ...change }, key);
    expect(ok[index]).toBe(false);
    expect(ok.filter(Boolean)).toHaveLength(left);
    expect(rulesOf({ ...FULL, ...change })[key].rulesPct).toBe(Math.round((left / 3) * 100));
  });

  it("passes at the edges: 15 words, 150 and 260 words, 6 shots, 3 events, 80 percent of beats", () => {
    expect(passed({ ...FULL, ideaSentence: words(15) }, "hook_clarity")[1]).toBe(true);
    expect(passed({ ...FULL, ideaStatementWords: 150 }, "pitch_sharpness")[1]).toBe(true);
    expect(passed({ ...FULL, ideaStatementWords: 260 }, "pitch_sharpness")[1]).toBe(true);
    expect(passed({ ...FULL, accepted: true, beatsMastered: 4, beatsTotal: 5 }, "stage_readiness")[2]).toBe(true);
  });
  it("never passes a ratio on nothing: zero beats, zero stories, an empty sentence", () => {
    expect(passed({ ...FULL, accepted: true, beatsMastered: 0, beatsTotal: 0 }, "stage_readiness")[2]).toBe(false);
    expect(passed({ ...FULL, coreStories: [] }, "story_strength")).toEqual([false, false, false]);
    expect(passed({ ...FULL, ideaSentence: "   " }, "hook_clarity").slice(0, 2)).toEqual([false, false]);
  });
  it("counts distinct story types that have a title and a moment", () => {
    const dup = [story("origin"), story("origin"), story("origin"), story("proof")];
    expect(passed({ ...FULL, coreStories: dup }, "story_strength")[0]).toBe(false);
    const untitled = [story("origin"), story("proof"), { ...story("vision"), title: "" }, { ...story("contrarian"), moment: " " }];
    expect(passed({ ...FULL, coreStories: untitled }, "story_strength")[0]).toBe(false);
    expect(passed({ ...FULL, coreStories: [...dup, story("vision"), story("contrarian")] }, "story_strength")[0]).toBe(true);
  });
  it("stage readiness follows acceptance: checks, ids and the link", () => {
    const before = rulesOf(FULL).stage_readiness, after = rulesOf({ ...FULL, accepted: true }).stage_readiness;
    expect(before.href).toBe("/write/brief"); expect(after.href).toBe("/deliver/memorize");
    expect(before.checks.map((c) => c.id)).not.toEqual(after.checks.map((c) => c.id));
  });
  it("states each check as the fact to reach, whether ticked or not", () => {
    const a = dimensionRules(FULL).flatMap((d) => d.checks.map((c) => c.text)), b = dimensionRules(EMPTY).flatMap((d) => d.checks.map((c) => c.text));
    expect(a).toEqual(b);
    expect(a[0]).toBe("Your idea is locked");
  });
  it("rounds the share passed", () => {
    expect(rulesOf({ ...EMPTY, ideaLocked: true }).idea_originality.rulesPct).toBe(33);
  });
});

describe("the merge", () => {
  const rulesFull = dimensionRules(FULL);
  const model = (level: number, extra: Record<string, unknown> = {}) => DIMENSIONS.map((key) => ({ key, level, reason: `reason ${key}`, fix: `fix ${key}`, ...extra }));

  it("scores with our system as half rules and half level, and the overall is the rounded mean", () => {
    const m = mergeScorecard(dimensionRules(EMPTY), model(4));
    expect(m.method).toBe("system");
    expect(m.dimensions.every((d) => d.score === 50 && d.level === 4)).toBe(true);
    expect(m.overall).toBe(50);
    const best = mergeScorecard(rulesFull, model(4));
    expect(best.overall).toBe(100);
    expect(best.top_fixes).toEqual([]);
    const mixed = mergeScorecard(dimensionRules({ ...FULL, beliefChallenged: "" }), model(3));
    expect(mixed.dimensions[0].score).toBe(Math.round(0.5 * 67 + 0.5 * (2 / 3) * 100));
  });
  it("clamps a level the model got wrong", () => {
    const m = mergeScorecard(rulesFull, [{ key: "hook_clarity", level: 9, reason: "", fix: "" }, { key: "hook_clarity", level: 1, reason: "dup", fix: "" }]);
    expect(m.dimensions.find((d) => d.key === "hook_clarity")!.level).toBe(4);
  });
  it("in rules mode the score is the rules share, the reason is empty and the fix is the first failed check as an action", () => {
    const m = mergeScorecard(dimensionRules({ ...FULL, ideaGatePassed: false, beliefChallenged: "" }), null);
    expect(m.method).toBe("rules");
    const d = m.dimensions[0];
    expect(d.score).toBe(33); expect(d.reason).toBe(""); expect(d.level).toBeNull();
    expect(d.fix).toBe("Rescore your idea and work on what holds it back");
    expect(m.dimensions[1].fix).toBe("There is nothing to fix in the basic check.");
    expect(m.top_fixes).toEqual([{ key: "idea_originality", title: d.fix, href: "/find/idea-lab" }]);
  });
  it("settles equal scores in the fixed order and names the lowest", () => {
    const m = mergeScorecard(dimensionRules(EMPTY), null);
    expect(m.lowest_dimension).toBe("idea_originality");
    expect(m.top_fixes.map((f) => f.key)).toEqual(DIMENSION_TIE_ORDER.slice(0, 3));
    const e = { ...FULL, ideaLocked: false, accepted: false, briefReady: false, avatarSaved: false, pitchPack: false };
    const only = mergeScorecard(dimensionRules(e), null);
    // idea 33... target 67, pitch 33, stage 67: the lowest are idea (tie order first), pitch and then the 67s
    expect(only.dimensions.filter((d) => d.score < 100).map((d) => d.key).sort()).toEqual(["idea_originality", "pitch_sharpness", "stage_readiness", "target_fit"].sort());
    expect(only.top_fixes.map((f) => f.key)).toEqual(["idea_originality", "pitch_sharpness", "target_fit"]);
  });
  it("lists only what needs work when fewer than three are below 100", () => {
    const m = mergeScorecard(dimensionRules({ ...FULL, partySaved: false }), null);
    expect(m.top_fixes).toHaveLength(1);
    expect(m.top_fixes[0]).toMatchObject({ key: "hook_clarity", href: "/find/promise" });
  });
  it("takes links from the table, never from the model, and trims and caps model text", () => {
    const hostile = model(2, { href: "https://evil.example", link: "/admin" });
    hostile[0].reason = `  ${"r".repeat(900)}  `; hostile[0].fix = `\n${"f".repeat(900)}`;
    const m = mergeScorecard(rulesFull, hostile);
    expect(m.dimensions.map((d) => d.href)).toEqual(rulesFull.map((d) => d.href));
    expect(JSON.stringify(m)).not.toContain("evil.example");
    expect(m.dimensions[0].reason.length).toBeLessThanOrEqual(CAPS.reason);
    expect(m.dimensions[0].fix.length).toBeLessThanOrEqual(CAPS.fix);
    expect(m.top_fixes.every((f) => f.title.length <= CAPS.title)).toBe(true);
    expect(m.top_fixes[0].title).toMatch(/^f+…$/);
  });
  it("pairs failed checks with the rule advice even when the model suggests something else", () => {
    const m = mergeScorecard(dimensionRules(EMPTY), model(1));
    expect(m.top_fixes[0].title).toBe("Lock your idea in the Idea Lab");
    expect(m.top_fixes[1]).toEqual({ key: "hook_clarity", title: "Write your idea in one sentence", href: "/find/idea-lab" });
  });
  it("never has more than three top fixes and DIMENSION_LABELS covers every key", () => {
    expect(mergeScorecard(dimensionRules(EMPTY), null).top_fixes).toHaveLength(3);
    expect(Object.keys(DIMENSION_LABELS).sort()).toEqual([...DIMENSIONS].sort());
  });
});

describe("reading a saved row", () => {
  const saved = (over: Record<string, unknown> = {}) => ({ id: "s1", created_at: "2026-12-20T10:00:00Z", ...mergeScorecard(dimensionRules(EMPTY), null), ...over });
  it("parses what the merge wrote", () => {
    const p = parseSavedScorecard(saved())!;
    expect(p.dimensions).toHaveLength(8); expect(p.topFixes).toHaveLength(3); expect(p.method).toBe("rules");
  });
  it("takes links from the table by key, whatever the saved row says", () => {
    const row: any = saved(); row.dimensions[0].href = "https://evil.example"; row.top_fixes[0].href = "javascript:alert(1)";
    const p = parseSavedScorecard(row)!;
    expect(p.dimensions[0].href).toBe("/find/idea-lab"); expect(p.topFixes[0].href).toBe("/find/idea-lab");
    expect(hrefFor("stage_readiness", "/deliver/memorize")).toBe("/deliver/memorize");
    expect(hrefFor("stage_readiness", "/anywhere")).toBe("/write/brief");
  });
  it.each([
    ["hook_clarity", { ideaSentence: "" }, "/find/idea-lab"],
    ["hook_clarity", { ideaSentence: words(16) }, "/find/idea-lab"],
    ["bio_authority", { priorStages: 0 }, "/find/prior-stages"],
    ["stage_readiness", { priorStages: 0 }, "/find/prior-stages"],
    ["target_fit", { avatarSaved: false }, "/find/avatar"],
    ["pitch_sharpness", { promiseComplete: false }, "/find/promise"],
    ["stage_readiness", { selfReviewAnswers: 0 }, "/find/pitch"],
  ] as const)("%s links its first failed check to the editing tool (%j)", (key, change, href) => {
    const m = mergeScorecard(dimensionRules({ ...FULL, ...change }), null);
    expect(m.dimensions.find((d) => d.key === key)?.href).toBe(href);
    const top = m.top_fixes.find((f) => f.key === key)!;
    expect(top.href).toBe(href);
    const older = saved({
      dimensions: m.dimensions.map((d) => ({ ...d, href: "/wrong-tool" })),
      top_fixes: [{ ...top, href: "/wrong-tool" }],
    });
    const parsed = parseSavedScorecard(older)!;
    expect(parsed.dimensions.find((d) => d.key === key)?.href).toBe(href);
    expect(parsed.topFixes[0].href).toBe(href);
  });
  it("survives wrong shapes", () => {
    expect(parseSavedScorecard(null)).toBeNull();
    expect(parseSavedScorecard({ id: "x", created_at: "d", overall: "high" })).toBeNull();
    const p = parseSavedScorecard({ id: "x", created_at: "2026-01-01", overall: 140, method: "magic", dimensions: [null, 5, { key: "nope", score: 1 }, { key: "hook_clarity", score: "x" }, { key: "hook_clarity", score: 40, checks: "no" }], top_fixes: [{ key: "bad" }, { key: "hook_clarity", title: 4 }] })!;
    expect(p.overall).toBe(100); expect(p.method).toBe("rules");
    expect(p.dimensions).toHaveLength(1); expect(p.dimensions[0].checks).toEqual([]); expect(p.topFixes).toEqual([]);
  });
});

describe("the evidence", () => {
  const talk = { id: "t1", user_id: "u1", path: "apply" } as any;
  const state = (over: Record<string, unknown> = {}) => ({ hadError: false, input: { applications: [], priorStages: 2, trackedEvents: 4, savedEventsActionable: 2, briefSaved: true, briefChars: 900, outlineFinal: false, scriptLocked: false, fitToTime: null, beatsMastered: 0, beatsTotal: 0, ...over } });
  const seed = (extra: Record<string, Row[]> = {}) => {
    w.tables = {
      ideas: [{ id: "i1", talk_id: "t1", status: "locked", title_working: "Rest", throughline: "Rest is work", belief_challenged: "Rest is lazy", why_this_speaker: "ten studios", score: { gate_passed: true } }],
      talk_sentences: [{ talk_id: "t1", key: "party", sentence: "x", complete: true }, { talk_id: "t1", key: "promise", sentence: "y", complete: false }, { talk_id: "t1", key: "hook", sentence: words(12), complete: true }],
      story_bank: [{ talk_id: "t1", story_type: "origin", title: "A", moment: "m", turning_point: "t", takeaway: "k" }, { talk_id: "t1", story_type: null, title: "loose" }],
      pitch_packs: [
        { talk_id: "t1", version: 1, fields: { bio_150: "old" }, stale: true, pitch_kit: null },
        { talk_id: "t1", version: 2, fields: { idea_statement: words(160), bio_150: "A bio", why_you: "Because", one_sentence: "s" }, stale: false,
          pitch_kit: { link: "https://example.org/v", checklist: { [SHOT_ITEMS[0]]: true, [SHOT_ITEMS[1]]: true, "made up": true, [SHOT_ITEMS[2]]: false }, self_review: { first_sentence: "yes", redo: "  ", other: "ignored", under_time: "by 5s" } } },
      ],
      audience_avatars: [{ talk_id: "t1", profile: { organizer: {} } }],
      target_list: [{ talk_id: "t1", events: { name: "TEDx Here", theme: "Roots", application_deadline: "2027-02-01" } }],
      prior_stages: [{ user_id: "u1", organization: "Rotary", topic: "Rest", result_line: "" }],
      readiness_scorecards: [], ...extra,
    };
  };
  beforeEach(() => { w.failOn = {}; w.journey = state(); seed(); });

  it("reads the rule facts from the saved rows", async () => {
    const e = (await loadRuleEvidence(client() as any, "u1", talk))!;
    expect(e).toMatchObject({ ideaLocked: true, ideaGatePassed: true, beliefChallenged: "Rest is lazy", partySaved: true, promiseComplete: false, bio: "A bio", whyYou: "Because",
      priorStages: 2, trackedEvents: 4, savedEventsActionable: 2, avatarSaved: true, pitchPack: true, pitchPackStale: false, ideaStatementWords: 160,
      pitchVideoLink: true, shotsTicked: 2, selfReviewAnswers: 2, briefReady: true, accepted: false });
    expect(e.coreStories).toHaveLength(1);
    // The locked idea is what every pitch reads; a hook counts only once it has been put there, or when the idea has none.
    expect(e.ideaSentence).toBe("Rest is work");
  });
  it("an unfinished sentence, with its bracketed blanks, is neither a bio nor an idea sentence nor evidence", async () => {
    w.tables.talk_sentences = [{ talk_id: "t1", key: "hook", sentence: "What if [the thing] is really calm?", complete: false }, { talk_id: "t1", key: "bio", sentence: "Ana is a [what you do]", complete: false }];
    w.tables.pitch_packs = [];
    const ev = (await scorecardEvidence(client() as any, "u1", talk))!;
    expect(ev.rules.bio).toBe("");
    expect(ev.rules.ideaSentence).not.toContain("[");
    expect(ev.evidenceJson).not.toContain("[what you do]");
  });
  it("counts accepted from an accepted application or the invited and published paths", async () => {
    w.journey = state({ applications: [{ status: "accepted" }] });
    expect((await loadRuleEvidence(client() as any, "u1", talk))!.accepted).toBe(true);
    w.journey = state();
    expect((await loadRuleEvidence(client() as any, "u1", { ...talk, path: "invited" }))!.accepted).toBe(true);
    expect((await loadRuleEvidence(client() as any, "u1", { ...talk, path: "published" }))!.accepted).toBe(true);
  });
  it("answers null when any read failed, and never an empty evidence", async () => {
    w.journey = { hadError: true, input: state().input };
    expect(await loadRuleEvidence(client() as any, "u1", talk)).toBeNull();
    w.journey = state();
    for (const t of ["ideas", "talk_sentences", "story_bank", "pitch_packs", "audience_avatars", "target_list", "prior_stages"]) {
      w.failOn = { [`${t}.select`]: "boom" };
      expect(await loadRuleEvidence(client() as any, "u1", talk)).toBeNull();
      expect(await scorecardEvidence(client() as any, "u1", talk)).toBeNull();
    }
  });
  it("builds the wider evidence with the no-footage statement, kit ticks, review text and rule results", async () => {
    const ev = (await scorecardEvidence(client() as any, "u1", talk))!;
    const j = JSON.parse(ev.evidenceJson);
    expect(j.note).toBe(NO_FOOTAGE_NOTE);
    expect(j.kit).toMatchObject({ video_link_listed: true, shots_ticked: [SHOT_ITEMS[0], SHOT_ITEMS[1]], self_review: { first_sentence: "yes", under_time: "by 5s" } });
    expect(j.tracked_events).toEqual([{ name: "TEDx Here", theme: "Roots", deadline: "2027-02-01" }]);
    expect(j.core_stories[0].takeaway).toBe("k"); expect(j.rule_results).toHaveLength(8);
    expect(ev.hash).toHaveLength(64);
  });
  it("keeps long evidence under the cap by shortening the longest texts, and stays valid JSON", async () => {
    seed({ story_bank: TYPES.map((t) => ({ talk_id: "t1", story_type: t, title: `Title ${t}`, moment: "m".repeat(9000), turning_point: "t".repeat(3000), takeaway: "short takeaway" })) });
    w.tables.pitch_packs[1].fields.idea_statement = "word ".repeat(8000);
    const ev = (await scorecardEvidence(client() as any, "u1", talk))!;
    expect(ev.evidenceJson.length).toBeLessThanOrEqual(EVIDENCE_MAX_CHARS);
    const j = JSON.parse(ev.evidenceJson);
    expect(j.core_stories[0].takeaway).toBe("short takeaway"); expect(j.core_stories[0].title).toBe("Title origin");
    expect(j.core_stories[0].moment.length).toBeLessThan(9000);
    expect(j.pitch_pack.idea_statement.length).toBeLessThan(40000);
  });
  it("fitEvidence leaves a small value alone", () => {
    expect(fitEvidence({ a: "b" })).toBe('{"a":"b"}');
    expect(EVIDENCE_MAX_CHARS).toBeLessThanOrEqual(30000 - 1000);
  });
  it("hashes the same content the same way whatever the key order, and different content differently", () => {
    expect(evidenceHash({ a: 1, b: { c: [1, 2], d: "x" } })).toBe(evidenceHash({ b: { d: "x", c: [1, 2] }, a: 1 }));
    expect(evidenceHash('{"a":1,"b":2}')).toBe(evidenceHash('{"b":2,"a":1}'));
    expect(evidenceHash({ a: 1 })).not.toBe(evidenceHash({ a: 2 }));
    expect(evidenceHash({ a: 1 })).toMatch(/^[0-9a-f]{64}$/);
  });
  it("gives the same hash for the same saved work and another for changed work", async () => {
    const a = (await scorecardEvidence(client() as any, "u1", talk))!, b = (await scorecardEvidence(client() as any, "u1", talk))!;
    expect(a.hash).toBe(b.hash);
    w.tables.ideas[0].belief_challenged = "Something else";
    expect((await scorecardEvidence(client() as any, "u1", talk))!.hash).not.toBe(a.hash);
  });

  describe("runScorecard", () => {
    const output = { dimensions: DIMENSIONS.map((key) => ({ key, level: 3, reason: `r ${key}`, fix: `f ${key}` })), summary: "s" };
    const GEN_OK = { ok: true, result: { output, llmCallId: "call-1", linterRan: true } };
    const rows = () => w.tables.readiness_scorecards;
    beforeEach(() => {
      w.generate.mockReset().mockResolvedValue(GEN_OK); w.revalidated = [];
      w.member = { ok: true, userId: "u1", talk, sb: client() };
    });

    it("passes a refused member through untouched", async () => {
      w.member = { ok: false, code: "PLAN_REQUIRED", message: "This is a member feature." };
      expect(await runScorecard("t1")).toEqual(w.member);
      expect(w.generate).not.toHaveBeenCalled();
    });
    it("charges nothing and says try again when the evidence could not be read", async () => {
      w.failOn = { "ideas.select": "boom" };
      const r: any = await runScorecard("t1");
      expect(r).toMatchObject({ ok: false, code: "TRY_AGAIN" });
      expect(w.generate).not.toHaveBeenCalled(); expect(rows()).toHaveLength(0);
    });
    it("saves a system row with the merged result, the hash and the call, and refreshes the four screens", async () => {
      const r: any = await runScorecard("t1");
      expect(r).toMatchObject({ ok: true, data: { unchanged: false, method: "system", note: null } });
      expect(rows()).toHaveLength(1);
      expect(rows()[0]).toMatchObject({ method: "system", talk_id: "t1", user_id: "u1", llm_call_id: "call-1" });
      expect(rows()[0].evidence_hash).toHaveLength(64);
      expect(rows()[0].dimensions).toHaveLength(8); expect(rows()[0].top_fixes.length).toBeLessThanOrEqual(3);
      const req = w.generate.mock.calls[0];
      expect(req[0]).toBe("readiness_scorecard");
      expect(req[1]).toMatchObject({ talkId: "t1", idempotencyKey: "readiness:t1" });
      expect(JSON.parse(req[1].vars.evidence_json).note).toBe(NO_FOOTAGE_NOTE);
      expect(w.revalidated).toEqual(["/journey/scorecard", "/journey/plan", "/today", "/journey"]);
    });
    it("returns the saved score for unchanged evidence, calls no model and inserts nothing", async () => {
      const first: any = await runScorecard("t1");
      w.generate.mockClear();
      const again: any = await runScorecard("t1");
      expect(again).toEqual({ ok: true, data: { id: first.data.id, unchanged: true, method: "system", note: null } });
      expect(w.generate).not.toHaveBeenCalled(); expect(rows()).toHaveLength(1);
    });
    it("runs again when the work changed", async () => {
      await runScorecard("t1");
      w.tables.ideas[0].belief_challenged = "New belief";
      await runScorecard("t1");
      expect(rows()).toHaveLength(2);
    });
    it("falls back to the basic check once when our system fails, and says why in plain words", async () => {
      w.generate.mockResolvedValue({ ok: false, code: "FAIR_USE_REACHED", message: "x" });
      const r: any = await runScorecard("t1");
      expect(r.ok).toBe(true);
      expect(r.data).toMatchObject({ method: "rules", unchanged: false });
      expect(r.data.note).toMatch(/^Our system could not read your material this time, because you have reached your limit for now\. This is the basic check/);
      expect(rows()).toHaveLength(1); expect(rows()[0]).toMatchObject({ method: "rules", llm_call_id: null });
      expect(rows()[0].dimensions.every((d: any) => d.reason === "" && d.level === null)).toBe(true);
      const again: any = await runScorecard("t1");
      expect(again.data).toMatchObject({ id: r.data.id, method: "rules" }); expect(again.data.note).toBeTruthy();
      expect(rows()).toHaveLength(1);
    });
    it.each(["MODEL_FAILED", "BAD_OUTPUT", "IN_PROGRESS", "TRY_AGAIN", "RATE_LIMITED", "ALLOWANCE_EXHAUSTED", "SOMETHING_NEW"])("falls back to the basic check on %s", async (code) => {
      w.generate.mockResolvedValue({ ok: false, code, message: "x" });
      expect(((await runScorecard("t1")) as any).data.method).toBe("rules");
      expect(rows()).toHaveLength(1);
    });
    it("falls back when the model answer has no usable dimension", async () => {
      w.generate.mockResolvedValue({ ok: true, result: { output: { dimensions: [{ key: "x", level: "a" }], summary: "" }, llmCallId: "c" } });
      expect(((await runScorecard("t1")) as any).data.method).toBe("rules");
    });
    it("allows a system run on the same evidence after a basic one, and keeps both", async () => {
      w.generate.mockResolvedValueOnce({ ok: false, code: "MODEL_FAILED", message: "x" });
      await runScorecard("t1");
      const r: any = await runScorecard("t1");
      expect(r.data).toMatchObject({ method: "system", unchanged: false });
      expect(rows().map((x) => x.method)).toEqual(["rules", "system"]);
    });
    it.each([["PREVIEW_READ_ONLY", "This is a preview with sample data, so nothing is generated here. Log in to use this."], ["PLAN_REQUIRED", "This is a member feature."], ["PLAN_PAUSED", "Paused."], ["NOT_AUTHENTICATED", "Log in to use this."], ["NOT_FOUND", "That talk is not here."]])("returns %s as it is and saves nothing", async (code, message) => {
      w.generate.mockResolvedValue({ ok: false, code, message });
      expect(await runScorecard("t1")).toEqual({ ok: false, code, message });
      expect(rows()).toHaveLength(0);
    });
    it("explains the 100 row limit in plain words", async () => {
      w.failOn = { "readiness_scorecards.insert": "ROW_LIMIT_REACHED" };
      const r: any = await runScorecard("t1");
      expect(r).toMatchObject({ ok: false, code: "ROW_LIMIT_REACHED" });
      expect(r.message).toMatch(/100 saved scores/);
    });
    it("says a retry is not charged again when the save fails after a generation", async () => {
      w.failOn = { "readiness_scorecards.insert": "db down" };
      const r: any = await runScorecard("t1");
      expect(r.ok).toBe(false); expect(r.message).toMatch(/not be charged twice/);
    });
    it("refuses when the latest score cannot be read", async () => {
      w.failOn = { "readiness_scorecards.select": "boom" };
      expect(await runScorecard("t1")).toMatchObject({ ok: false, code: "TRY_AGAIN" });
      expect(w.generate).not.toHaveBeenCalled();
    });
  });
});
