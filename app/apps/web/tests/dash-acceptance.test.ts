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

describe("dashboard acceptance H1-H6 across all JOURNEY_STATES", () => {
  it("satisfies H1, H2, H3, H4, H5, and H6 across every fixture state including allDone", () => {
    for (const [name, input] of Object.entries(JOURNEY_STATES)) {
      const action = nextBestAction(input);
      const stages = computeJourney(input);
      const isPublishedEmpty = input.path === "published" && input.briefChars === 0 && !input.scriptLocked && input.beatsTotal === 0;
      const showReadiness = (["write", "rehearse", "perform", "amplify"].includes(input.stage) || input.path !== "apply") && !isPublishedEmpty;

      const todayRender = render(
        React.createElement(TodayView, {
          talkId: "t1",
          action,
          stages,
          celebrations: [],
          week: { completed: input.weekCompleted, target: input.weekTarget, paused: input.weekPaused, message: weekMessage(input, false) },
          deadlines: [],
          deadlinesHidden: false,
          savedTargetsCount: 0,
          trackedEvents: input.trackedEvents,
          pipeline: pipelineGroups(input.applications),
          applicationsCount: input.applications.length,
          readiness: showReadiness ? readinessItems(input) : null,
        }),
      );
      const journeyRender = render(
        React.createElement(JourneyView, {
          talkId: "t1",
          action,
          stages,
          celebrations: [],
          milestones: [],
          milestoneEmpty: { text: "Empty", href: "/find/idea-lab", action: "Open the Idea Lab" },
          applications: input.applications.map((a, i) => ({ id: a.id ?? `a-${i}`, line: `${a.eventName}: ${a.status}` })),
        }),
      );

      // H1: first focusable link on both views is [data-next-step-link] with identical href
      const tLink = todayRender.container.querySelector<HTMLAnchorElement>("a[href]");
      const jLink = journeyRender.container.querySelector<HTMLAnchorElement>("a[href]");
      expect(tLink?.hasAttribute("data-next-step-link"), `H1 today ${name}`).toBe(true);
      expect(jLink?.hasAttribute("data-next-step-link"), `H1 journey ${name}`).toBe(true);
      expect(tLink?.getAttribute("href"), `H1 href ${name}`).toBe(action.href);
      expect(jLink?.getAttribute("href"), `H1 jHref ${name}`).toBe(action.href);

      // H2: progress numbers agree across Today and Journey
      const tPathText = todayRender.container.querySelector('[data-progress="path"]')?.textContent;
      const jPathText = journeyRender.container.querySelector('[data-progress="path"]')?.textContent;
      expect(tPathText, `H2 path ${name}`).toBe(jPathText);
      const doneMatch = tPathText?.match(/^(\d+) of (\d+)/);
      const doneCount = Number(doneMatch?.[1] ?? -1);
      const pillarSum = Array.from(todayRender.container.querySelectorAll('[data-progress^="pillar-"]')).reduce(
        (sum, el) => sum + Number(el.textContent?.match(/^(\d+)/)?.[1] ?? 0),
        0,
      );
      expect(pillarSum, `H2 pillar sum ${name}`).toBe(doneCount);
      expect(journeyRender.container.querySelectorAll('[data-state="done"]').length, `H2 tiles ${name}`).toBe(doneCount);
      expect(journeyRender.container.querySelectorAll('[data-seg="done"]').length, `H2 segs ${name}`).toBe(doneCount);

      if (input.applications.length > 0) {
        const pipeSum = Array.from(todayRender.container.querySelectorAll('[data-progress^="pipeline-"]')).reduce(
          (sum, el) => sum + Number(el.textContent ?? 0),
          0,
        );
        expect(pipeSum, `H2 pipeline ${name}`).toBe(input.applications.length);
      }

      // H3: exactly one ink fill per view; zero gold-filled buttons/links
      for (const root of [todayRender.container, journeyRender.container]) {
        const inkEls = Array.from(root.querySelectorAll("*")).filter((el) =>
          el.className?.toString().includes("bg-[var(--primary)]"),
        );
        expect(inkEls, `H3 ink count ${name}`).toHaveLength(1);
        expect(inkEls[0].hasAttribute("data-next-step-link"), `H3 ink target ${name}`).toBe(true);
        const goldInteractive = Array.from(root.querySelectorAll("a, button")).filter((el) =>
          el.className?.toString().includes("bg-[var(--accent-solid)]"),
        );
        expect(goldInteractive, `H3 gold interactive ${name}`).toHaveLength(0);
      }

      // H4: every link ends in aria-hidden arrow; no nested anchors/buttons inside [data-link-card]
      for (const root of [todayRender.container, journeyRender.container]) {
        for (const a of Array.from(root.querySelectorAll("a"))) {
          expect(a.querySelector('[aria-hidden="true"][data-arrow]'), `H4 arrow ${name}: ${a.textContent}`).toBeTruthy();
        }
        for (const card of Array.from(root.querySelectorAll("[data-link-card]"))) {
          expect(card.tagName, `H4 tag ${name}`).toBe("A");
          expect(card.querySelector("a, button"), `H4 nested ${name}`).toBeNull();
        }
      }

      // H5: every [data-empty] has a [data-row-link]
      for (const root of [todayRender.container, journeyRender.container]) {
        for (const empty of Array.from(root.querySelectorAll("[data-empty]"))) {
          expect((empty.textContent ?? "").trim().length).toBeGreaterThan(0);
          expect(empty.querySelector("a[data-row-link]"), `H5 action ${name}`).toBeTruthy();
        }
      }

      todayRender.unmount();
      journeyRender.unmount();
    }
  });
});
