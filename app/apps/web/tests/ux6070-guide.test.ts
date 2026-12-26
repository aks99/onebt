// @vitest-environment jsdom
import React from "react";
import { readdirSync, readFileSync, statSync } from "node:fs";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { cleanup, render, screen, within } from "@testing-library/react";

const mocks = vi.hoisted(() => ({ path: { current: "/write/brief" } }));
vi.mock("next/link", async () => (await import("./helpers/tour-mocks")).createNextLinkMock());
vi.mock("next/navigation", () => ({ usePathname: () => mocks.path.current }));

import { AppShell } from "@/components/AppShell";
import { GuideBar } from "@/components/guide/GuideBar";
import { UiModeProvider } from "@/components/ui/GuidedHint";
import { guideFor } from "@/lib/journey/guide";
import { STAGE_HREF, STAGE_PLAIN } from "@/lib/journey/progress";
import { DEFERRED_PATHS } from "@/lib/routes/deferred";

// B2, the guide bar: every member screen says which of the 7 steps it belongs to and what comes next.

const h = React.createElement;
beforeEach(() => { vi.stubGlobal("React", React); });
afterEach(() => { cleanup(); vi.unstubAllGlobals(); });

describe("guideFor", () => {
  // address, step, screen, next address (null: none), extra tool
  const ROWS: [string, number, string, string | null, boolean?][] = [
    ["/find/idea-lab", 1, "Idea Lab", "/find/events"], ["/find/idea-lab/interview", 1, "Idea Interview", "/find/idea-lab"], ["/find/idea-lab/abc", 1, "Your idea", "/find/idea-lab"],
    ["/find/events", 2, "Event Finder", "/find/targets"], ["/find/events/abc", 2, "Event details", "/find/targets"], ["/find/targets", 2, "Saved events", "/find/pitch"],
    ["/find/pitch", 3, "Pitch Pack", "/find/applications"], ["/find/applications", 3, "Applications", "/write/brief"], ["/find/applications/abc", 3, "Your application", "/find/applications"],
    ["/find/prior-stages", 3, "Prior stages", "/find/applications", true], ["/find/interview-prep", 3, "Interview prep", "/find/applications", true], ["/find/research", 3, "Organizer research", "/find/applications", true],
    ["/find/one-sheet", 3, "Speaker one-sheet", "/find/applications", true], ["/find/stage-ladder", 3, "Stage ladder", "/find/applications", true],
    ["/write/brief", 4, "Idea Brief", "/write/outline"], ["/write/outline", 4, "Outline", "/write/script"], ["/write/script", 4, "Script Studio", "/deliver/memorize"],
    ["/write/factcheck", 4, "Fact-check", "/write/script", true], ["/write/slides", 4, "Slides & Redact", "/write/script", true], ["/write/stories", 4, "Story bank", "/write/script", true], ["/write/titles", 4, "Titles and catchphrase", "/write/script", true],
    ["/deliver/memorize", 5, "Memorize", "/deliver/timer"], ["/deliver/drill/read_cover_recite", 5, "Drill", "/deliver/memorize"], ["/deliver/timer", 5, "Practice timer", "/amplify/launch"],
    ["/amplify/launch", 7, "Launch plan", null], ["/amplify/clips", 7, "Clips & Quotes", "/amplify/launch", true], ["/amplify/press-kit", 7, "Press kit", "/amplify/launch", true],
    ["/amplify/pitches", 7, "Pitches", "/amplify/launch", true], ["/amplify/stats", 7, "Stats & Outcomes", "/amplify/launch", true],
  ];
  it.each(ROWS)("%s is step %i, %s", (path, step, screenName, next, extra) => {
    expect(guideFor(path)).toMatchObject({ step: { number: step }, screen: screenName, extra: !!extra, back: true });
    expect(guideFor(path)?.next?.href ?? null).toBe(next);
    expect(guideFor(`${path}/`)).toEqual(guideFor(path));
  });
  it("the last step says so, and screens beside the path have no step", () => {
    expect(guideFor("/amplify/launch")?.note).toBe("This is the last step.");
    expect(guideFor("/today")).toEqual({ step: null, screen: "Today", extra: false, next: null, note: "Your next step is at the top of this page.", back: false });
    for (const [p, name] of [["/journey", "Journey"], ["/journey/checklist", "My checklist"], ["/me/plan", "My account"], ["/reviews", "Human reviews"]]) expect(guideFor(p)).toMatchObject({ step: null, screen: name, next: null, back: true });
  });
  it("staff screens, printables, parked and unknown addresses have no guide", () => {
    for (const p of ["/admin", "/admin/members", "/curate", "/help", "/", "/deliver/print/beat-map", "/find", "/find/idea-lab/a/b", "/write/brief/x", ...[...DEFERRED_PATHS].map((d) => `/${d}`)]) expect(guideFor(p), p).toBeNull();
  });
  it("agrees with the step addresses used on Today and Journey", () => {
    // P1-L1: the timed run is part of step 5 (Learn it), so Give the talk, whose tile also opens the timer, is not asked to match.
    Object.entries(STAGE_HREF).filter(([stage]) => stage !== "perform").forEach(([stage, href]) => expect(guideFor(href)?.step).toEqual({ number: Object.keys(STAGE_HREF).indexOf(stage) + 1, stage, plain: STAGE_PLAIN[stage as keyof typeof STAGE_PLAIN] }));
  });
  it("every screen in the navigation has a guide, named as the navigation names it", () => {
    const shell = readFileSync(join(process.cwd(), "components/AppShell.tsx"), "utf8");
    const sub = [...shell.slice(shell.indexOf("const SUB"), shell.indexOf("const RAIL_ACTIVE")).matchAll(/href: "([^"]+)", label: "([^"]+)"/g)];
    expect(sub.length).toBe(24);
    for (const [, href, label] of sub) expect(guideFor(href)?.screen, href).toBe(label);
  });
  it("no member page is missing from the table", () => {
    const base = join(process.cwd(), "app/(app)"); const routes: string[] = [];
    const walk = (dir: string, at: string) => { for (const n of readdirSync(dir)) { const p = join(dir, n); if (statSync(p).isDirectory()) walk(p, `${at}/${n.startsWith("[") ? "x" : n}`); else if (n === "page.tsx") routes.push(at); } };
    walk(base, "");
    const member = routes.filter((r) => !/^\/(admin|curate|x|deliver\/print)(\/|$)/.test(r));
    expect(member.length).toBeGreaterThan(25);
    for (const r of member) expect(guideFor(r), r).not.toBeNull();
  });
});

describe("the bar on the screen", () => {
  it("Idea Brief: the step, the screen, the next screen and the way back", () => {
    render(h(GuideBar, { path: "/write/brief" }));
    const bar = within(screen.getByRole("navigation", { name: "Where you are" }));
    expect(bar.getByText("Step 4 of 7: Write your talk")).toBeTruthy();
    expect(document.querySelector('[data-guide="here"]')?.textContent).toBe("You are on: Idea Brief");
    expect(bar.getByRole("link", { name: "Next: Outline" }).getAttribute("href")).toBe("/write/outline");
    expect(bar.getByRole("link", { name: "Back to Today" }).getAttribute("href")).toBe("/today");
  });
  it("shows in Guided mode, not in Expert mode, and not for staff screens", () => {
    const show = (mode: "guided" | "expert", path: string) => { cleanup(); mocks.path.current = path; render(h(UiModeProvider, { mode, children: h(AppShell, { children: "x" }) })); return !!document.querySelector("[data-guide-bar]"); };
    expect(show("guided", "/write/brief")).toBe(true);
    expect(show("expert", "/write/brief")).toBe(false);
    expect(show("guided", "/admin/members")).toBe(false);
  });
});

describe("the navigation", () => {
  const items = (path: string) => { cleanup(); mocks.path.current = path; render(h(AppShell, { children: "x", featureFlags: ["interview_prep", "event_intel", "stage_ladder"] })); return within(screen.getByRole("navigation", { name: "Section" })).getAllByRole("listitem").map((li) => li.textContent); };
  it("lists the main path in order, without numbers, and the rest after More tools", () => {
    expect(items("/find/idea-lab")).toEqual(["Idea Lab", "Event Finder", "Saved events", "Pitch Pack", "Applications", "More tools", "Prior stages", "Interview prep", "Organizer research", "Speaker one-sheet", "Stage ladder"]);
  });
  it("says More tools only when there are some", () => {
    expect(items("/deliver/timer")).toEqual(["Memorize", "Practice timer"]);
    expect(items("/write/brief")).toEqual(["Idea Brief", "Outline", "Script Studio", "More tools", "Fact-check"]);
  });
  it("calls the account screen My account", () => {
    render(h(AppShell, { children: "x" }));
    expect(screen.getAllByText("My account").length).toBe(2);
    expect(screen.queryByText("Me")).toBeNull();
  });
});
