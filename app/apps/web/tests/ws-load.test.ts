import { beforeEach, describe, expect, it, vi } from "vitest";

// React's cache() only memoizes inside a server render. Here it is a plain per-"request" map so the sharing can be tested.
const mocks = vi.hoisted(() => ({ loadJourneyState: vi.fn(), rpc: vi.fn() }));
vi.mock("react", async (orig) => {
  const actual = await orig<typeof import("react")>();
  return { ...actual, cache: <A extends unknown[], R>(fn: (...a: A) => R) => { const m = new Map<string, R>(); return (...a: A) => { const k = JSON.stringify(a); if (!m.has(k)) m.set(k, fn(...a)); return m.get(k)!; }; } };
});
vi.mock("@/lib/supabase/server", () => ({ supabaseServer: async () => ({ rpc: mocks.rpc }) }));
vi.mock("@/lib/talks", () => ({ loadJourneyState: mocks.loadJourneyState }));

import { journeyStateFor, loadFacts, loadWorkspace, loadWorkspaceView, parseFacts } from "@/lib/workspace/load";
import type { JourneyInput } from "@/lib/journey/recommender";
import type { Talk } from "@/lib/talks";

const talk = { id: "t1", user_id: "u1", title: null, path: "apply", stage: "position", idea_id: null, slot_minutes: 12, target_wpm: 140, measured_wpm: null, event_id: null, event_date: null, publication: "draft", published_url: null, archived_at: null, created_at: "2026-01-01" } as Talk;
const input: JourneyInput = {
  path: "apply", stage: "position", ideaCount: 0, ideaLocked: false, dossierChars: 0, trackedEvents: 0, applications: [], priorStages: 0, briefChars: 0, briefSaved: false,
  outlineFinal: false, scriptLocked: false, fitToTime: null, beatsMastered: 0, beatsTotal: 0, published: false, launchSteps: 0, weekCompleted: 0, weekTarget: 3, weekPaused: false,
};
const raw = {
  sentences: { promise: true, divergent: false }, core_story_types: ["origin", "origin", "nonsense", "proof"], avatar: true, pitch_pack: false, scorecards: 2,
  latest_scorecard: { id: "s1", overall: 71, lowest: "hook_clarity", created_at: "2026-10-01T00:00:00Z" }, visibility_score: 64,
  plan: { id: "p1", done: 3, total: 12, status: "active" }, whats_new_open: 4, skipped: ["promise", "bogus"],
};
const sbWith = (data: unknown, error: unknown = null) => ({ rpc: vi.fn().mockResolvedValue({ data, error }) }) as never;

beforeEach(() => { mocks.loadJourneyState.mockReset().mockResolvedValue({ input, hadError: false }); mocks.rpc.mockReset().mockResolvedValue({ data: raw, error: null }); });

describe("journeyStateFor", () => {
  it("reads once when the layout and the page ask with different talk objects", async () => {
    const [a, b] = await Promise.all([journeyStateFor("u1", { ...talk }), journeyStateFor("u1", { ...talk })]);
    await journeyStateFor("u1", { ...talk });
    expect(mocks.loadJourneyState).toHaveBeenCalledTimes(1);
    expect(a).toBe(b);
    expect(mocks.loadJourneyState.mock.calls[0][1]).toMatchObject({ id: "t1", path: "apply", slot_minutes: 12 });
  });
  it("reads again for another talk or another state of the same talk", async () => {
    await journeyStateFor("u2", { ...talk, id: "t2" });
    await journeyStateFor("u2", { ...talk, id: "t2", publication: "published" });
    await journeyStateFor("u3", { ...talk, id: "t3" });
    expect(mocks.loadJourneyState).toHaveBeenCalledTimes(3);
  });
});

describe("loadFacts", () => {
  it("turns the snake_case answer into WorkspaceFacts", async () => {
    const sb = sbWith(raw);
    expect(await loadFacts(sb, "t1")).toEqual({
      sentences: { promise: true }, coreStoryTypes: ["origin", "proof"], avatar: true, pitchPack: false, scorecards: 2,
      latestScorecard: { id: "s1", overall: 71, lowest: "hook_clarity", createdAt: "2026-10-01T00:00:00Z" }, visibilityScore: 64,
      plan: { id: "p1", done: 3, total: 12, status: "active" }, whatsNewOpen: 4, skipped: ["promise"],
    });
    expect((sb as unknown as { rpc: ReturnType<typeof vi.fn> }).rpc).toHaveBeenCalledWith("workspace_facts", { p_talk: "t1" });
  });
  it("accepts null scorecard, plan and score", async () => {
    expect(await loadFacts(sbWith({ ...raw, latest_scorecard: null, plan: null, visibility_score: null }), "t1")).toMatchObject({ latestScorecard: null, plan: null, visibilityScore: null });
  });
  it("gives null on an error, on null and on a malformed answer", async () => {
    expect(await loadFacts(sbWith(raw, { message: "boom" }), "t1")).toBeNull();
    expect(await loadFacts(sbWith(null), "t1")).toBeNull();
    for (const bad of ["x", 5, [], {}, { ...raw, sentences: [] }, { ...raw, avatar: "yes" }, { ...raw, scorecards: "2" }, { ...raw, scorecards: -1 }, { ...raw, skipped: "promise" },
      { ...raw, plan: { id: "p", done: 1, total: 2, status: "weird" } }, { ...raw, latest_scorecard: { id: "s" } }, { ...raw, visibility_score: "64" }]) {
      expect(parseFacts(bad), JSON.stringify(bad)).toBeNull();
    }
  });
  it("does not throw when the call itself rejects", async () => {
    expect(await loadFacts({ rpc: vi.fn().mockRejectedValue(new Error("down")) } as never, "t1")).toBeNull();
  });
});

describe("loadWorkspaceView", () => {
  // The facts read is shared inside one request (the mocked cache here lasts the whole file), so each call is its own talk.
  let n = 0;
  const run = () => loadWorkspaceView("u1", { ...talk, id: n++ === 0 ? "t1" : `t1-${n}` }, ["story_extract"], "Ash", true);
  it("builds the view from one facts call and one journey read", async () => {
    const v = await run();
    expect(v).toMatchObject({ talkId: "t1", firstName: "Ash", memberAccess: true, total: 16 });
    expect(mocks.rpc).toHaveBeenCalledTimes(1);
  });
  it("is null when the facts call fails, is empty or is malformed", async () => {
    mocks.rpc.mockResolvedValue({ data: null, error: { message: "no function" } });
    expect(await run()).toBeNull();
    mocks.rpc.mockResolvedValue({ data: null, error: null });
    expect(await run()).toBeNull();
    mocks.rpc.mockResolvedValue({ data: { nope: 1 }, error: null });
    expect(await run()).toBeNull();
  });
  it("is null when the journey read had an error, or threw", async () => {
    mocks.loadJourneyState.mockResolvedValue({ input, hadError: true });
    expect(await loadWorkspaceView("u9", { ...talk, id: "t9" }, [], null, true)).toBeNull();
    mocks.loadJourneyState.mockRejectedValue(new Error("down"));
    expect(await loadWorkspaceView("u8", { ...talk, id: "t8" }, [], null, true)).toBeNull();
  });
});

describe("loadWorkspace and the shared facts read", () => {
  it("gives the view and the action it was built from, and reads the facts once for a layout call and a page call", async () => {
    const a = await loadWorkspace("u1", { ...talk, id: "tw" }, ["story_extract"], "Ash", true);
    const b = await loadWorkspace("u1", { ...talk, id: "tw" }, ["story_extract"], "Ash", true);
    expect(mocks.rpc).toHaveBeenCalledTimes(1);
    expect(a?.action.href).toBe(a?.view.next?.href);
    expect(a?.action.reason).toBeTruthy();
    expect(b?.view).toEqual(a?.view);
  });
  it("is null when the facts are unreadable", async () => {
    mocks.rpc.mockResolvedValue({ data: null, error: { message: "no function" } });
    expect(await loadWorkspace("u1", { ...talk, id: "tx" }, [], null, true)).toBeNull();
  });
});
