// @vitest-environment jsdom
import React from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { render } from "@testing-library/react";
import { JourneyView } from "@/components/dashboard/JourneyView";
import { TodayView } from "@/components/dashboard/TodayView";
import { pipelineGroups, readinessItems } from "@/lib/journey/progress";
import { computeJourney, nextBestAction, weekMessage } from "@/lib/journey/recommender";
import {
  installReactGlobal,
  JOURNEY_STATES,
  resetTourDom,
} from "./helpers/tour-dom";

vi.mock("next/link", async () => (await import("./helpers/tour-mocks")).createNextLinkMock());
vi.mock("@/app/(app)/today/actions", async () => (await import("./helpers/tour-mocks")).createWeekActionsMock());
vi.mock("@/lib/phase2b-client", async () => (await import("./helpers/tour-mocks")).createCelebrationClientMock());

beforeEach(() => {
  installReactGlobal();
});

afterEach(() => {
  resetTourDom();
});

describe("dashboard views", () => {
  it("renders TodayView in correct section order with THIS WEEK anchors", () => {
    const input = JOURNEY_STATES.openDeadline;
    const { container } = render(
      React.createElement(TodayView, {
        talkId: "t1",
        action: nextBestAction(input),
        stages: computeJourney(input),
        celebrations: [{ key: "idea_locked", title: "Idea locked", body: "Great.", href: "/find/idea-lab", cta: "Open" }],
        week: { completed: 1, target: 2, paused: false, message: weekMessage(input, false) },
        deadlines: [],
        deadlinesHidden: false,
        savedTargetsCount: 0,
        trackedEvents: input.trackedEvents,
        pipeline: pipelineGroups(input.applications),
        applicationsCount: input.applications.length,
        readiness: null,
      }),
    );

    const nextStep = container.querySelector('[data-next-step="card"]');
    const pathStrip = container.querySelector("[data-path-strip]");
    const banner = container.querySelector('section[aria-label="Milestones"]');
    expect(nextStep && pathStrip && banner).toBeTruthy();
    if (nextStep && pathStrip && banner) {
      expect(nextStep.compareDocumentPosition(pathStrip) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
      expect(pathStrip.compareDocumentPosition(banner) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
    }
    expect(container.querySelector('[data-tour="this-week"]')).toBeTruthy();
    expect(container.querySelector('[data-tour="this-week-title"]')).toBeTruthy();
    expect(container.querySelector('[data-panel="readiness"]')).toBeNull();
  });

  it("shows accurate DEADLINES empty state based on savedTargetsCount vs applicationsCount (Medium #10)", () => {
    const input = JOURNEY_STATES.openDeadline;
    const { container: c1, unmount: u1 } = render(
      React.createElement(TodayView, {
        talkId: "t1",
        action: nextBestAction(input),
        stages: computeJourney(input),
        celebrations: [],
        week: { completed: 1, target: 2, paused: false, message: "1 of 2" },
        deadlines: [],
        deadlinesHidden: false,
        savedTargetsCount: 0,
        trackedEvents: 2,
        pipeline: pipelineGroups(input.applications),
        applicationsCount: input.applications.length,
        readiness: null,
      }),
    );
    const empty1 = c1.querySelector('[data-panel="deadlines"] [data-empty]');
    expect(empty1?.textContent).toContain("Open Applications");
    expect(empty1?.textContent).not.toContain("Open Saved events");
    u1();

    const { container: c2 } = render(
      React.createElement(TodayView, {
        talkId: "t1",
        action: nextBestAction(input),
        stages: computeJourney(input),
        celebrations: [],
        week: { completed: 1, target: 2, paused: false, message: "1 of 2" },
        deadlines: [],
        deadlinesHidden: false,
        savedTargetsCount: 3,
        trackedEvents: 3,
        pipeline: pipelineGroups(input.applications),
        applicationsCount: input.applications.length,
        readiness: null,
      }),
    );
    const empty2 = c2.querySelector('[data-panel="deadlines"] [data-empty]');
    expect(empty2?.textContent).toContain("3 saved events");
    expect(empty2?.textContent).toContain("Open Saved events");
  });

  it("agrees between PathMeter and StageTiles when all stages are done (High #9)", () => {
    const input = JOURNEY_STATES.allDone;
    const stages = computeJourney(input);
    const { container } = render(
      React.createElement(JourneyView, {
        talkId: "t1",
        action: nextBestAction(input),
        stages,
        celebrations: [],
        milestones: [],
        milestoneEmpty: { text: "Your talk is already out.", href: "/amplify/launch", action: "Open the launch plan" },
        applications: [],
      }),
    );
    expect(container.querySelectorAll('[data-seg="done"]')).toHaveLength(7);
    expect(container.querySelectorAll('[data-seg="here"]')).toHaveLength(0);
    expect(container.querySelectorAll('[aria-current="step"]')).toHaveLength(0);
    expect(container.textContent).not.toMatch(/you are here/i);
  });

  it("keeps completed Readiness rows and Journey Application rows clickable (UX #6)", () => {
    const input = JOURNEY_STATES.beatsDue;
    const { container: todayEl, unmount } = render(
      React.createElement(TodayView, {
        talkId: "t1",
        action: nextBestAction(input),
        stages: computeJourney(input),
        celebrations: [],
        week: { completed: 2, target: 3, paused: false, message: "2 of 3" },
        deadlines: [],
        deadlinesHidden: false,
        savedTargetsCount: 0,
        trackedEvents: 0,
        pipeline: [],
        applicationsCount: 0,
        readiness: readinessItems(input),
      }),
    );
    const doneReady = todayEl.querySelectorAll('[data-ready="yes"] a[data-row-link]');
    expect(doneReady.length).toBeGreaterThanOrEqual(3); // brief, outline, script are done
    unmount();

    const { container: journeyEl } = render(
      React.createElement(JourneyView, {
        talkId: "t1",
        action: nextBestAction(JOURNEY_STATES.openDeadline),
        stages: computeJourney(JOURNEY_STATES.openDeadline),
        celebrations: [],
        milestones: [],
        milestoneEmpty: { text: "Empty", href: "/find/idea-lab", action: "Open the Idea Lab" },
        applications: [{ id: "app-42", line: "TEDxWilson Park: drafting" }],
      }),
    );
    const appLink = journeyEl.querySelector<HTMLAnchorElement>('[data-panel="applications"] a[href="/find/applications/app-42"]');
    expect(appLink).toBeTruthy();
  });
});
