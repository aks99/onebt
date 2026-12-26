// @vitest-environment jsdom
import React from "react";
import { createPortal } from "react-dom";
import { renderToString } from "react-dom/server";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { render, screen } from "@testing-library/react";
import { NextStepCard } from "@/components/dashboard/NextStep";
import { TourCard } from "@/components/tour/TourCard";
import { TourOverlay } from "@/components/tour/TourOverlay";
import { TourProvider } from "@/components/tour/TourProvider";
import { resolveStep } from "@/lib/tour/copy";
import { nextBestAction } from "@/lib/journey/recommender";
import { installReactGlobal, JOURNEY_STATES, resetTourDom } from "./helpers/tour-dom";

vi.mock("next/link", async () => (await import("./helpers/tour-mocks")).createNextLinkMock());
vi.mock("next/navigation", () => ({
  useRouter: () => ({ push: vi.fn() }),
  usePathname: () => "/today",
}));

beforeEach(() => {
  installReactGlobal();
});

afterEach(() => {
  resetTourDom();
});

describe("tour harness spike", () => {
  it("renders TourOverlay and TourCard through createPortal under jsdom", () => {
    const step = resolveStep(0, { firstName: "Ash", nextStep: null });
    const overlay = React.createElement(TourOverlay, {
      step,
      layout: {
        mode: "center",
        reason: "no-target",
        subject: null,
        hole: null,
        card: { placement: "center", top: 100, left: 100, maxWidth: 370, maxHeight: 480 },
      },
      moving: false,
      instant: true,
      onGlideEnd: () => {},
      children: React.createElement(TourCard, {
        step,
        maxWidth: 370,
        maxHeight: 480,
        onPrimary: () => {},
        onBack: () => {},
        onSkip: () => {},
        primaryRef: React.createRef<HTMLButtonElement>(),
        scrollerRef: React.createRef<HTMLDivElement>(),
        liveText: "",
      }),
    });

    render(createPortal(overlay, document.body));
    const dialog = screen.getByRole("dialog");
    expect(dialog.parentElement).toBe(document.body);
    expect(screen.getByText("Welcome, Ash.")).toBeTruthy();
  });

  it("renders zero overlay markup during SSR renderToString", () => {
    const html = renderToString(
      React.createElement(TourProvider, {
        user: { id: "u1", firstName: "Ash" },
        children: React.createElement("div", null, "App content"),
      }),
    );
    expect(html).toContain("App content");
    expect(html).not.toContain('role="dialog"');
    expect(html).not.toContain("obt-tour");
  });

  it("renders NextStepCard with a real nextBestAction href", () => {
    const action = nextBestAction(JOURNEY_STATES.emptyActive);
    render(React.createElement(NextStepCard, { action }));
    const link = document.querySelector<HTMLAnchorElement>('a[data-tour="first-task"]');
    expect(link).toBeTruthy();
    expect(link?.getAttribute("href")).toBe(action.href);
  });

  it("cleanup leaves document.body free of tour nodes", () => {
    resetTourDom();
    expect(document.querySelector(".obt-tour")).toBeNull();
    expect(document.body.classList.contains("touring")).toBe(false);
  });
});
