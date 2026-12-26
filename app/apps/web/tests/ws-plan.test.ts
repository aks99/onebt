import { existsSync } from "node:fs";
import { join } from "node:path";
import { beforeEach, describe, expect, it, vi } from "vitest";

// The 30-day plan: templates, focus rules, merging, and the actions against a small in-memory stand-in for the client
// (with the one-active-plan index and the updated_at touch of the real tables).

type Row = Record<string, any>;
const world = vi.hoisted(() => ({
  user: { id: "u1" } as { id: string } | null,
  access: true,
  tables: {} as Record<string, Row[]>,
  failOn: {} as Record<string, { code?: string; message: string }>,
  seq: 0,
  revalidated: [] as string[],
  generate: vi.fn(),
  versions: [] as any[],
  rules: vi.fn(),
  evidence: vi.fn(),
}));

const unique: Record<string, (a: Row, b: Row) => boolean> = {
  stage_plans: (a, b) => a.talk_id === b.talk_id && a.status === "active" && b.status === "active",
  workspace_checklists: (a, b) => a.talk_id === b.talk_id && a.key === b.key,
};
function client() {
  const builder = (name: string) => {
    const rows = (world.tables[name] ??= []);
    let op = "select"; let payload: any; const filters: ((r: Row) => boolean)[] = [(r) => r.user_id === undefined || r.user_id === world.user?.id]; let one = false; let max = Infinity;
    const q: any = {
      select: () => q,
      eq: (c: string, v: unknown) => { filters.push((r) => r[c] === v); return q; },
      in: (c: string, v: unknown[]) => { filters.push((r) => v.includes(r[c])); return q; },
      order: () => q,
      limit: (n: number) => { max = n; return q; },
      maybeSingle: () => { one = true; return q; },
      insert: (p: any) => { op = "insert"; payload = p; return q; },
      update: (p: any) => { op = "update"; payload = p; return q; },
      then: (a: any, b: any) => Promise.resolve().then(run).then(a, b),
    };
    const run = () => {
      const failure = world.failOn[`${name}.${op}`];
      if (failure) return { data: null, error: failure };
      const clash = (r: Row, others: Row[]) => unique[name] && others.some((o) => o !== r && unique[name](o, r));
      let out: Row[];
      if (op === "insert") {
        const r = { id: `${name}-${++world.seq}`, created_at: `2026-12-25T10:00:${String(world.seq).padStart(2, "0")}Z`, updated_at: `t${++world.seq}`, ...payload };
        if (clash(r, rows)) return { data: null, error: { code: "23505", message: "duplicate key value violates unique constraint" } };
        rows.push(r); out = [r];
      } else if (op === "update") {
        out = rows.filter((r) => filters.every((f) => f(r)));
        for (const r of out) {
          const next = { ...r, ...payload };
          if (clash(next, rows.filter((x) => x !== r))) return { data: null, error: { code: "23505", message: "duplicate key value violates unique constraint" } };
        }
        out.forEach((r) => Object.assign(r, payload, { updated_at: `t${++world.seq}` }));
      } else out = rows.filter((r) => filters.every((f) => f(r))).slice(0, max);
      return { data: one ? out[0] ?? null : out, error: null };
    };
    return q;
  };
  return { from: builder };
}

vi.mock("next/cache", () => ({ revalidatePath: (p: string) => { world.revalidated.push(p); } }));
vi.mock("@/lib/supabase/server", () => ({ currentUser: async () => world.user, supabaseServer: async () => client() }));
vi.mock("@/lib/ai/server", () => ({
  attemptToken: (parts: unknown[]) => JSON.stringify(parts),
  complianceNotice: (r: { linterRan: boolean }) => (r.linterRan ? null : "notice"),
}));
vi.mock("@/lib/workspace/access", () => ({
  memberForAction: async (talkId: string) => {
    if (!world.user) return { ok: false, code: "NOT_AUTHENTICATED", message: "Log in to use this." };
    const talk = (world.tables.talks ?? []).find((t) => t.id === talkId && t.user_id === world.user!.id);
    if (!talk) return { ok: false, code: "NOT_FOUND", message: "That talk is not here." };
    if (!world.access) return { ok: false, code: "PLAN_REQUIRED", message: "This is a member feature." };
    return { ok: true, userId: world.user.id, talk, sb: client() };
  },
}));
vi.mock("@/lib/workspace/fields", () => ({ recordFieldVersion: async (_sb: unknown, v: unknown) => { world.versions.push(v); } }));
vi.mock("@/lib/workspace/generate", () => ({ runMemberGeneration: (...a: unknown[]) => world.generate(...a) }));
vi.mock("@/lib/workspace/scorecard", () => ({
  DIMENSION_LABELS: { idea_originality: "Idea originality", hook_clarity: "Hook clarity", story_strength: "Story strength", bio_authority: "Bio authority", video_presence: "Video presence", target_fit: "Target list fit", pitch_sharpness: "Pitch sharpness", stage_readiness: "Stage readiness" },
  dimensionRules: (e: unknown) => world.rules(e),
}));
vi.mock("@/lib/workspace/scorecardEvidence", () => ({ loadRuleEvidence: (...a: unknown[]) => world.evidence(...a) }));

import { startPlan, toggleAction, tailorPlan, saveWhereStart, savePitchCheck, resetPitchCheck } from "@/app/(app)/journey/plan/actions";
import { buildWeeks } from "@/lib/workspace/planTemplates";
import { BEFORE_PITCH_ITEMS, applyTick, countDone, mergeTailored, parseWeeks, pickAnchor, weekDates } from "@/lib/workspace/plan";
import { STEPS } from "@/lib/workspace/steps";
import { DIMENSIONS, DIMENSION_TIE_ORDER, type DimensionKey, type DimensionRuleResult } from "@/lib/workspace/types";

const pass = (ok: boolean) => ({ id: "c", ok, text: "c" });
const rule = (key: DimensionKey, ok: [boolean, boolean, boolean]): DimensionRuleResult => ({ key, checks: [pass(ok[0]), pass(ok[1]), pass(ok[2])], rulesPct: 0, href: "/x" });
const allRules = (failing: DimensionKey[]) => DIMENSIONS.map((k) => rule(k, failing.includes(k) ? [true, false, true] : [true, true, true]));
const card = (lowest: DimensionKey, scores: Partial<Record<DimensionKey, number>>) => ({
  id: "sc1", method: "system" as const, overall: 50, lowest_dimension: lowest, top_fixes: [], created_at: "2026-12-20T00:00:00Z",
  dimensions: DIMENSIONS.map((k) => ({ key: k, score: scores[k] ?? 80, rulesPct: 0, level: null, checks: [], reason: `reason ${k}`, fix: `fix ${k}`, href: "/x" })),
});

beforeEach(() => {
  world.user = { id: "u1" }; world.access = true; world.failOn = {}; world.seq = 0; world.revalidated = []; world.versions = [];
  world.tables = { talks: [{ id: "t1", user_id: "u1" }, { id: "t2", user_id: "u2" }], stage_plans: [], readiness_scorecards: [], workspace_checklists: [], ideas: [] };
  world.generate.mockReset(); world.rules.mockReset(); world.evidence.mockReset();
  world.evidence.mockResolvedValue({ ideaLocked: false, ideaSentence: "", beliefChallenged: "", whyYou: "", coreStories: [], bio: "" });
  world.rules.mockReturnValue(allRules(["hook_clarity", "bio_authority"]));
});

const activePlans = () => world.tables.stage_plans.filter((p) => p.status === "active");
const seedPlan = (over: Row = {}): Row => {
  const weeks = buildWeeks("hook_clarity", "bio_authority");
  const r = { id: `p${world.tables.stage_plans.length + 1}`, talk_id: "t1", user_id: "u1", status: "active", anchor_dimension: "hook_clarity", where_start: "", weeks, tailored: false, updated_at: "t0", ...over };
  world.tables.stage_plans.push(r); return r;
};

describe("templates", () => {
  const registered = new Set(STEPS.map((s) => s.href));
  it("every anchor and second pair gives 12 unique ids, three a week, and links that resolve", () => {
    for (const a of DIMENSIONS) for (const b of DIMENSIONS) {
      if (a === b) continue;
      const weeks = buildWeeks(a, b);
      expect(weeks).toHaveLength(4);
      weeks.forEach((w) => expect(w.actions).toHaveLength(3));
      const ids = weeks.flatMap((w) => w.actions.map((x) => x.id));
      expect(new Set(ids).size).toBe(12);
      for (const act of weeks.flatMap((w) => w.actions)) {
        expect(act.text.length).toBeGreaterThan(10);
        expect(act.text).not.toMatch(/\u2014|!|\bAI\b/);
        if (act.href === null) continue;
        // A screen another agent is still writing counts when the step registry names it.
        expect(existsSync(join(process.cwd(), "app/(app)", act.href, "page.tsx")) || registered.has(act.href), act.href).toBe(true);
      }
    }
  });
  it("puts the anchor in week 1, the second in week 2, pitching in 3 and visibility in 4", () => {
    const w = buildWeeks("hook_clarity", "target_fit");
    expect(w.map((x) => x.focus)).toEqual(["Hook clarity", "Target list fit", "Pitching", "Visibility and scorecard"]);
    expect(w.map((x) => x.week)).toEqual([1, 2, 3, 4]);
    expect(w[0].actions[0]).toMatchObject({ id: "hook_clarity.1", href: "/find/idea-lab" });
    expect(w.every((x) => x.actions.every((a) => !a.done && a.done_at === null))).toBe(true);
  });
  it("never repeats the anchor as the second focus", () => {
    expect(buildWeeks("hook_clarity", "hook_clarity")[1].focus).not.toBe("Hook clarity");
  });
});

describe("pickAnchor", () => {
  it("takes the scorecard's lowest, then the next lowest score, ties in the fixed order", () => {
    const s = card("bio_authority", { bio_authority: 10, target_fit: 40, video_presence: 40, story_strength: 90 });
    expect(pickAnchor({ scorecard: s as any, rules: null })).toEqual({ anchor: "bio_authority", second: "target_fit", source: "scorecard" });
  });
  it("without a scorecard takes the first unfinished dimension in the tie order", () => {
    const r = allRules(["video_presence", "story_strength", "pitch_sharpness"]);
    expect(pickAnchor({ scorecard: null, rules: r })).toEqual({ anchor: "story_strength", second: "pitch_sharpness", source: "workspace" });
  });
  it("falls back to the tie order when everything passes, and when only one is open", () => {
    expect(pickAnchor({ scorecard: null, rules: allRules([]) })).toEqual({ anchor: "idea_originality", second: "hook_clarity", source: "workspace" });
    expect(pickAnchor({ scorecard: null, rules: allRules(["video_presence"]) })).toEqual({ anchor: "video_presence", second: "idea_originality", source: "workspace" });
  });
  it("a member's choice wins and is never also the second", () => {
    const p = pickAnchor({ scorecard: null, rules: allRules(["hook_clarity"]), chosen: "hook_clarity" });
    expect(p.source).toBe("member");
    expect(p.anchor).toBe("hook_clarity"); expect(p.second).not.toBe("hook_clarity");
    expect(DIMENSION_TIE_ORDER).toContain(p.second);
  });
});

describe("plan helpers", () => {
  const base = () => buildWeeks("hook_clarity", "bio_authority").map((w, i) => (i === 0 ? { ...w, actions: w.actions.map((a, j) => (j === 0 ? { ...a, done: true, done_at: "2026-12-25T00:00:00Z" } : a)) } : w));
  it("parseWeeks survives rubbish", () => {
    expect(parseWeeks(null)).toEqual([]);
    expect(parseWeeks("x")).toEqual([]);
    const w = parseWeeks([null, { week: 9, focus: 5, actions: [{ id: 3 }, { id: "a", text: "x".repeat(500), href: "https://evil.example", done: "yes" }, null] }]);
    expect(w).toHaveLength(1);
    expect(w[0].actions).toEqual([{ id: "a", text: "x".repeat(300), href: null, done: false, done_at: null }]);
  });
  it("corrects the first hook action in a saved plan and preserves its completion", () => {
    const weeks = parseWeeks([{ actions: [{ id: "hook_clarity.1", text: "Write your idea in 15 words or fewer.", href: "/find/promise", done: true, done_at: "2026-12-25" }] }]);
    expect(weeks[0].actions[0]).toMatchObject({ href: "/find/idea-lab", done: true, done_at: "2026-12-25" });
  });
  it("applyTick is idempotent and reports unknown ids", () => {
    const w = base();
    expect(applyTick(w, "nope", true, "n")).toMatchObject({ found: false, changed: false });
    expect(applyTick(w, "hook_clarity.1", true, "n")).toMatchObject({ found: true, changed: false });
    const t = applyTick(w, "hook_clarity.2", true, "now");
    expect(t.changed).toBe(true); expect(countDone(t.weeks)).toBe(2);
    expect(t.weeks[0].actions[1].done_at).toBe("now");
    expect(applyTick(t.weeks, "hook_clarity.2", false, "later").weeks[0].actions[1].done_at).toBeNull();
  });
  it("mergeTailored replaces text by week and id only and keeps links, ticks and dates", () => {
    const out = { where_start: "x", weeks: [
      { week: 1, focus: "Changed", actions: [{ id: "hook_clarity.1", text: "  Specific words  " }, { id: "hook_clarity.2", text: "" }, { id: "made.up", text: "no" }, { id: "bio_authority.1", text: "wrong week" }] },
      { week: 2, actions: [{ id: "bio_authority.1", text: "z".repeat(400) }] },
    ] };
    const m = mergeTailored(base(), out);
    expect(m[0].actions[0]).toMatchObject({ text: "Specific words", done: true, done_at: "2026-12-25T00:00:00Z", href: "/find/idea-lab" });
    expect(m[0].actions[1].text).toBe(base()[0].actions[1].text);
    expect(m[0].focus).toBe("Hook clarity");
    expect(m[1].actions[0].text).toHaveLength(300);
    expect(JSON.stringify(m)).not.toContain("wrong week");
    expect(mergeTailored(base(), null)).toEqual(base());
  });
  it("weekDates uses plain dates", () => {
    expect(weekDates("2026-12-25", 1)).toEqual({ from: "2026-12-25", to: "2026-12-31" });
    expect(weekDates("2026-12-25", 2)).toEqual({ from: "2027-01-01", to: "2027-01-07" });
    expect(weekDates("junk", 1)).toBeNull();
  });
  it("keeps the eight pitch items word for word", () => {
    expect(BEFORE_PITCH_ITEMS.map((i) => i.text)).toEqual([
      "My idea sentence is 15 words or fewer and I can say it without reading.", "I read the organizer's theme and one past talk.", "My pitch names this event's audience.",
      "My bio opens with the idea, not my titles.", "One true story is in the pitch.", "Nothing in it sells a product, a book or a service.",
      "Every claim has a source or is marked as my own experience.", "I read it out loud once and timed it.",
    ]);
    expect(new Set(BEFORE_PITCH_ITEMS.map((i) => i.id)).size).toBe(8);
  });
});

describe("startPlan", () => {
  it("starts from the latest scorecard and archives the old plan", async () => {
    const old = seedPlan();
    world.tables.readiness_scorecards.push({ ...card("story_strength", { story_strength: 5, hook_clarity: 20 }), user_id: "u1", talk_id: "t1" });
    const r = await startPlan("t1");
    expect(r.ok).toBe(true);
    expect(activePlans()).toHaveLength(1);
    expect(old.status).toBe("archived");
    expect(activePlans()[0]).toMatchObject({ anchor_dimension: "story_strength", anchor_source: "scorecard", scorecard_id: "sc1", actions_total: 12, actions_done: 0 });
    expect(activePlans()[0].weeks[1].focus).toBe("Hook clarity");
    expect(world.revalidated).toEqual(expect.arrayContaining(["/journey/plan", "/today", "/journey"]));
  });
  it("reads the rules when there is no scorecard, and the member's choice is source member", async () => {
    expect((await startPlan("t1")).ok).toBe(true);
    expect(activePlans()[0]).toMatchObject({ anchor_dimension: "hook_clarity", anchor_source: "workspace", scorecard_id: null });
    expect((await startPlan("t1", "video_presence")).ok).toBe(true);
    expect(activePlans()[0]).toMatchObject({ anchor_dimension: "video_presence", anchor_source: "member" });
    expect(world.tables.stage_plans.filter((p) => p.status === "archived")).toHaveLength(1);
  });
  it("changes nothing when the evidence cannot be read", async () => {
    const old = seedPlan(); world.evidence.mockResolvedValue(null);
    const r = await startPlan("t1");
    expect(r).toMatchObject({ ok: false, message: expect.stringMatching(/could not be read.*Nothing was changed/) });
    expect(old.status).toBe("active"); expect(world.tables.stage_plans).toHaveLength(1);
  });
  it("puts the old plan back when the new one cannot be saved", async () => {
    const old = seedPlan(); world.failOn["stage_plans.insert"] = { message: "boom" };
    const r = await startPlan("t1");
    expect(r).toMatchObject({ ok: false, message: expect.stringContaining("nothing was changed") });
    expect(old.status).toBe("active"); expect(activePlans()).toHaveLength(1);
  });
  it("says so in plain words at the 60 plan limit, and keeps the old plan", async () => {
    const old = seedPlan(); world.failOn["stage_plans.insert"] = { message: "ROW_LIMIT_REACHED" };
    const r = await startPlan("t1");
    expect(r).toMatchObject({ ok: false, code: "ROW_LIMIT_REACHED" });
    expect(old.status).toBe("active");
  });
  it("two quick presses leave exactly one active plan", async () => {
    seedPlan();
    const [a, b] = await Promise.all([startPlan("t1"), startPlan("t1")]);
    expect(activePlans()).toHaveLength(1);
    expect([a.ok, b.ok].filter(Boolean).length).toBeGreaterThanOrEqual(1);
  });
  it("refuses a bad focus, a free member, a signed-out visitor and another member's talk", async () => {
    expect(await startPlan("t1", "nope" as never)).toMatchObject({ ok: false, code: "BAD_INPUT" });
    expect(await startPlan("t1", 4 as never)).toMatchObject({ ok: false, code: "BAD_INPUT" });
    world.access = false;
    expect(await startPlan("t1")).toMatchObject({ ok: false, code: "PLAN_REQUIRED" });
    world.access = true;
    expect(await startPlan("t2")).toMatchObject({ ok: false, code: "NOT_FOUND" });
    world.user = null;
    expect(await startPlan("t1")).toMatchObject({ ok: false, code: "NOT_AUTHENTICATED" });
    expect(world.tables.stage_plans).toHaveLength(0);
  });
});

describe("toggleAction", () => {
  it("ticks, keeps actions_done in step, and is idempotent", async () => {
    const p = seedPlan();
    expect(await toggleAction(p.id, "hook_clarity.1", true)).toMatchObject({ ok: true, data: { done: 1, total: 12 } });
    expect(p.actions_done).toBe(1); expect(p.weeks[0].actions[0].done).toBe(true);
    const stamp = p.updated_at;
    expect(await toggleAction(p.id, "hook_clarity.1", true)).toMatchObject({ ok: true, data: { done: 1 } });
    expect(p.updated_at).toBe(stamp);
    await toggleAction(p.id, "hook_clarity.1", false);
    expect(p.actions_done).toBe(0);
  });
  it("two quick ticks of different boxes both survive", async () => {
    const p = seedPlan();
    const r = await Promise.all([toggleAction(p.id, "hook_clarity.1", true), toggleAction(p.id, "hook_clarity.2", true), toggleAction(p.id, "pitching.1", true)]);
    expect(r.every((x) => x.ok)).toBe(true);
    expect(countDone(p.weeks)).toBe(3); expect(p.actions_done).toBe(3);
  });
  it("refuses an unknown action, an archived plan, another member's plan, a free member and bad input", async () => {
    const p = seedPlan();
    expect(await toggleAction(p.id, "nope.1", true)).toMatchObject({ ok: false, code: "NOT_FOUND" });
    expect(await toggleAction(p.id, "hook_clarity.1", "yes" as never)).toMatchObject({ ok: false, code: "BAD_INPUT" });
    world.access = false;
    expect(await toggleAction(p.id, "hook_clarity.1", true)).toMatchObject({ ok: false, code: "PLAN_REQUIRED" });
    world.access = true;
    const theirs = seedPlan({ talk_id: "t2", user_id: "u2" });
    expect(await toggleAction(theirs.id, "hook_clarity.1", true)).toMatchObject({ ok: false, code: "NOT_FOUND" });
    expect(theirs.actions_done).toBeUndefined();
    p.status = "archived";
    expect(await toggleAction(p.id, "hook_clarity.1", true)).toMatchObject({ ok: false, code: "PLAN_ARCHIVED" });
    expect(countDone(p.weeks)).toBe(0);
  });
  it("tells the member when the save fails", async () => {
    const p = seedPlan(); world.failOn["stage_plans.update"] = { message: "down" };
    expect(await toggleAction(p.id, "hook_clarity.1", true)).toMatchObject({ ok: false, message: expect.stringContaining("not saved") });
  });
});

describe("tailorPlan", () => {
  const output = { where_start: "Start with the hook.", weeks: [{ week: 1, focus: "Hook clarity", actions: [{ id: "hook_clarity.1", text: "Write your idea for your nurses' workshop in 15 words." }, { id: "ghost.1", text: "x" }] }] };
  it("keeps ticks made while it was generating and sets tailored", async () => {
    const p = seedPlan();
    world.generate.mockImplementation(async () => { await toggleAction(p.id, "hook_clarity.2", true); return { ok: true, result: { output, linterRan: true, llmCallId: "l1" } }; });
    const r = await tailorPlan(p.id);
    expect(r.ok).toBe(true);
    expect(p.tailored).toBe(true);
    expect(p.weeks[0].actions[0].text).toContain("nurses");
    expect(p.weeks[0].actions[1].done).toBe(true);
    expect(p.actions_done).toBe(1);
    expect(p.weeks[0].actions[0].href).toBe("/find/idea-lab");
    expect(p.where_start).toBe("Start with the hook.");
  });
  it("never replaces what the member wrote in Where I will start", async () => {
    const p = seedPlan({ where_start: "My own words" });
    world.generate.mockResolvedValue({ ok: true, result: { output, linterRan: true, llmCallId: "l1" } });
    await tailorPlan(p.id);
    expect(p.where_start).toBe("My own words");
  });
  it("passes every prompt variable and a retry token that follows the texts", async () => {
    const p = seedPlan();
    world.generate.mockResolvedValue({ ok: true, result: { output, linterRan: true, llmCallId: "l1" } });
    await tailorPlan(p.id);
    const req = world.generate.mock.calls[0][1];
    expect(world.generate.mock.calls[0][0]).toBe("stage_plan");
    expect(Object.keys(req.vars).sort()).toEqual(["anchor_label", "evidence_json", "scorecard_json", "template_json"]);
    expect(req.vars.anchor_label).toBe("Hook clarity"); expect(req.vars.scorecard_json).toBe("none yet");
    expect(JSON.parse(req.vars.template_json)[0].actions[0]).toEqual({ id: "hook_clarity.1", text: expect.any(String) });
    expect(Object.values(req.vars).join("").length).toBeLessThan(20000);
    const first = req.attempt;
    await tailorPlan(p.id);
    expect(world.generate.mock.calls[1][1].attempt).not.toBe(first);   // the texts changed, so it is a new request
  });
  it("passes a failed generation on and changes nothing", async () => {
    const p = seedPlan(); const before = JSON.stringify(p.weeks);
    world.generate.mockResolvedValue({ ok: false, code: "PREVIEW_READ_ONLY", message: "preview" });
    expect(await tailorPlan(p.id)).toMatchObject({ ok: false, code: "PREVIEW_READ_ONLY", message: "preview" });
    expect(JSON.stringify(p.weeks)).toBe(before); expect(p.tailored).toBe(false);
  });
  it("says the plan was not changed when the save fails, and refuses a free member and an archived plan", async () => {
    const p = seedPlan();
    world.generate.mockResolvedValue({ ok: true, result: { output, linterRan: true, llmCallId: "l1" } });
    world.failOn["stage_plans.update"] = { message: "down" };
    expect(await tailorPlan(p.id)).toMatchObject({ ok: false, message: expect.stringContaining("will not be charged again") });
    world.failOn = {};
    world.access = false;
    expect(await tailorPlan(p.id)).toMatchObject({ ok: false, code: "PLAN_REQUIRED" });
    world.access = true; p.status = "archived";
    expect(await tailorPlan(p.id)).toMatchObject({ ok: false, code: "PLAN_ARCHIVED" });
    expect(world.generate).toHaveBeenCalledTimes(1);
  });
});

describe("saveWhereStart", () => {
  it("saves and records a version with its source", async () => {
    const p = seedPlan();
    expect((await saveWhereStart(p.id, "Start here", "polish")).ok).toBe(true);
    expect(p.where_start).toBe("Start here");
    expect(world.versions[0]).toMatchObject({ fieldKey: "plan.where_start", value: "Start here", source: "polish", talkId: "t1" });
    await saveWhereStart(p.id, "Mine");
    expect(world.versions[1].source).toBe("member");
  });
  it("refuses more than 2000 characters without cutting, and bad input and another member's plan", async () => {
    const p = seedPlan();
    expect(await saveWhereStart(p.id, "x".repeat(2001))).toMatchObject({ ok: false, code: "TEXT_TOO_LONG" });
    expect(p.where_start).toBe("");
    expect((await saveWhereStart(p.id, "x".repeat(2000))).ok).toBe(true);
    expect(await saveWhereStart(p.id, 5 as never)).toMatchObject({ ok: false, code: "BAD_INPUT" });
    expect(await saveWhereStart(p.id, "a", "robot" as never)).toMatchObject({ ok: false, code: "BAD_INPUT" });
    const theirs = seedPlan({ talk_id: "t2", user_id: "u2" });
    expect(await saveWhereStart(theirs.id, "hi")).toMatchObject({ ok: false, code: "NOT_FOUND" });
    expect(theirs.where_start).toBe("");
  });
});

describe("pitch check", () => {
  const row = () => world.tables.workspace_checklists[0];
  it("two quick first ticks both survive the insert race", async () => {
    const r = await Promise.all([savePitchCheck("t1", "one_story", true), savePitchCheck("t1", "read_aloud", true)]);
    expect(r.every((x) => x.ok)).toBe(true);
    expect(world.tables.workspace_checklists).toHaveLength(1);
    expect(row().ticks).toEqual({ one_story: true, read_aloud: true });
  });
  it("merges with the saved row, unticks one item, and ignores a repeat", async () => {
    await savePitchCheck("t1", "one_story", true);
    await Promise.all([savePitchCheck("t1", "theme_read", true), savePitchCheck("t1", "nothing_sold", true), savePitchCheck("t1", "one_story", false)]);
    expect(row().ticks).toEqual({ theme_read: true, nothing_sold: true });
    expect(await savePitchCheck("t1", "theme_read", true)).toMatchObject({ ok: true, data: { runs: 0 } });
  });
  it("reset clears ticks, counts a run and stamps the time", async () => {
    await savePitchCheck("t1", "one_story", true);
    expect(await resetPitchCheck("t1")).toMatchObject({ ok: true, data: { ticks: {}, runs: 1 } });
    expect(row()).toMatchObject({ ticks: {}, runs: 1 }); expect(row().last_reset_at).toBeTruthy();
    await resetPitchCheck("t1");
    expect(row().runs).toBe(2);
  });
  it("refuses an unknown item, a free member and another member's talk", async () => {
    expect(await savePitchCheck("t1", "made_up", true)).toMatchObject({ ok: false, code: "BAD_INPUT" });
    expect(await savePitchCheck("t1", "one_story", "y" as never)).toMatchObject({ ok: false, code: "BAD_INPUT" });
    expect(await savePitchCheck("t2", "one_story", true)).toMatchObject({ ok: false, code: "NOT_FOUND" });
    world.access = false;
    expect(await savePitchCheck("t1", "one_story", true)).toMatchObject({ ok: false, code: "PLAN_REQUIRED" });
    expect(await resetPitchCheck("t1")).toMatchObject({ ok: false, code: "PLAN_REQUIRED" });
    expect(world.tables.workspace_checklists).toHaveLength(0);
  });
});
