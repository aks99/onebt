import { describe, expect, it } from "vitest";
import { nextBestAction, type JourneyInput } from "@/lib/journey/recommender";
import { isUrgent, nextWorkspaceAction } from "@/lib/workspace/next";
import { stepByKey } from "@/lib/workspace/steps";
import type { StepKey, WorkspaceFacts } from "@/lib/workspace/types";

const NOW = new Date("2026-11-01T12:00:00Z");
const base: JourneyInput = {
  path: "apply", stage: "apply", ideaCount: 3, ideaLocked: true, dossierChars: 900, trackedEvents: 2, savedEventsActionable: 2,
  applications: [], priorStages: 1, briefChars: 0, briefSaved: false, outlineFinal: false, scriptLocked: false, fitToTime: null,
  beatsMastered: 0, beatsTotal: 0, published: false, launchSteps: 0, weekCompleted: 1, weekTarget: 3, weekPaused: false, now: NOW,
};
const app = (status: string, extra: Record<string, unknown> = {}) => ({ id: "a1", status, eventName: "TEDxWilson Park", ...extra });
const written = { briefChars: 800, briefSaved: true, outlineFinal: true, scriptLocked: true, applications: [app("accepted")] };
const facts = (extra: Partial<WorkspaceFacts> = {}): WorkspaceFacts => ({
  sentences: { promise: true, divergent: true, party: true }, coreStoryTypes: ["origin", "proof", "vision"], avatar: true, pitchPack: true,
  scorecards: 1, latestScorecard: null, visibilityScore: 50, plan: { id: "p", done: 1, total: 12, status: "active" }, whatsNewOpen: 0, skipped: [], ...extra,
});
const bare = (extra: Partial<WorkspaceFacts> = {}) => facts({ sentences: { promise: true, divergent: true, party: true }, coreStoryTypes: [], avatar: false, pitchPack: false, scorecards: 0, visibilityScore: null, plan: null, ...extra });
const st = (input: JourneyInput, f: WorkspaceFacts | null, o?: Parameters<typeof nextWorkspaceAction>[2]) => nextWorkspaceAction(input, f, o);

// The same states the Today hrefs test walks, plus the urgent and published ones.
const STATES: [string, Partial<JourneyInput>][] = [
  ["new member", { ideaCount: 0, ideaLocked: false, dossierChars: 0, trackedEvents: 0 }],
  ["ideas but none locked", { ideaLocked: false }],
  ["no saved events", { trackedEvents: 0, savedEventsActionable: 0 }],
  ["saved event", {}],
  ["application in progress", { applications: [app("drafting")] }],
  ["deadline in three days", { applications: [app("drafting", { deadline: "2026-11-04" })] }],
  ["deadline in eleven days", { applications: [app("drafting", { deadline: "2026-11-12" })] }],
  ["deadline today", { applications: [app("planned", { deadline: "2026-11-01" })] }],
  ["deadline passed", { applications: [app("planned", { deadline: "2026-10-30" })] }],
  ["deadline but no locked idea", { ideaLocked: false, applications: [app("drafting", { deadline: "2026-11-04" })] }],
  ["deadline on a sent application", { applications: [app("applied", { deadline: "2026-11-04" })] }],
  ["follow-up due", { applications: [app("follow_up_due", { appliedAt: "2026-09-01", followUpAt: "2026-10-20", hasPublicForm: true })] }],
  ["follow-up date but no public form", { applications: [app("follow_up_due", { appliedAt: "2026-09-01", followUpAt: "2026-10-20" })] }],
  ["follow-up already sent", { applications: [app("applied", { appliedAt: "2026-09-01", followUpAt: "2026-10-20", hasPublicForm: true, followUpSentAt: "2026-10-21" })] }],
  ["accepted, no brief", { applications: [app("accepted")] }],
  ["brief not saved", { applications: [app("accepted")], briefChars: 700 }],
  ["brief saved", { applications: [app("accepted")], briefChars: 700, briefSaved: true }],
  ["script locked, no timed run", { ...written }],
  ["beats due", { ...written, fitToTime: true, beatsTotal: 5, beatsMastered: 2, beatsDue: 3 }],
  ["beats mastered, none due", { ...written, fitToTime: true, beatsTotal: 5, beatsMastered: 5, beatsDue: 0 }],
  ["beats due but brief not written (not reached)", { applications: [app("accepted")], scriptLocked: true, beatsTotal: 5, beatsDue: 2 }],
  ["beats due on apply path, not accepted", { ...written, applications: [], beatsTotal: 5, beatsDue: 2, fitToTime: true }],
  ["invited, no brief", { path: "invited" }],
  ["invited, beats due", { path: "invited", ...written, applications: [], fitToTime: true, beatsTotal: 4, beatsDue: 1 }],
  ["event soon", { ...written, fitToTime: true, beatsTotal: 5, beatsMastered: 5, eventDate: "2026-11-10" }],
  ["delivered", { ...written, delivered: true }],
  ["published, no launch plan", { published: true }],
  ["published path", { path: "published", published: true, launchSteps: 3 }],
  ["published, all launch done", { published: true, launchSteps: 15, launchTotal: 15 }],
];

describe("facts === null", () => {
  for (const [label, extra] of STATES) {
    it(`returns exactly nextBestAction: ${label}`, () => {
      const input = { ...base, ...extra };
      expect(nextWorkspaceAction(input, null)).toStrictEqual(nextBestAction(input));
      expect(nextWorkspaceAction(input, null, { memberAccess: false })).toStrictEqual(nextBestAction(input));
    });
  }
});

describe("isUrgent agrees with the recommender", () => {
  const urgentTitle = /^(Finish your application for |Send your follow-up to |Drill \d+ beats? due today)/;
  for (const [label, extra] of STATES) {
    it(label, () => {
      const input = { ...base, ...extra };
      expect(isUrgent(input), nextBestAction(input).title).toBe(urgentTitle.test(nextBestAction(input).title));
    });
  }
});

describe("insert rules", () => {
  it("2: a published or delivered talk gets the base answer", () => {
    for (const extra of [{ published: true }, { delivered: true }, { path: "published" as const }]) {
      expect(st({ ...base, ...extra }, bare())).toStrictEqual(nextBestAction({ ...base, ...extra }));
    }
  });
  it("3: a deadline within 10 days, a due follow-up or due beats always wins", () => {
    for (const extra of [
      { applications: [app("drafting", { deadline: "2026-11-11" })] },
      { applications: [app("follow_up_due", { appliedAt: "2026-09-01", followUpAt: "2026-10-20", hasPublicForm: true })] },
      { ...written, fitToTime: true, beatsTotal: 5, beatsMastered: 2, beatsDue: 2 },
    ]) {
      const input = { ...base, ...extra };
      expect(st(input, bare({ sentences: {} }))).toStrictEqual(nextBestAction(input));
    }
  });
  it("a deadline 11 days away does not win", () => {
    const input = { ...base, applications: [app("drafting", { deadline: "2026-11-12" })] };
    expect(st(input, bare({ sentences: {} })).step).toBe("promise");
  });
  it("4: an unlocked idea gets the base answer", () => {
    const input = { ...base, ideaLocked: false };
    expect(st(input, bare({ sentences: {} }))).toStrictEqual(nextBestAction(input));
  });
  it("5: Speaker Promise until all three sentences are done", () => {
    const a = st(base, bare({ sentences: { promise: true, divergent: true } }));
    expect(a).toMatchObject({ step: "promise", href: "/find/promise", minutes: 5, skippable: true });
    expect(a.reason).toMatch(/^because /);
    expect(st(base, bare({ sentences: { promise: true, divergent: true, party: true } })).step).not.toBe("promise");
    expect(st(base, bare({ sentences: {}, skipped: ["promise"] })).step).not.toBe("promise");
  });
  it("6: Story Bank when the base is the brief, under 3 core types, flag on, not skipped", () => {
    const input = { ...base, applications: [app("accepted")] };
    expect(nextBestAction(input).href).toBe("/write/brief");
    const a = st(input, bare({ coreStoryTypes: ["origin", "proof"] }));
    expect(a).toMatchObject({ step: "stories", href: "/write/stories", minutes: 15, skippable: true });
    expect(st(input, bare({ coreStoryTypes: ["origin", "proof", "vision"], pitchPack: true, scorecards: 1, plan: { id: "p", done: 0, total: 12, status: "active" }, visibilityScore: 1 }))).toStrictEqual(nextBestAction(input));
    expect(st(input, bare({ skipped: ["stories"] })).step).toBeUndefined();
    expect(st(input, bare(), { storiesEnabled: false }).step).toBeUndefined();
    expect(st({ ...base, applications: [app("accepted")], briefChars: 700, briefSaved: true }, bare()).step).toBeUndefined();
  });
  it("7: organizer and audience when the base is the target list or applications", () => {
    for (const extra of [{}, { applications: [app("drafting")] }]) {
      const input = { ...base, ...extra };
      expect(nextBestAction(input).href).toMatch(/^\/find\/(targets|applications)/);
      expect(st(input, bare())).toMatchObject({ step: "avatar", href: "/find/avatar", minutes: 3, skippable: true });
    }
    expect(st({ ...base, applications: [app("drafting")] }, bare({ avatar: true })).step).toBe("pitch");
  });
  it("7: reaches an application with an id in its address", () => {
    const input = { ...base, applications: [app("drafting", { deadline: "2026-11-20" })] };
    expect(st(input, bare()).step).toBe("avatar");
  });
  it("8: Pitch Pack after the avatar is done or skipped, and not when it exists or is skipped", () => {
    const input = { ...base };
    expect(st(input, bare({ avatar: true }))).toMatchObject({ step: "pitch", href: "/find/pitch", minutes: 15 });
    expect(st(input, bare({ skipped: ["avatar"] })).step).toBe("pitch");
    expect(st(input, bare({ avatar: true, skipped: ["pitch"] })).step).toBeUndefined();
    expect(st(input, bare({ avatar: true, pitchPack: true, scorecards: 1, plan: { id: "p", done: 0, total: 12, status: "active" }, visibilityScore: 1 }))).toStrictEqual(nextBestAction(input));
  });
  it("9: Scorecard when the Pitch Pack and a tracked event exist", () => {
    const input = { ...base, ...written, fitToTime: true, beatsTotal: 5, beatsMastered: 5 };
    const f = bare({ avatar: true, pitchPack: true });
    expect(st(input, f)).toMatchObject({ step: "scorecard", href: "/journey/scorecard", minutes: 2, skippable: true });
    expect(st({ ...input, trackedEvents: 0 }, f).step).toBeUndefined();
    expect(st(input, { ...f, skipped: ["scorecard"] }).step).toBeUndefined();
  });
  it("10: 30-Day Stage Plan once a scorecard exists", () => {
    const input = { ...base, ...written };
    const f = bare({ avatar: true, pitchPack: true, scorecards: 1 });
    expect(st(input, f)).toMatchObject({ step: "plan30", href: "/journey/plan", minutes: 3 });
    expect(st(input, { ...f, skipped: ["plan30"] }).step).toBeUndefined();
  });
  it("11: Visibility Score once a plan exists", () => {
    const input = { ...base, ...written };
    const f = bare({ avatar: true, pitchPack: true, scorecards: 1, plan: { id: "p", done: 0, total: 12, status: "active" } });
    expect(st(input, f)).toMatchObject({ step: "visibility", href: "/journey/visibility", minutes: 10 });
    expect(st(input, { ...f, visibilityScore: 0 }).step).toBeUndefined();
  });
  it("12: otherwise the base answer, and an inserted step shows once it is skipped", () => {
    const f = facts();
    for (const [, extra] of STATES) expect(st({ ...base, ...extra }, f), JSON.stringify(extra)).toStrictEqual(nextBestAction({ ...base, ...extra }));
  });
  it("keeps the table order when two rules apply", () => {
    expect(st(base, bare({ sentences: {} })).step).toBe("promise");
    expect(st({ ...base, applications: [app("accepted")] }, bare({ sentences: {} })).step).toBe("promise");
  });
  it("only inserted steps are skippable and their hrefs come from the registry", () => {
    const seen = new Set<StepKey>();
    for (const [, extra] of STATES) for (const f of [bare({ sentences: {} }), bare(), bare({ avatar: true }), bare({ avatar: true, pitchPack: true }), bare({ pitchPack: true, scorecards: 1 }), bare({ pitchPack: true, scorecards: 1, plan: { id: "p", done: 0, total: 1, status: "active" } })]) {
      const a = st({ ...base, ...extra }, f);
      if (a.step) { seen.add(a.step); expect(a.skippable).toBe(true); expect(a.href).toBe(stepByKey(a.step).href); }
      else expect(a.skippable).toBeUndefined();
    }
    expect([...seen].sort()).toEqual(["avatar", "pitch", "plan30", "promise", "scorecard", "stories", "visibility"].sort());
  });
});

describe("a free member (memberAccess false)", () => {
  const free = { memberAccess: false };
  it("never gets a members-only step", () => {
    const members = new Set(["promise", "stories", "avatar", "scorecard", "visibility", "plan30"]);
    for (const [, extra] of STATES) for (const f of [bare(), bare({ sentences: {} }), bare({ pitchPack: true, scorecards: 1 }), bare({ pitchPack: true, scorecards: 1, plan: { id: "p", done: 0, total: 1, status: "active" } })]) {
      const a = st({ ...base, ...extra }, f, free);
      expect(members.has(a.step ?? ""), `${JSON.stringify(extra)} -> ${a.step}`).toBe(false);
    }
  });
  it("still gets the Pitch Pack, with the avatar treated as met", () => {
    expect(st(base, bare({ sentences: {} }), free)).toMatchObject({ step: "pitch", skippable: true });
    expect(st(base, bare({ pitchPack: true }), free)).toStrictEqual(nextBestAction(base));
  });
});
