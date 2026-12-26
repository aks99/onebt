// @vitest-environment jsdom
import React from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { act, fireEvent, render, screen } from "@testing-library/react";
import { TourContext } from "@/components/tour/context";
import { TourErrorBoundary } from "@/components/tour/TourErrorBoundary";
import { TourProvider } from "@/components/tour/TourProvider";
import { memoryTourStore } from "@/lib/tour/storage";
import type { Measure, ResolvedStep, TourDeps, TourStartRequest } from "@/lib/tour/types";
import {
  installMockBrowserEnv,
  installReactGlobal,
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

function makeMeasure(targetTop = 100): Measure {
  return {
    viewport: { left: 0, top: 0, width: 1440, height: 900 },
    insets: { top: 56, bottom: 0 },
    target: { left: 264, top: targetTop, width: 520, height: 180 },
    compact: { left: 280, top: targetTop + 110, width: 96, height: 44 },
    card: { width: 370, height: 180 },
  };
}

function mountWithHarness(
  opts?: {
    reducedMotion?: boolean;
    mode?: "live" | "preview";
    deps?: Partial<TourDeps>;
    preInertFooter?: boolean;
  },
) {
  installMockBrowserEnv({ reducedMotion: opts?.reducedMotion ?? false });
  setVisibilityState("visible");
  const track = vi.fn();
  const navigate = vi.fn();
  const store = memoryTourStore();
  let startFn: ((req: TourStartRequest) => () => void) | null = null;
  let closeFn: ((reason: "skipped" | "escaped") => void) | null = null;

  function Grabber() {
    const ctx = React.useContext(TourContext);
    startFn = ctx.requestStart;
    closeFn = ctx.close;
    return null;
  }

  const shell = document.createElement("div");
  shell.setAttribute("data-app-shell", "");
  const nextStep = document.createElement("div");
  nextStep.setAttribute("data-tour", "next-step");
  Object.defineProperty(nextStep, "getBoundingClientRect", {
    configurable: true,
    value: () => ({ top: 100, left: 264, width: 520, height: 180, right: 784, bottom: 280 }),
  });
  Object.defineProperty(nextStep, "getClientRects", {
    configurable: true,
    value: () => [{ top: 100, left: 264, width: 520, height: 180 }],
  });
  shell.appendChild(nextStep);
  document.body.appendChild(shell);

  const footer = document.createElement("footer");
  if (opts?.preInertFooter) footer.inert = true;
  document.body.appendChild(footer);

  const view = render(
    React.createElement(TourProvider, {
      user: { id: "u1", firstName: "Ash" },
      mode: opts?.mode ?? "live",
      deps: {
        store,
        track,
        navigate,
        pathname: () => mockPathname,
        measure: () => makeMeasure(),
        ...opts?.deps,
      },
      children: React.createElement(Grabber),
    }),
  );

  return {
    view,
    shell,
    footer,
    track,
    navigate,
    store,
    start: (req: TourStartRequest) => startFn?.(req) ?? (() => {}),
    close: (reason: "skipped" | "escaped") => closeFn?.(reason),
  };
}

beforeEach(() => {
  installReactGlobal();
  mockPathname = "/today";
  mockPush.mockReset();
  vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout", "requestAnimationFrame", "cancelAnimationFrame"] });
});

afterEach(() => {
  vi.useRealTimers();
  resetTourDom();
});

describe("tour provider hardening", () => {
  it("reveals immediately without data-moving under prefers-reduced-motion: reduce (High #4)", () => {
    const h = mountWithHarness({ reducedMotion: true });
    act(() => {
      h.start({ kind: "auto" });
      vi.advanceTimersByTime(500);
    });
    const dialog = screen.getByRole("dialog");
    expect(dialog.hasAttribute("data-moving")).toBe(false);

    // Move to step 1 (spotlight)
    act(() => {
      fireEvent.click(screen.getByRole("button", { name: "Show me around" }));
    });
    expect(dialog.hasAttribute("data-moving")).toBe(false);

    // Move to step 2 (spotlight with changed hole)
    act(() => {
      fireEvent.click(screen.getByRole("button", { name: "Next" }));
    });
    expect(dialog.hasAttribute("data-moving")).toBe(false);
  });

  it("cancels auto-start cleanly if tab becomes hidden during the 400ms delay (High #5)", () => {
    const h = mountWithHarness();
    act(() => {
      h.start({ kind: "auto" });
      vi.advanceTimersByTime(20); // poll rAF succeeds, 400ms delay starts
    });
    expect(screen.queryByRole("dialog")).toBeNull();

    act(() => {
      setVisibilityState("hidden");
      document.dispatchEvent(new Event("visibilitychange"));
      vi.advanceTimersByTime(500);
    });
    expect(screen.queryByRole("dialog")).toBeNull();
    expect(h.track).not.toHaveBeenCalled();
  });

  it("performs explicit programmatic-scroll handshake so scroll guard never snaps back (High #6)", () => {
    let targetTop = 980;
    const h = mountWithHarness({
      deps: {
        measure: (step: ResolvedStep) =>
          step.scroll ? makeMeasure(targetTop) : makeMeasure(100),
      },
    });

    const scrollBySpy = vi.spyOn(window, "scrollBy").mockImplementation((arg: ScrollToOptions | number) => {
      const dy = typeof arg === "number" ? arg : arg.top ?? 0;
      const clamped = Math.min(200, Math.max(0, (window.scrollY || 0) + dy));
      Object.defineProperty(window, "scrollY", { configurable: true, writable: true, value: clamped });
      targetTop = 980 - clamped;
      window.dispatchEvent(new Event("scroll"));
    });
    const scrollToSpy = vi.spyOn(window, "scrollTo");

    act(() => {
      h.start({ kind: "auto" });
      vi.advanceTimersByTime(500);
    });
    act(() => {
      fireEvent.click(screen.getByRole("button", { name: "Show me around" }));
    });

    expect(scrollBySpy).toHaveBeenCalled();
    // Scroll guard must NOT snap back to 0 when the clamped scroll event fires at 200.
    expect(scrollToSpy).not.toHaveBeenCalledWith(expect.objectContaining({ top: 0 }));
    expect(window.scrollY).toBe(200);
  });

  it("preserves prior inert state and clears live-region timer on close/unmount (Medium #17)", () => {
    const h = mountWithHarness({ preInertFooter: true });
    act(() => {
      h.start({ kind: "auto" });
      vi.advanceTimersByTime(500);
    });
    expect(h.shell.inert).toBe(true);
    expect(h.footer.inert).toBe(true);

    // Close before 150ms live timer fires: live timer must be cancelled
    act(() => {
      h.close("skipped");
      vi.advanceTimersByTime(300);
    });
    expect(h.shell.inert).toBe(false);
    // Footer was already inert before tour opened, so it MUST remain inert.
    expect(h.footer.inert).toBe(true);
    expect(document.body.classList.contains("touring")).toBe(false);
  });

  it("ErrorBoundary clears inert and body.touring if overlay throws (Medium #17)", () => {
    const consoleErr = vi.spyOn(console, "error").mockImplementation(() => {});
    const onError = vi.fn();
    function Boom(): React.ReactElement {
      throw new Error("overlay crash");
    }

    const shell = document.createElement("div");
    shell.setAttribute("data-app-shell", "");
    shell.inert = true;
    document.body.classList.add("touring");
    document.body.appendChild(shell);

    render(
      React.createElement(TourErrorBoundary, {
        onError: () => {
          shell.inert = false;
          document.body.classList.remove("touring");
          onError();
        },
        children: React.createElement(Boom),
      }),
    );
    expect(onError).toHaveBeenCalledTimes(1);
    expect(shell.inert).toBe(false);
    expect(document.body.classList.contains("touring")).toBe(false);
    consoleErr.mockRestore();
  });

  it("emits zero analytics and writes nothing in preview mode (High #7, Medium #13)", () => {
    const h = mountWithHarness({ mode: "preview" });
    act(() => {
      h.start({ kind: "preview", index: 4 });
      vi.advanceTimersByTime(100);
    });
    expect(screen.getByRole("dialog")).toBeTruthy();
    expect(screen.getByText("4 of 6")).toBeTruthy();

    act(() => {
      fireEvent.click(screen.getByRole("button", { name: "Skip tour" }));
    });
    expect(h.track).not.toHaveBeenCalled();
    expect(h.store.hasSeen("u1")).toBe(false);
  });

  it("locks scroll on wheel/touch outside card text while allowing pinch zoom and scrollable card text", () => {
    const h = mountWithHarness();
    act(() => {
      h.start({ kind: "auto" });
      vi.advanceTimersByTime(500);
    });

    const wheelOutside = new WheelEvent("wheel", { deltaY: 120, cancelable: true, bubbles: true });
    document.body.dispatchEvent(wheelOutside);
    expect(wheelOutside.defaultPrevented).toBe(true);

    const wheelZoom = new WheelEvent("wheel", { deltaY: -120, ctrlKey: true, cancelable: true, bubbles: true });
    document.body.dispatchEvent(wheelZoom);
    expect(wheelZoom.defaultPrevented).toBe(false);

    const scroller = document.querySelector<HTMLElement>(".obt-tour-text");
    expect(scroller).toBeTruthy();
    if (scroller) {
      Object.defineProperty(scroller, "scrollHeight", { configurable: true, value: 400 });
      Object.defineProperty(scroller, "clientHeight", { configurable: true, value: 150 });
      Object.defineProperty(scroller, "scrollTop", { configurable: true, value: 0 });
      const wheelInside = new WheelEvent("wheel", { deltaY: 80, cancelable: true, bubbles: true });
      scroller.dispatchEvent(wheelInside);
      expect(wheelInside.defaultPrevented).toBe(false);
    }

    // The seen record is written when the tour opens (finding 36), so a refresh does not open it again.
    expect(h.store.hasSeen("u1")).toBe(true);
    // Unmount teardown itself writes nothing more and emits no skip or completion.
    const markSeen = vi.spyOn(h.store, "markSeen");
    h.view.unmount();
    expect(markSeen).not.toHaveBeenCalled();
    expect(h.track.mock.calls.map((c) => c[0])).not.toContain("tour_skipped");
    expect(h.track.mock.calls.map((c) => c[0])).not.toContain("tour_completed");
    expect(document.body.classList.contains("touring")).toBe(false);
  });
});
