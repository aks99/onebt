// @vitest-environment jsdom
import React, { StrictMode } from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { render } from "@testing-library/react";
import { TourContext } from "@/components/tour/context";
import { parsePreviewStep } from "@/components/tour/TourPreviewControls";
import { TourTrigger } from "@/components/tour/TourTrigger";
import { stripTourParam } from "@/lib/tour/replay-param";
import { installReactGlobal, resetTourDom } from "./helpers/tour-dom";

beforeEach(() => {
  installReactGlobal();
  window.history.replaceState(null, "", "/today");
});

afterEach(() => {
  resetTourDom();
});

describe("tour trigger and replay param", () => {
  it("stripTourParam strips only tour=1 while preserving other params and hash", () => {
    expect(stripTourParam("/today")).toEqual({ found: false, url: "/today" });
    expect(stripTourParam("/today?tour=1&x=2#frag")).toEqual({ found: true, url: "/today?x=2#frag" });
    expect(stripTourParam("/today?tour=0&x=2")).toEqual({ found: false, url: "/today?x=2" });
    expect(stripTourParam("/today?tour=1&tour=1")).toEqual({ found: true, url: "/today" });
    expect(stripTourParam("/today#frag")).toEqual({ found: false, url: "/today#frag" });
  });

  it("requests auto when onboarded and nothing when not onboarded", () => {
    const cancel = vi.fn();
    const requestStart = vi.fn(() => cancel);
    const ctx = { open: false, requestStart, close: vi.fn() };

    const view = render(
      React.createElement(
        TourContext.Provider,
        { value: ctx },
        React.createElement(TourTrigger, { onboardingComplete: false }),
      ),
    );
    expect(requestStart).not.toHaveBeenCalled();

    view.rerender(
      React.createElement(
        TourContext.Provider,
        { value: ctx },
        React.createElement(TourTrigger, { onboardingComplete: true }),
      ),
    );
    expect(requestStart).toHaveBeenCalledWith({ kind: "auto" });

    view.unmount();
    expect(cancel).toHaveBeenCalled();
  });

  it("strips ?tour=1 immediately and blocks replay when onboardingComplete is false even after flipping true (Medium #14)", () => {
    window.history.replaceState(null, "", "/today?tour=1&x=2#frag");
    const replaceSpy = vi.spyOn(window.history, "replaceState");
    const requestStart = vi.fn(() => vi.fn());
    const ctx = { open: false, requestStart, close: vi.fn() };

    const view = render(
      React.createElement(
        TourContext.Provider,
        { value: ctx },
        React.createElement(TourTrigger, { onboardingComplete: false }),
      ),
    );
    expect(replaceSpy).toHaveBeenCalledWith(null, "", "/today?x=2#frag");
    expect(requestStart).not.toHaveBeenCalled();

    // Subsequent refresh flipping onboardingComplete from false -> true must NOT replay
    view.rerender(
      React.createElement(
        TourContext.Provider,
        { value: ctx },
        React.createElement(TourTrigger, { onboardingComplete: true }),
      ),
    );
    expect(requestStart).toHaveBeenCalledTimes(1);
    expect(requestStart).toHaveBeenCalledWith({ kind: "auto" });
  });

  it("preserves replay decision across StrictMode double mount when onboarded", () => {
    window.history.replaceState(null, "", "/today?tour=1");
    const cancels: ReturnType<typeof vi.fn>[] = [];
    const requestStart = vi.fn(() => {
      const c = vi.fn();
      cancels.push(c);
      return c;
    });
    const ctx = { open: false, requestStart, close: vi.fn() };

    render(
      React.createElement(
        StrictMode,
        null,
        React.createElement(
          TourContext.Provider,
          { value: ctx },
          React.createElement(TourTrigger, { onboardingComplete: true }),
        ),
      ),
    );
    expect(requestStart).toHaveBeenLastCalledWith({ kind: "replay" });
    expect(cancels.at(-1)).not.toHaveBeenCalled();
  });

  it("parsePreviewStep validates and clamps preview ?step=N", () => {
    expect(parsePreviewStep("")).toEqual({ open: false, index: 0 });
    expect(parsePreviewStep("?tour=0&step=2")).toEqual({ open: false, index: 0 });
    expect(parsePreviewStep("?tour=1")).toEqual({ open: true, index: 0 });
    expect(parsePreviewStep("?tour=1&step=3")).toEqual({ open: true, index: 3 });
    expect(parsePreviewStep("?tour=1&step=99")).toEqual({ open: true, index: 6 });
    expect(parsePreviewStep("?tour=1&step=-2")).toEqual({ open: true, index: 0 });
    expect(parsePreviewStep("?tour=1&step=abc")).toEqual({ open: true, index: 0 });
  });
});
