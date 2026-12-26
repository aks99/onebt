// @vitest-environment jsdom
import React from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { act, cleanup, fireEvent, render, screen } from "@testing-library/react";

const mocks = vi.hoisted(() => ({ skipStep: vi.fn(), refresh: vi.fn(), rpc: vi.fn(), loadJourneyState: vi.fn(), flags: [] as string[], talkId: "t1" }));
vi.mock("@/lib/workspace/field-actions", () => ({ skipStep: mocks.skipStep }));
vi.mock("next/navigation", () => ({ useRouter: () => ({ refresh: mocks.refresh }), usePathname: () => "/today", redirect: () => { throw new Error("redirect"); } }));
// React's cache() only memoizes inside a server render. Here it is a per-file map, so the sharing can be tested.
vi.mock("react", async (orig) => {
  const actual = await orig<typeof import("react")>();
  return { ...actual, cache: <A extends unknown[], R>(fn: (...a: A) => R) => { const m = new Map<string, R>(); return (...a: A) => { const k = JSON.stringify(a); if (!m.has(k)) m.set(k, fn(...a)); return m.get(k)!; }; } };
});
vi.mock("@/lib/supabase/server", () => {
  // Any query chain answers with empty rows, except the two the page's workspace part reads.
  const chain = (rows: unknown): unknown => new Proxy(function () {}, {
    get: (_t, k) => k === "then" ? (res: (v: unknown) => unknown) => res({ data: rows, error: null, count: 0 }) : () => chain(rows),
  });
  const sb = {
    from: (t: string) => chain(t === "feature_flags" ? mocks.flags.map((key) => ({ key })) : t === "profiles" ? { display_name: "Ash Rivera", expectation_acknowledged_at: null, ui_mode: "guided" } : []),
    rpc: (fn: string, args: unknown) => fn === "workspace_facts" ? mocks.rpc(args) : Promise.resolve({ data: fn === "is_spark_free" ? false : true, error: null }),
  };
  return { supabaseServer: async () => sb, currentUser: async () => ({ id: "u1" }) };
});
vi.mock("@/lib/talks", () => ({
  currentTalk: async () => ({ id: mocks.talkId, user_id: "u1", path: "apply", stage: "position", slot_minutes: 12, event_date: null, publication: "draft" }),
  loadJourneyState: mocks.loadJourneyState, mondayIso: () => "2027-01-04",
}));
vi.mock("@/lib/roles", () => ({ currentRole: async () => null }));
vi.mock("@/lib/access", () => ({ readPlanState: async () => null }));
vi.mock("@/components/tour", () => ({ TourTrigger: () => null }));

import { TodayView, type TodayViewProps } from "@/components/dashboard/TodayView";
import { NextStepCard } from "@/components/dashboard/NextStep";
import { toWorkspaceView } from "@/lib/workspace/progress";
import { loadWorkspaceView } from "@/lib/workspace/load";
import { computeJourney, nextBestAction, type JourneyInput } from "@/lib/journey/recommender";
import type { WorkspaceFacts, WorkspaceView } from "@/lib/workspace/types";

const h = React.createElement;
const flush = () => act(async () => { for (let i = 0; i < 8; i++) await Promise.resolve(); });
beforeEach(() => { vi.stubGlobal("React", React); mocks.skipStep.mockReset(); mocks.refresh.mockReset(); });
afterEach(() => { cleanup(); vi.unstubAllGlobals(); });

const input: JourneyInput = {
  path: "apply", stage: "apply", ideaCount: 1, ideaLocked: true, dossierChars: 900, trackedEvents: 2, applications: [], priorStages: 0, briefChars: 0, briefSaved: false,
  outlineFinal: false, scriptLocked: false, fitToTime: null, beatsMastered: 0, beatsTotal: 0, published: false, launchSteps: 0, weekCompleted: 0, weekTarget: 3, weekPaused: false,
};
const facts: WorkspaceFacts = { sentences: { promise: true, divergent: true, party: true }, coreStoryTypes: [], avatar: true, pitchPack: false, scorecards: 0, latestScorecard: null, visibilityScore: null, plan: null, whatsNewOpen: 0, skipped: [] };
const view = (over: Partial<WorkspaceView> = {}, memberAccess = true): WorkspaceView => ({ ...toWorkspaceView({ talkId: "t1", input, facts, flags: [], firstName: "Ash", memberAccess }), ...over });
const pitchNext = { step: "pitch" as const, code: "L3", label: "Pitch Pack", title: "Build your Pitch Pack", href: "/find/pitch", minutes: 15, position: 8, skippable: true };
const action = { title: "Build your Pitch Pack", minutes: 15, reason: "because every application form asks for the same answers", href: "/find/pitch" };

function props(over: Partial<TodayViewProps> = {}): TodayViewProps {
  return {
    talkId: "t1", action, stages: computeJourney(input), celebrations: [], week: { completed: 0, target: 3, paused: false, message: "Start small." },
    deadlines: [], deadlinesHidden: false, savedTargetsCount: 0, trackedEvents: 2, pipeline: [], applicationsCount: 0, readiness: null, ...over,
  };
}
const today = (over: Partial<TodayViewProps> = {}) => render(h(TodayView, props(over) as never));
const primaryFills = (c: HTMLElement) => [...c.querySelectorAll("*")].filter((e) => /bg-\[var\(--primary\)\]/.test(e.getAttribute("class") ?? ""));

describe("the resume card", () => {
  it("welcomes the member by first name and says progress is saved", () => {
    const v = view({ next: pitchNext });
    today({ workspace: v });
    expect(screen.getByRole("heading", { level: 2, name: "Welcome back, Ash" })).toBeTruthy();
    expect(screen.getByText(`${v.done} of ${v.total} completed · everything's saved`)).toBeTruthy();
    expect(screen.getByRole("progressbar").getAttribute("aria-valuenow")).toBe(String(v.percent));
  });
  it("says Welcome back alone with no first name", () => {
    today({ workspace: view({ next: pitchNext, firstName: null }) });
    expect(screen.getByRole("heading", { level: 2, name: "Welcome back" })).toBeTruthy();
  });
  it("leaves out the saved claim when Today could not read part of the progress", () => {
    const v = view({ next: pitchNext });
    today({ workspace: v, loadError: true });
    expect(screen.getByText(`${v.done} of ${v.total} completed`)).toBeTruthy();
    expect(screen.queryByText(/everything's saved/)).toBeNull();
  });
  it("links Continue to the same address as the view's next step and the next-step card", () => {
    const v = view({ next: pitchNext });
    today({ workspace: v });
    const cont = screen.getByRole("link", { name: /^Continue: Pitch Pack/ });
    expect(cont.getAttribute("href")).toBe(v.next?.href);
    expect(document.querySelector("[data-next-step-link]")?.getAttribute("href")).toBe(cont.getAttribute("href"));
  });
  it("sits above the next-step card and has exactly one red primary on the page", () => {
    const { container } = today({ workspace: view({ next: pitchNext }) });
    const card = container.querySelector("[data-resume-card]")!;
    const next = container.querySelector("[data-next-step='card']")!;
    expect(card.compareDocumentPosition(next) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
    expect(primaryFills(container)).toHaveLength(1);
  });
  it("says all steps are complete with a link to What's new when nothing is next", () => {
    const v = view({ next: null });
    today({ workspace: v });
    expect(screen.getByText(new RegExp(`All ${v.total} steps are complete\\.`))).toBeTruthy();
    expect(screen.getByRole("link", { name: /What's new/ }).getAttribute("href")).toBe("/journey/whats-new");
  });
});

describe("Today without the workspace", () => {
  it("is byte for byte the same with no prop and with null", () => {
    const a = today(); const html = a.container.innerHTML; cleanup();
    const b = today({ workspace: null });
    expect(b.container.innerHTML).toBe(html);
    expect(html).toContain("Four parts, one talk");
    expect(html).not.toContain("Welcome back");
    expect(html).not.toContain("Not now");
  });
});

describe("the five stage cards", () => {
  it("replace the four parts, with percent in words and steps left", () => {
    const v = view({ next: pitchNext });
    const { container } = today({ workspace: v });
    expect(screen.getByText("Five stages, one talk")).toBeTruthy();
    expect(container.querySelectorAll("[data-pillar]")).toHaveLength(0);
    const cards = container.querySelectorAll("[data-stage]");
    expect(cards).toHaveLength(5);
    expect(cards[0].textContent).toMatch(/^1\. START/);
    for (const [i, st] of v.stages.entries()) expect(cards[i].textContent).toContain(`${st.percent}% done`);
    expect(cards[2].textContent).toMatch(/\d+ steps? left/);
  });
  it("send a member without access to the first unfinished step that is not members-only", () => {
    const v = view({}, false);
    const { container } = today({ workspace: v });
    const build = v.stages.find((s) => s.key === "build")!;
    const open = build.steps.filter((s) => s.state !== "done");
    const expected = open.find((s) => !s.membersOnly) ?? open[0];
    expect(container.querySelector("[data-stage='build']")?.getAttribute("href")).toBe(expected.href);
  });
});

describe("Not now on Today", () => {
  const target = { talkId: "t1", step: "pitch" as const };
  const card = () => render(h(NextStepCard, { action: { ...action, notNow: target } } as never));
  it("is absent without a target", () => {
    render(h(NextStepCard, { action } as never));
    expect(screen.queryByRole("button", { name: "Not now" })).toBeNull();
  });
  it("saves once, then refreshes, even when pressed twice", async () => {
    let done!: (v: unknown) => void;
    mocks.skipStep.mockReturnValue(new Promise((r) => { done = r; }));
    card();
    const b = screen.getByRole("button", { name: "Not now" });
    fireEvent.click(b); fireEvent.click(b);
    expect(mocks.skipStep).toHaveBeenCalledTimes(1);
    expect(mocks.skipStep).toHaveBeenCalledWith("t1", "pitch", true);
    await act(async () => { done({ ok: true }); }); await flush();
    expect(mocks.refresh).toHaveBeenCalledTimes(1);
  });
  it("shows the error in words and does not refresh", async () => {
    mocks.skipStep.mockResolvedValue({ ok: false, code: "SAVE_FAILED", message: "Could not save that. Try again." });
    card();
    fireEvent.click(screen.getByRole("button", { name: "Not now" })); await flush();
    expect(screen.getByText("Could not save that. Try again.")).toBeTruthy();
    expect(mocks.refresh).not.toHaveBeenCalled();
  });
});

// The page itself, with the data layer faked. Every test is its own talk because the mocked cache lasts the whole file.
describe("the Today page", () => {
  const rawFacts = { sentences: { promise: true, divergent: true, party: true }, core_story_types: [], avatar: true, pitch_pack: false, scorecards: 0, latest_scorecard: null, visibility_score: null, plan: null, whats_new_open: 0, skipped: [] };
  async function page(id: string) {
    mocks.talkId = id;
    const { default: TodayPage } = await import("@/app/(app)/today/page");
    const tree = await TodayPage();
    const found: TodayViewProps[] = [];
    const walk = (n: unknown): void => {
      if (!n || typeof n !== "object") return;
      const el = n as { type?: unknown; props?: { children?: unknown } & Record<string, unknown> };
      if (el.type === TodayView) found.push(el.props as unknown as TodayViewProps);
      const c = el.props?.children;
      (Array.isArray(c) ? c : [c]).forEach(walk);
    };
    walk(tree);
    return found[0];
  }
  beforeEach(() => { mocks.flags = ["workspace_v2"]; mocks.rpc.mockReset().mockResolvedValue({ data: rawFacts, error: null }); mocks.loadJourneyState.mockReset().mockResolvedValue({ input, hadError: false }); });

  it("with the switch on, hands over the workspace and the action the view was built from, and reads the facts once with the layout's call", async () => {
    const talk = { id: "tp1", user_id: "u1", path: "apply", stage: "position", slot_minutes: 12, event_date: null, publication: "draft" };
    // The layout's loader first, then the page, as in one request.
    const layoutView = await loadWorkspaceView("u1", talk as never, ["workspace_v2"], "Ash", true);
    const p = await page("tp1");
    expect(mocks.rpc).toHaveBeenCalledTimes(1);
    expect(mocks.loadJourneyState).toHaveBeenCalledTimes(1);
    expect(p.workspace?.next).toEqual(layoutView?.next);
    expect(p.action.href).toBe(p.workspace?.next?.href);
    expect(p.action.title).toBe(p.workspace?.next?.title);
    expect(p.action.reason).toBeTruthy();
    expect(p.workspace?.firstName).toBe("Ash");
  });
  it("with unreadable facts gives today's page and nextBestAction", async () => {
    mocks.rpc.mockResolvedValue({ data: null, error: { message: "no function" } });
    const p = await page("tp2");
    expect(p.workspace).toBeNull();
    expect(p.action).toEqual(nextBestAction(input));
  });
  it("with the switch off gives today's page without reading the facts", async () => {
    mocks.flags = [];
    const p = await page("tp3");
    expect(p.workspace).toBeNull();
    expect(p.action).toEqual(nextBestAction(input));
    expect(mocks.rpc).not.toHaveBeenCalled();
  });
});
