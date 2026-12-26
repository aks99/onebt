// @vitest-environment jsdom
import React from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { render, within } from "@testing-library/react";
import { JourneyView } from "@/components/dashboard/JourneyView";
import { TodayView, type TodayViewProps } from "@/components/dashboard/TodayView";
import { STANDARD_PLAN } from "@/lib/amplify/rules";
import { pipelineGroups } from "@/lib/journey/progress";
import { computeJourney, nextBestAction, weekMessage, type JourneyInput } from "@/lib/journey/recommender";
import { installReactGlobal, JOURNEY_STATES, resetTourDom } from "./helpers/tour-dom";

// Codex integrated audit, Batch C, the Today and Journey screens: findings 55, 56 and 57.

vi.mock("next/link", async () => (await import("./helpers/tour-mocks")).createNextLinkMock());
vi.mock("@/app/(app)/today/actions", async () => (await import("./helpers/tour-mocks")).createWeekActionsMock());
vi.mock("@/lib/phase2b-client", async () => (await import("./helpers/tour-mocks")).createCelebrationClientMock());

beforeEach(() => {
  installReactGlobal();
});

afterEach(() => {
  resetTourDom();
});

function todayProps(input: JourneyInput, over: Partial<TodayViewProps> = {}): TodayViewProps {
  return {
    talkId: "talk-1",
    action: nextBestAction(input),
    stages: computeJourney(input),
    celebrations: [],
    week: { completed: input.weekCompleted, target: input.weekTarget, paused: input.weekPaused, message: weekMessage(input, false) },
    deadlines: [],
    deadlinesHidden: false,
    savedTargetsCount: 0,
    trackedEvents: input.trackedEvents,
    pipeline: pipelineGroups(input.applications),
    applicationsCount: input.applications.length,
    readiness: null,
    ...over,
  };
}

const follows = (a: Element, b: Element) => Boolean(a.compareDocumentPosition(b) & Node.DOCUMENT_POSITION_FOLLOWING);
const classes = (el: Element) => (el.getAttribute("class") ?? "").split(/\s+/);

describe("finding 55: on a phone, This Week and Deadlines come before the Up next previews", () => {
  it("places Up next after Deadlines below the lg breakpoint and above the panels from lg up, never both at once", () => {
    // An early-stage member: three later stages are previewed.
    const { container } = render(React.createElement(TodayView, todayProps(JOURNEY_STATES.emptyActive)));
    const wide = container.querySelector('[data-up-next-slot="wide"]');
    const narrow = container.querySelector('[data-up-next-slot="narrow"]');
    const thisWeek = container.querySelector('[data-tour="this-week"]');
    const deadlines = container.querySelector('[data-panel="deadlines"]');
    const pipeline = container.querySelector('[data-panel="pipeline"]');
    const nextStep = container.querySelector('[data-next-step="card"]');
    if (!wide || !narrow || !thisWeek || !deadlines || !pipeline || !nextStep) throw new Error("a Today section is missing");

    expect(wide.querySelectorAll("[data-up-next]")).toHaveLength(3);
    expect(narrow.querySelectorAll("[data-up-next]")).toHaveLength(3);

    // The phone copy: after the next step, This Week and Deadlines, before Pipeline.
    expect(follows(nextStep, thisWeek)).toBe(true);
    expect(follows(thisWeek, deadlines)).toBe(true);
    expect(follows(deadlines, narrow)).toBe(true);
    expect(follows(narrow, pipeline)).toBe(true);
    expect(classes(narrow)).toContain("lg:hidden");
    expect(classes(narrow)).not.toContain("hidden");

    // The wide copy: above the panels, and display: none until lg.
    expect(follows(wide, thisWeek)).toBe(true);
    expect(classes(wide)).toContain("hidden");
    expect(classes(wide)).toContain("lg:flex");

    // Nothing but the lead section stands between the top of the page and This Week on a phone.
    const before = Array.from(container.querySelectorAll("[data-up-next]")).filter((el) => follows(el, thisWeek));
    expect(before.every((el) => wide.contains(el))).toBe(true);
  });

  it("renders neither copy when there is nothing up next", () => {
    const { container } = render(React.createElement(TodayView, todayProps(JOURNEY_STATES.allDone)));
    expect(container.querySelector("[data-up-next-slot]")).toBeNull();
    expect(container.querySelector("[data-up-next]")).toBeNull();
    expect(container.querySelector('[data-tour="this-week"]')).toBeTruthy();
  });
});

describe("finding 56: a finished Journey does not point at a launch step that is not there", () => {
  it("shows 7 of 7 steps done with an action that is not Do the next launch step", () => {
    const plan = STANDARD_PLAN.map((item) => ({ ...item, done: true }));
    const input: JourneyInput = { ...JOURNEY_STATES.allDone, launchSteps: plan.length, launchTotal: plan.length };
    const { container } = render(
      React.createElement(JourneyView, {
        talkId: "talk-1",
        action: nextBestAction(input),
        stages: computeJourney(input),
        celebrations: [],
        milestones: [],
        milestoneEmpty: { text: "Your talk is already out.", href: "/amplify/launch", action: "Open the launch plan" },
        applications: [],
      }),
    );
    const view = container.querySelector<HTMLElement>('[data-dashboard="journey"]');
    if (!view) throw new Error("the Journey view is missing");
    expect(view.textContent).toContain("7 of 7 steps done");
    const bar = view.querySelector<HTMLElement>('[data-next-step="bar"]');
    if (!bar) throw new Error("the Journey action bar is missing");
    expect(bar.textContent).not.toContain("Do the next launch step");
    expect(within(bar).getByRole("heading", { level: 2 }).textContent).toBe("Look back over your finished launch plan");
    expect(bar.querySelector("a[data-next-step-link]")?.getAttribute("href")).toBe("/amplify/launch");
  });
});

describe("finding 57: a failed saved-targets count is not shown as an empty target list", () => {
  it("links to Saved events, not to Find events, when the count could not be read", () => {
    // Saved targets exist, no applications yet, and the count query failed: the loader passes 0 with the error.
    const { container } = render(
      React.createElement(TodayView, todayProps(JOURNEY_STATES.applyNoEvents, { savedTargetsCount: 0, savedTargetsError: true, loadError: true })),
    );
    const empty = container.querySelector<HTMLElement>('[data-panel="deadlines"] [data-empty]');
    if (!empty) throw new Error("the deadlines empty state is missing");
    expect(empty.querySelector("a")?.getAttribute("href")).toBe("/find/targets");
    expect(empty.querySelector("a")?.textContent).toContain("Open Saved events");
    expect(empty.querySelector('a[href="/find/events"]')).toBeNull();
    expect(empty.textContent).toContain("could not be counted right now");
    expect(empty.textContent).not.toContain("No deadlines to watch yet");
    // It does not claim a number it does not have.
    expect(empty.textContent).not.toMatch(/You have \d+ saved/);
  });

  it("keeps the three ordinary empty states when the count was read", () => {
    const none = render(React.createElement(TodayView, todayProps(JOURNEY_STATES.applyNoEvents, { savedTargetsCount: 0 })));
    expect(none.container.querySelector('[data-panel="deadlines"] [data-empty] a')?.getAttribute("href")).toBe("/find/events");
    none.unmount();

    const saved = render(React.createElement(TodayView, todayProps(JOURNEY_STATES.applyNoEvents, { savedTargetsCount: 2, savedTargetsError: false })));
    const savedEmpty = saved.container.querySelector('[data-panel="deadlines"] [data-empty]');
    expect(savedEmpty?.querySelector("a")?.getAttribute("href")).toBe("/find/targets");
    expect(savedEmpty?.textContent).toContain("You have 2 saved events.");
    saved.unmount();

    const applied = render(React.createElement(TodayView, todayProps(JOURNEY_STATES.openDeadline, { savedTargetsCount: 0 })));
    expect(applied.container.querySelector('[data-panel="deadlines"] [data-empty] a')?.getAttribute("href")).toBe("/find/applications");
  });

  it("still shows real deadlines when the count failed", () => {
    const { container } = render(
      React.createElement(
        TodayView,
        todayProps(JOURNEY_STATES.openDeadline, {
          savedTargetsError: true,
          deadlines: [{ id: "app-42", name: "TEDxWilson Park", deadline: "2026-12-06", deadlineTime: null, timezone: null, timezoneStatus: "unknown", verifiedAt: null }],
        }),
      ),
    );
    const panel = container.querySelector('[data-panel="deadlines"]');
    expect(panel?.querySelector("[data-empty]")).toBeNull();
    expect(panel?.querySelector('a[href="/find/applications/app-42"]')).toBeTruthy();
  });
});
