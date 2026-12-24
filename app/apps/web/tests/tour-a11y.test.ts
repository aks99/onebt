// @vitest-environment jsdom
import React from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { act, fireEvent, screen } from "@testing-library/react";
import { TourProvider } from "@/components/tour/TourProvider";
import { TourTrigger } from "@/components/tour/TourTrigger";
import { TOUR_DIALOG_LABEL } from "@/lib/tour/copy";
import { clearMemoryTourStoreForTests } from "@/lib/tour/storage";
import {
  installMockBrowserEnv,
  installReactGlobal,
  JOURNEY_STATES,
  mountTodayFixture,
  resetTourDom,
  setVisibilityState,
} from "./helpers/tour-dom";

vi.mock("next/link", async () => (await import("./helpers/tour-mocks")).createNextLinkMock());
vi.mock("next/navigation", () => ({
  useRouter: () => ({ push: vi.fn() }),
  usePathname: () => "/today",
}));
vi.mock("@/app/(app)/today/actions", async () => (await import("./helpers/tour-mocks")).createWeekActionsMock());
vi.mock("@/lib/phase2b-client", async () => (await import("./helpers/tour-mocks")).createCelebrationClientMock());

beforeEach(() => {
  installReactGlobal();
  clearMemoryTourStoreForTests();
  window.history.replaceState(null, "", "/today");
  installMockBrowserEnv();
  setVisibilityState("visible");
  vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout", "requestAnimationFrame", "cancelAnimationFrame"] });
});

afterEach(() => {
  vi.useRealTimers();
  resetTourDom();
});

describe("tour accessibility", () => {
  it("keeps static dialog name, aria-modal, live region timing, and focus on primary button across all 7 cards", () => {
    mountTodayFixture(JOURNEY_STATES.emptyActive, {
      wrapper: (node) =>
        React.createElement(TourProvider, {
          user: { id: "u-a11y", firstName: "Ash" },
          deps: { pathname: () => "/today" },
          children: [React.createElement(TourTrigger, { key: "t", onboardingComplete: true }), node],
        }),
    });

    act(() => {
      vi.advanceTimersByTime(500);
    });
    const dialog = screen.getByRole("dialog");
    expect(dialog.getAttribute("aria-modal")).toBe("true");
    expect(dialog.getAttribute("aria-label")).toBe(TOUR_DIALOG_LABEL);

    // Live region starts empty, announces welcome text without "Step " after 150ms
    const status = dialog.querySelector('[role="status"]');
    expect(status?.textContent).toBe("");
    act(() => {
      vi.advanceTimersByTime(160);
    });
    expect(status?.textContent).toContain("Welcome, Ash.");
    expect(status?.textContent).not.toContain("Step ");

    // Primary button holds focus on welcome
    expect(document.activeElement).toBe(screen.getByRole("button", { name: "Show me around" }));

    // Step through 1..6 and verify dialog name & primary focus
    act(() => {
      fireEvent.click(screen.getByRole("button", { name: "Show me around" }));
    });
    for (let i = 1; i <= 5; i++) {
      expect(dialog.getAttribute("aria-label")).toBe(TOUR_DIALOG_LABEL);
      expect(document.activeElement).toBe(screen.getByRole("button", { name: "Next" }));
      act(() => {
        vi.advanceTimersByTime(160);
      });
      expect(status?.textContent).toContain(`Step ${i} of 6.`);
      act(() => {
        fireEvent.click(screen.getByRole("button", { name: "Next" }));
      });
    }

    // Finish card has 3 controls (finding 39): Close tour, Back, Let's go. Focus starts on Let's go and Tab wraps.
    const letsGo = screen.getByRole("button", { name: "Let's go" });
    const closeTour = screen.getByRole("button", { name: "Close tour" });
    const back = screen.getByRole("button", { name: "Back" });
    expect(screen.queryByRole("button", { name: "Skip tour" })).toBeNull();
    expect(document.activeElement).toBe(letsGo);
    act(() => {
      fireEvent.keyDown(document, { key: "Tab" });
    });
    expect(document.activeElement).toBe(closeTour);
    act(() => {
      fireEvent.keyDown(document, { key: "Tab" });
    });
    expect(document.activeElement).toBe(back);
    act(() => {
      fireEvent.keyDown(document, { key: "Tab" });
    });
    expect(document.activeElement).toBe(letsGo);
    act(() => {
      fireEvent.keyDown(document, { key: "Tab", shiftKey: true });
    });
    expect(document.activeElement).toBe(back);
  });

  it("traps Tab across 2 controls and 3 controls, and does not close on background click", () => {
    mountTodayFixture(JOURNEY_STATES.emptyActive, {
      wrapper: (node) =>
        React.createElement(TourProvider, {
          user: { id: "u-trap", firstName: "Ash" },
          deps: { pathname: () => "/today" },
          children: [React.createElement(TourTrigger, { key: "t", onboardingComplete: true }), node],
        }),
    });

    act(() => {
      vi.advanceTimersByTime(500);
    });
    const dialog = screen.getByRole("dialog");

    // Clicking background root does not close
    act(() => {
      fireEvent.click(dialog);
    });
    expect(screen.getByRole("dialog")).toBeTruthy();

    // 2 controls on Welcome: Skip tour <-> Show me around
    const skip = screen.getByRole("button", { name: "Skip tour" });
    const start = screen.getByRole("button", { name: "Show me around" });
    expect(document.activeElement).toBe(start);
    act(() => {
      fireEvent.keyDown(document, { key: "Tab" });
    });
    expect(document.activeElement).toBe(skip);
    act(() => {
      fireEvent.keyDown(document, { key: "Tab", shiftKey: true });
    });
    expect(document.activeElement).toBe(start);

    // 3 controls on step 1: Skip tour, Back, Next
    act(() => {
      fireEvent.click(start);
    });
    const back = screen.getByRole("button", { name: "Back" });
    const next = screen.getByRole("button", { name: "Next" });
    expect(document.activeElement).toBe(next);
    act(() => {
      fireEvent.keyDown(document, { key: "Tab", shiftKey: true });
    });
    expect(document.activeElement).toBe(back);

    // Escape closes and restores focus
    act(() => {
      fireEvent.keyDown(document, { key: "Escape" });
    });
    expect(screen.queryByRole("dialog")).toBeNull();
  });
});
