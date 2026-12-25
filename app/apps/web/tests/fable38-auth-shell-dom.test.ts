// @vitest-environment jsdom
import React from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { cleanup, render, screen, within } from "@testing-library/react";

const mocks = vi.hoisted(() => ({ path: { current: "/find/pitch" } }));
vi.mock("next/link", async () => (await import("./helpers/tour-mocks")).createNextLinkMock());
vi.mock("next/navigation", () => ({ usePathname: () => mocks.path.current }));

import { AppShell } from "@/components/AppShell";
import { UiModeProvider } from "@/components/ui/GuidedHint";

const h = React.createElement;
beforeEach(() => { vi.stubGlobal("React", React); });
afterEach(() => { cleanup(); vi.unstubAllGlobals(); vi.restoreAllMocks(); });

const shell = (path: string, mode: "guided" | "expert" = "expert") => {
  mocks.path.current = path;
  return render(h(UiModeProvider, { mode, children: h(AppShell, { children: "x", featureFlags: ["interview_prep"] }) }));
};

describe("P1-M2: section tabs carry no numbers", () => {
  it("shows plain names in order with the More tools divider, and no digit in any label or aria label", () => {
    shell("/find/pitch");
    const nav = screen.getByRole("navigation", { name: "Section" });
    const labels = within(nav).getAllByRole("listitem").map((li) => li.textContent);
    expect(labels).toEqual(["Idea Lab", "Event Finder", "Saved events", "Pitch Pack", "Applications", "More tools", "Prior stages", "Interview prep", "Speaker one-sheet"]);
    for (const el of nav.querySelectorAll("*")) {
      expect(el.getAttribute("aria-label") ?? "").not.toMatch(/\d/);
      if (el.children.length === 0) expect(el.textContent ?? "").not.toMatch(/^\s*\d+\./);
    }
  });
  it("leaves Step N of 7 as the only step number in Guided mode", () => {
    shell("/find/pitch", "guided");
    const text = document.body.textContent ?? "";
    expect(text).toMatch(/Step \d of 7/);
    expect(text).not.toMatch(/\b[1-5]\. (Idea|Event|Saved|Pitch|Applications|Outline|Script|Memorize|Practice)/);
  });
});

describe("P1-L7: the open tab is brought into view", () => {
  const geometry = (scrollWidth: number, clientWidth: number) => {
    Object.defineProperty(HTMLElement.prototype, "scrollWidth", { configurable: true, get() { return this.tagName === "UL" ? scrollWidth : 0; } });
    Object.defineProperty(HTMLElement.prototype, "clientWidth", { configurable: true, get() { return this.tagName === "UL" ? clientWidth : 0; } });
    Object.defineProperty(HTMLElement.prototype, "offsetLeft", { configurable: true, get() { return this.getAttribute("aria-current") ? 500 : 0; } });
    Object.defineProperty(HTMLElement.prototype, "offsetWidth", { configurable: true, get() { return this.getAttribute("aria-current") ? 100 : 0; } });
  };
  afterEach(() => { for (const k of ["scrollWidth", "clientWidth", "offsetLeft", "offsetWidth"]) delete (HTMLElement.prototype as unknown as Record<string, unknown>)[k]; });

  it("scrolls only the tab row, to centre the open tab, and never the page", () => {
    geometry(900, 360);
    const rowScroll = vi.fn();
    const pageScroll = vi.fn();
    HTMLElement.prototype.scrollTo = rowScroll as never;
    HTMLElement.prototype.scrollIntoView = pageScroll;
    vi.stubGlobal("scrollTo", pageScroll);
    window.matchMedia = ((q: string) => ({ matches: false, media: q, addEventListener() {}, removeEventListener() {} })) as never;
    shell("/find/pitch");
    expect(rowScroll).toHaveBeenCalledWith({ left: 370, behavior: "smooth" });   // 500 - (360 - 100) / 2
    expect(pageScroll).not.toHaveBeenCalled();
  });
  it("does not animate when the visitor prefers reduced motion", () => {
    geometry(900, 360);
    const rowScroll = vi.fn();
    HTMLElement.prototype.scrollTo = rowScroll as never;
    window.matchMedia = ((q: string) => ({ matches: q.includes("reduce"), media: q, addEventListener() {}, removeEventListener() {} })) as never;
    shell("/find/pitch");
    expect(rowScroll).toHaveBeenCalledWith({ left: 370, behavior: "auto" });
  });
  it("moves again when the route changes", () => {
    geometry(900, 360);
    const rowScroll = vi.fn();
    HTMLElement.prototype.scrollTo = rowScroll as never;
    window.matchMedia = ((q: string) => ({ matches: false, media: q, addEventListener() {}, removeEventListener() {} })) as never;
    const view = shell("/find/idea-lab");
    mocks.path.current = "/find/applications";
    view.rerender(h(UiModeProvider, { mode: "expert", children: h(AppShell, { children: "x", featureFlags: [] }) }));
    expect(rowScroll).toHaveBeenCalledTimes(2);
  });
  it("shows an edge fade only on the side that has more tabs, hidden from assistive tech", () => {
    geometry(900, 360);
    HTMLElement.prototype.scrollTo = vi.fn() as never;
    shell("/find/idea-lab");
    const ends = document.querySelectorAll("[data-tabs-fade]");
    expect([...ends].map((e) => e.getAttribute("data-tabs-fade"))).toEqual(["end"]);
    for (const e of ends) expect(e.getAttribute("aria-hidden")).toBe("true");
  });
  it("shows no fade when everything fits", () => {
    geometry(300, 360);
    shell("/find/idea-lab");
    expect(document.querySelectorAll("[data-tabs-fade]").length).toBe(0);
  });
});
