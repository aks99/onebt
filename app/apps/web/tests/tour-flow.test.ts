// @vitest-environment jsdom
import React from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { act, fireEvent, screen } from "@testing-library/react";
import { TourProvider } from "@/components/tour/TourProvider";
import { TourTrigger } from "@/components/tour/TourTrigger";
import { browserTourStore, clearMemoryTourStoreForTests, tourKey } from "@/lib/tour/storage";
import type { TourEventName, TourEventProps } from "@/lib/tour/types";
import {
  installMockBrowserEnv,
  installReactGlobal,
  JOURNEY_STATES,
  mockTourRects,
  mountTodayFixture,
  resetTourDom,
  setVisibilityState,
} from "./helpers/tour-dom";

let mockPathname = "/today";
const mockPush = vi.fn();
vi.mock("next/link", async () => (await import("./helpers/tour-mocks")).createNextLinkMock());
vi.mock("next/navigation", () => ({
  useRouter: () => ({ push: mockPush }),
  usePathname: () => mockPathname,
}));
vi.mock("@/app/(app)/today/actions", async () => (await import("./helpers/tour-mocks")).createWeekActionsMock());
vi.mock("@/lib/phase2b-client", async () => (await import("./helpers/tour-mocks")).createCelebrationClientMock());

beforeEach(() => {
  installReactGlobal();
  clearMemoryTourStoreForTests();
  mockPathname = "/today";
  mockPush.mockReset();
  window.history.replaceState(null, "", "/today");
  installMockBrowserEnv();
  setVisibilityState("visible");
  vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout", "requestAnimationFrame", "cancelAnimationFrame"] });
});

afterEach(() => {
  vi.useRealTimers();
  resetTourDom();
});

describe("tour integrated flow", () => {
  it("opens automatically once when onboarded, unseen, visible, and on /today (2B)", () => {
    const track = vi.fn();
    const { unmount } = mountTodayFixture(JOURNEY_STATES.emptyActive, {
      wrapper: (node) =>
        React.createElement(TourProvider, {
          user: { id: "u1", firstName: "Ash" },
          deps: { track, pathname: () => mockPathname },
          children: [React.createElement(TourTrigger, { key: "t", onboardingComplete: true }), node],
        }),
    });

    act(() => {
      vi.advanceTimersByTime(500);
    });
    expect(screen.getByRole("dialog")).toBeTruthy();
    expect(screen.getByText("Welcome, Ash.")).toBeTruthy();

    // Skip writes seen record; remount does not reopen
    act(() => {
      fireEvent.click(screen.getByRole("button", { name: "Skip tour" }));
    });
    expect(screen.queryByRole("dialog")).toBeNull();
    expect(browserTourStore().hasSeen("u1")).toBe(true);
    unmount();

    mountTodayFixture(JOURNEY_STATES.emptyActive, {
      wrapper: (node) =>
        React.createElement(TourProvider, {
          user: { id: "u1", firstName: "Ash" },
          deps: { track, pathname: () => mockPathname },
          children: [React.createElement(TourTrigger, { key: "t", onboardingComplete: true }), node],
        }),
    });
    act(() => {
      vi.advanceTimersByTime(500);
    });
    expect(screen.queryByRole("dialog")).toBeNull();
  });

  it("closes open auto tour on cross-tab storage event with zero analytics/writes", () => {
    const track = vi.fn();
    mountTodayFixture(JOURNEY_STATES.emptyActive, {
      wrapper: (node) =>
        React.createElement(TourProvider, {
          user: { id: "u-tab", firstName: "Ash" },
          deps: { track, pathname: () => mockPathname },
          children: [React.createElement(TourTrigger, { key: "t", onboardingComplete: true }), node],
        }),
    });

    act(() => {
      vi.advanceTimersByTime(500);
    });
    expect(screen.getByRole("dialog")).toBeTruthy();
    track.mockClear();

    act(() => {
      window.dispatchEvent(
        new StorageEvent("storage", {
          key: tourKey("u-tab"),
          newValue: '{"v":1}',
          storageArea: window.localStorage,
        }),
      );
    });
    expect(screen.queryByRole("dialog")).toBeNull();
    expect(track).not.toHaveBeenCalled();
  });

  it("hands off to the exact nextBestAction href, emits tour_completed with dest before navigate, and keeps privacy", () => {
    const cases: Array<[keyof typeof JOURNEY_STATES, string, string]> = [
      ["emptyActive", "/find/idea-lab", "idea_lab"],
      ["candidatesUnlocked", "/find/idea-lab", "idea_lab"],
      ["invitedShortBrief", "/write/brief", "brief"],
      ["applyNoEvents", "/find/events", "events"],
      ["published", "/amplify/launch", "launch"],
      ["beatsDue", "/deliver/drill/read_cover_recite?due=1", "drill"],
      ["openDeadline", "/find/applications/app-42", "applications"],
    ];

    for (const [key, expectedHref, expectedDest] of cases) {
      resetTourDom();
      clearMemoryTourStoreForTests();
      installReactGlobal();
      installMockBrowserEnv();
      setVisibilityState("visible");
      mockPathname = "/today";
      window.history.replaceState(null, "", "/today");

      const events: Array<{ name: TourEventName; props: TourEventProps }> = [];
      const order: string[] = [];
      const navigate = vi.fn((href: string) => {
        order.push(`navigate:${href}`);
      });
      const track = vi.fn((name: TourEventName, props: TourEventProps) => {
        order.push(`track:${name}`);
        events.push({ name, props });
      });

      const { action } = mountTodayFixture(JOURNEY_STATES[key], {
        wrapper: (node) =>
          React.createElement(TourProvider, {
            user: { id: `u-${key}`, firstName: "SENTINEL_NAME" },
            deps: { track, navigate, pathname: () => mockPathname },
            children: [React.createElement(TourTrigger, { key: "t", onboardingComplete: true }), node],
          }),
      });

      act(() => {
        vi.advanceTimersByTime(500);
      });
      act(() => {
        fireEvent.click(screen.getByRole("button", { name: "Show me around" }));
      });
      for (let i = 0; i < 5; i++) {
        act(() => {
          fireEvent.click(screen.getByRole("button", { name: "Next" }));
        });
      }

      // Finish card names exact next action title
      expect(screen.getByText(action.title, { selector: ".obt-tour-next" })).toBeTruthy();

      act(() => {
        fireEvent.click(screen.getByRole("button", { name: "Let's go" }));
      });

      expect(navigate).toHaveBeenCalledTimes(1);
      expect(navigate).toHaveBeenCalledWith(expectedHref);
      const completedIdx = order.indexOf("track:tour_completed");
      const navIdx = order.indexOf(`navigate:${expectedHref}`);
      expect(completedIdx).toBeGreaterThan(-1);
      expect(completedIdx).toBeLessThan(navIdx);

      const completedEvent = events.find((e) => e.name === "tour_completed");
      expect(completedEvent?.props.dest).toBe(expectedDest);

      // Privacy: no event payload contains first name or action title
      const serialized = JSON.stringify(events);
      expect(serialized).not.toContain("SENTINEL_NAME");
      expect(serialized).not.toContain(action.title);
    }
  });

  it("handles readFirstTask returning null safely without calling navigate (Medium #16)", () => {
    const navigate = vi.fn();
    const { unmount } = mountTodayFixture(JOURNEY_STATES.emptyActive, {
      wrapper: (node) =>
        React.createElement(TourProvider, {
          user: { id: "u-null-task", firstName: "Ash" },
          deps: { navigate, readFirstTask: () => null, pathname: () => mockPathname },
          children: [React.createElement(TourTrigger, { key: "t", onboardingComplete: true }), node],
        }),
    });

    act(() => {
      vi.advanceTimersByTime(500);
    });
    act(() => {
      fireEvent.click(screen.getByRole("button", { name: "Show me around" }));
    });
    for (let i = 0; i < 5; i++) {
      act(() => {
        fireEvent.click(screen.getByRole("button", { name: "Next" }));
      });
    }
    act(() => {
      fireEvent.click(screen.getByRole("button", { name: "Let's go" }));
    });
    expect(navigate).not.toHaveBeenCalled();
    expect(screen.queryByRole("dialog")).toBeNull();
    unmount();
  });

  it("shows centered card with data-none when a step target is hidden/absent", () => {
    mountTodayFixture(JOURNEY_STATES.emptyActive, {
      wrapper: (node) =>
        React.createElement(TourProvider, {
          user: { id: "u-center", firstName: "Ash" },
          deps: { pathname: () => mockPathname },
          children: [React.createElement(TourTrigger, { key: "t", onboardingComplete: true }), node],
        }),
    });
    mockTourRects({ journey: null });

    act(() => {
      vi.advanceTimersByTime(500);
    });
    act(() => {
      fireEvent.click(screen.getByRole("button", { name: "Show me around" })); // step 1
    });
    act(() => {
      fireEvent.click(screen.getByRole("button", { name: "Next" })); // step 2
    });
    act(() => {
      fireEvent.click(screen.getByRole("button", { name: "Next" })); // step 3 (journey)
    });
    const hole = document.querySelector(".obt-tour-hole");
    expect(hole?.hasAttribute("data-none")).toBe(true);
  });

  it("defers destination heading focus by one rAF after pathname change (Medium #16)", () => {
    const view = mountTodayFixture(JOURNEY_STATES.emptyActive, {
      wrapper: (node) =>
        React.createElement(TourProvider, {
          user: { id: "u-dest-focus", firstName: "Ash" },
          deps: { pathname: () => mockPathname, navigate: () => { mockPathname = "/find/idea-lab"; } },
          children: [React.createElement(TourTrigger, { key: "t", onboardingComplete: true }), node],
        }),
    });

    act(() => {
      vi.advanceTimersByTime(500);
    });
    act(() => {
      fireEvent.click(screen.getByRole("button", { name: "Show me around" }));
    });
    for (let i = 0; i < 5; i++) {
      act(() => {
        fireEvent.click(screen.getByRole("button", { name: "Next" }));
      });
    }
    act(() => {
      fireEvent.click(screen.getByRole("button", { name: "Let's go" }));
    });

    const heading = document.querySelector<HTMLElement>("main#main h1");
    expect(heading).toBeTruthy();

    view.rerender(
      React.createElement(TourProvider, {
        user: { id: "u-dest-focus", firstName: "Ash" },
        deps: { pathname: () => mockPathname },
        children: React.createElement("main", { id: "main" }, React.createElement("h1", null, "Idea Lab")),
      }),
    );
    act(() => {
      vi.advanceTimersByTime(50);
    });
    const destH1 = document.querySelector<HTMLElement>("main#main h1");
    expect(destH1?.getAttribute("tabindex")).toBe("-1");
    expect(document.activeElement).toBe(destH1);
  });
});
