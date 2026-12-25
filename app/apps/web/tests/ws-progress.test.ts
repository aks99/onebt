import { describe, expect, it } from "vitest";
import { computeJourney, type JourneyInput } from "@/lib/journey/recommender";
import { computeProgress, isAuto, stepFraction, toWorkspaceView } from "@/lib/workspace/progress";
import { STEPS, stepByKey } from "@/lib/workspace/steps";
import type { WorkspaceFacts } from "@/lib/workspace/types";

const NOW = new Date("2026-11-01T12:00:00Z");
const empty: JourneyInput = {
  path: "apply", stage: "position", ideaCount: 0, ideaLocked: false, dossierChars: 0, trackedEvents: 0, applications: [], priorStages: 0,
  briefChars: 0, briefSaved: false, outlineFinal: false, scriptLocked: false, fitToTime: null, beatsMastered: 0, beatsTotal: 0,
  published: false, launchSteps: 0, weekCompleted: 0, weekTarget: 3, weekPaused: false, now: NOW,
};
const noFacts: WorkspaceFacts = { sentences: {}, coreStoryTypes: [], avatar: false, pitchPack: false, scorecards: 0, latestScorecard: null, visibilityScore: null, plan: null, whatsNewOpen: 0, skipped: [] };
const allFacts: WorkspaceFacts = {
  sentences: { promise: true, divergent: true, party: true }, coreStoryTypes: ["origin", "turning_point", "proof", "failure_lesson", "audience_win", "contrarian", "vision"],
  avatar: true, pitchPack: true, scorecards: 1, latestScorecard: null, visibilityScore: 60, plan: { id: "p", done: 12, total: 12, status: "active" }, whatsNewOpen: 0, skipped: [],
};
const doneInput: JourneyInput = {
  ...empty, stage: "amplify", ideaCount: 1, ideaLocked: true, trackedEvents: 2, applications: [{ id: "a1", status: "accepted", eventName: "E" }], briefChars: 900, briefSaved: true,
  outlineFinal: true, scriptLocked: true, fitToTime: true, beatsMastered: 5, beatsTotal: 5, published: true, launchSteps: 5,
};
const FLAGS = ["story_extract"];
const frac = (key: string, input: JourneyInput, facts: WorkspaceFacts | null = noFacts) => stepFraction(stepByKey(key as never), input, computeJourney(input), facts);
const view = (input: JourneyInput, facts = noFacts, flags = FLAGS, memberAccess = true) => toWorkspaceView({ talkId: "t1", input, facts, flags, firstName: "Ash", memberAccess });
const row = (v: ReturnType<typeof view>, key: string) => v.stages.flatMap((s) => s.steps).find((s) => s.key === key)!;

describe("stepFraction", () => {
  it("scores the idea: locked, candidates, notes", () => {
    expect(frac("idea", { ...empty, ideaLocked: true })).toBe(1);
    expect(frac("idea", { ...empty, ideaCount: 2 })).toBe(0.5);
    expect(frac("idea", { ...empty, dossierChars: 300 })).toBe(0.25);
    expect(frac("idea", { ...empty, dossierChars: 299 })).toBe(0);
  });
  it("counts the brief at 0.9 of the way until it is saved at 500", () => {
    expect(frac("brief", { ...empty, briefChars: 250 })).toBeCloseTo(0.45);
    expect(frac("brief", { ...empty, briefChars: 800, briefSaved: false })).toBeCloseTo(0.9);
    expect(frac("brief", { ...empty, briefChars: 500, briefSaved: true })).toBe(1);
  });
  it("scores promise, stories, beats, timer and applications", () => {
    expect(frac("promise", empty, { ...noFacts, sentences: { promise: true, party: true, hook: true } })).toBeCloseTo(2 / 3);
    expect(frac("stories", empty, { ...noFacts, coreStoryTypes: ["origin", "origin", "proof"] })).toBeCloseTo(2 / 7);
    expect(frac("memorize", { ...empty, beatsMastered: 3, beatsTotal: 4 })).toBe(0.75);
    expect(frac("timer", { ...empty, fitToTime: false })).toBe(0.5);
    expect(frac("timer", { ...empty, fitToTime: true })).toBe(1);
    expect(frac("applications", { ...empty, applications: [{ status: "drafting", eventName: "E" }] })).toBe(0.5);
    expect(frac("applications", { ...empty, applications: [{ status: "drafting", eventName: "E" }, { status: "applied", eventName: "F" }] })).toBe(1);
  });
  it("guards 0 of 0 and out-of-range values", () => {
    expect(frac("memorize", { ...empty, beatsMastered: 0, beatsTotal: 0 })).toBe(0);
    expect(frac("memorize", { ...empty, beatsMastered: 9, beatsTotal: 4 })).toBe(1);
    expect(frac("plan30", empty, { ...noFacts, plan: { id: "p", done: 0, total: 0, status: "active" } })).toBe(0);
    expect(frac("plan30", empty, { ...noFacts, plan: { id: "p", done: 5, total: 4, status: "active" } })).toBe(1);
    expect(frac("launch", { ...empty, published: true, launchSteps: 20 })).toBe(1);
    expect(frac("launch", { ...empty, published: false, launchSteps: 3 })).toBe(0);
    expect(frac("launch", { ...empty, published: true, launchSteps: 2 })).toBe(0.4);
  });
  it("reads the new steps as 0 without facts", () => {
    for (const k of ["promise", "stories", "avatar", "pitch", "scorecard", "visibility", "plan30"]) expect(frac(k, empty, null)).toBe(0);
  });
});

describe("auto steps by path", () => {
  const autoKeys = (path: JourneyInput["path"]) => STEPS.filter((s) => s.counted && isAuto(s, path)).map((s) => s.key);
  it("published: everything except launch", () => {
    expect(autoKeys("published")).toHaveLength(15);
    expect(autoKeys("published")).not.toContain("launch");
  });
  it("invited: events, avatar, pitch and applications", () => {
    expect(autoKeys("invited").sort()).toEqual(["applications", "avatar", "events", "pitch"]);
  });
  it("apply: nothing, even once the talk is published", () => {
    expect(autoKeys("apply")).toEqual([]);
    const v = view({ ...empty, published: true, ideaLocked: true });
    expect(v.stages.flatMap((s) => s.steps).some((s) => s.auto)).toBe(false);
    expect(row(v, "outline").state).toBe("todo");
  });
});

describe("the view", () => {
  it("is empty for a new member", () => {
    const v = view(empty);
    expect(v).toMatchObject({ done: 0, total: 16, percent: 0, talkId: "t1", firstName: "Ash", memberAccess: true });
    expect(v.next).toMatchObject({ position: 1, step: "idea", code: "S1", skippable: false });
    expect(v.stages.map((s) => s.percent)).toEqual([0, 0, 0, 0, 0]);
    expect(v.stages.flatMap((s) => s.steps).filter((s) => s.isNext).map((s) => s.key)).toEqual(["idea"]);
  });
  it("shows a mid apply path with partial rows", () => {
    const input = { ...empty, ideaCount: 1, ideaLocked: true, trackedEvents: 1, briefChars: 250, applications: [{ status: "drafting", eventName: "E" }] };
    const v = view(input);
    expect(row(v, "idea")).toMatchObject({ state: "done", percent: 100 });
    expect(row(v, "events").state).toBe("done");
    expect(row(v, "brief")).toMatchObject({ state: "partial", percent: 45 });
    expect(row(v, "applications")).toMatchObject({ state: "partial", percent: 50 });
    expect(v.done).toBe(2);
    expect(v.percent).toBe(Math.floor(200 / 16));
    expect(v.next?.position).toBe(3);
  });
  it("rounds a partial to 1..99", () => {
    expect(row(view({ ...empty, briefChars: 1 }), "brief").percent).toBe(1);
    expect(row(view({ ...empty, briefChars: 800 }), "brief").percent).toBe(90);
  });
  it("marks auto steps done on the invited path", () => {
    const v = view({ ...empty, path: "invited", ideaLocked: true });
    for (const k of ["events", "avatar", "pitch", "applications"]) expect(row(v, k), k).toMatchObject({ state: "done", auto: true, percent: 100 });
    expect(row(v, "outline").auto).toBe(false);
    expect(v.done).toBe(5);
  });
  it("on the published path finishes everything but launch", () => {
    const v = view({ ...empty, path: "published", published: true, launchSteps: 2 });
    expect(v.done).toBe(15);
    expect(v.percent).toBe(Math.floor((100 * 15) / 16));
    expect(row(v, "launch")).toMatchObject({ state: "partial", percent: 40, auto: false });
    expect(v.next).toMatchObject({ position: 16, step: "launch" });
  });
  it("reaches 100 and no next step only when every counted step is done", () => {
    const v = view(doneInput, allFacts);
    expect(v).toMatchObject({ done: 16, total: 16, percent: 100, next: null });
    expect(v.stages.map((s) => s.percent)).toEqual([100, 100, 100, 100, 100]);
    expect(v.stages.flatMap((s) => s.steps).some((s) => s.isNext)).toBe(false);
    const almost = view(doneInput, { ...allFacts, visibilityScore: null });
    expect(almost.percent).toBe(93);
    expect(almost.next).not.toBeNull();
  });
  it("drops stories from the total when its flag is off", () => {
    const v = view(empty, noFacts, []);
    expect(v.total).toBe(15);
    expect(v.stages.flatMap((s) => s.steps).some((s) => s.key === "stories")).toBe(false);
    expect(computeProgress(empty, computeJourney(empty), noFacts, FLAGS).total).toBe(16);
  });
  it("carries the What's new badge only when above zero", () => {
    expect(row(view(empty, { ...noFacts, whatsNewOpen: 3 }), "whats_new").badge).toBe(3);
    expect("badge" in row(view(empty), "whats_new")).toBe(false);
    expect(row(view(empty), "whats_new")).toMatchObject({ state: "todo", membersOnly: true });
  });
  it("labels the next row from an inserted step, and keeps position within the total", () => {
    const v = view({ ...empty, ideaLocked: true, trackedEvents: 1 });
    expect(v.next).toMatchObject({ step: "promise", code: "S2", skippable: true });
    expect(row(v, "promise").isNext).toBe(true);
    expect(view(doneInput, { ...allFacts, plan: null }).next!.position).toBeLessThanOrEqual(16);
  });
  it("sends a free member past the members-only steps", () => {
    const v = view({ ...empty, ideaLocked: true, trackedEvents: 1 }, noFacts, FLAGS, false);
    expect(v.memberAccess).toBe(false);
    expect(v.next).toMatchObject({ step: "pitch", skippable: true });   // the Pitch Pack is not members-only
  });
});
