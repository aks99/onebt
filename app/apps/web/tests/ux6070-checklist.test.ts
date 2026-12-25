// @vitest-environment jsdom
import React from "react";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { cleanup, render, within } from "@testing-library/react";

vi.mock("next/link", async () => (await import("./helpers/tour-mocks")).createNextLinkMock());

import { ChecklistSheet, type ChecklistSheetProps } from "@/components/journey/ChecklistSheet";
import { JourneyView } from "@/components/dashboard/JourneyView";
import { buildChecklist } from "@/lib/journey/checklist";
import { computeJourney, nextBestAction, type JourneyInput } from "@/lib/journey/recommender";
import { STAGE_PLAIN } from "@/lib/journey/progress";
import { JOURNEY_STATES, mountTodayFixture } from "./helpers/tour-dom";

// B3, the printable checklist: ticked only by saved work, empty when there is nothing to read, printable in black on white.

const h = React.createElement;
const read = (f: string) => readFileSync(join(process.cwd(), f), "utf8");
beforeEach(() => { vi.stubGlobal("React", React); });
afterEach(() => { cleanup(); vi.unstubAllGlobals(); });
const listFor = (input: JourneyInput) => buildChecklist(input, computeJourney(input));

describe("buildChecklist", () => {
  it.each(Object.entries(JOURNEY_STATES))("%s: each step is ticked exactly when the Journey says it is done", (_name, input) => {
    const steps = listFor(input), stages = computeJourney(input);
    expect(steps.map((s) => s.stage)).toEqual(stages.map((s) => s.stage));
    expect(steps.map((s) => s.done)).toEqual(stages.map((s) => s.state === "done"));
    expect(steps.map((s) => s.plain)).toEqual(Object.values(STAGE_PLAIN));
    // A step has either tasks or one sentence that says why it has none.
    for (const s of steps) expect(s.items.length > 0, s.plain).toBe(s.note === null);
  });
  it("with nothing to read there are seven steps and no tick", () => {
    const steps = buildChecklist(null, null);
    expect(steps.map((s) => s.number)).toEqual([1, 2, 3, 4, 5, 6, 7]);
    expect(steps.some((s) => s.done || s.note || s.items.some((i) => i.done))).toBe(false);
  });
  it("ticks the tasks from what is saved, with the real counts", () => {
    const input: JourneyInput = { ...JOURNEY_STATES.emptyActive, ideaCount: 5, ideaLocked: true, trackedEvents: 3, briefChars: 600, briefSaved: true, outlineFinal: true, beatsTotal: 12, beatsMastered: 4, fitToTime: false, eventDate: "2027-06-02", launchTotal: 15, launchSteps: 2,
      applications: [{ status: "applied", eventName: "A" }, { status: "drafting", eventName: "B" }] };
    const text = Object.fromEntries(listFor(input).map((s) => [s.stage, s.items.map((i) => `${i.done ? "x" : " "} ${i.text}`)]));
    expect(text).toEqual({
      position: ["x Get ideas from the Idea Lab", "x Lock one idea"],
      discover: ["x Save at least one event (3 saved)"],
      apply: ["x Start an application", "x Send an application (1 sent)", "  Hear a yes from an organizer"],
      write: ["x Write and save your Idea Brief", "x Finalize your outline", "  Lock your script"],
      rehearse: ["x Build your beat map", "  Know every part by heart (4 of 12)", "  Do a timed run that fits your talk length"],
      perform: ["  Give the talk (event Jun 2, 2027)"],
      amplify: ["  Add the link to your published talk", "  Do at least 5 steps of your launch plan (2 of 5)"],
    });
  });
  it("an autosaved brief that was never saved is not ticked", () => {
    expect(listFor({ ...JOURNEY_STATES.emptyActive, briefChars: 900, briefSaved: false })[3].items[0].done).toBe(false);
  });
  it("an invited speaker does not need steps 2 and 3, and a published talk needs none before the launch", () => {
    const invited = listFor({ ...JOURNEY_STATES.emptyActive, path: "invited" });
    expect(invited.map((s) => s.note)).toEqual([null, "Not needed for you.", "Not needed for you.", null, null, null, null]);
    const published = listFor({ ...JOURNEY_STATES.emptyActive, path: "published", published: true });
    expect(published.slice(0, 6).every((s) => s.done && s.note)).toBe(true); expect(published[6].items[0].done).toBe(true);
  });
});

describe("the sheet", () => {
  const sheet = (over: Partial<ChecklistSheetProps> = {}) => render(h(ChecklistSheet, { steps: buildChecklist(null, null), today: "2026-12-25", started: true, loadError: false, here: { number: 2, plain: "Find events" }, next: { title: "Find three events that fit your idea", minutes: 8 }, ...over })).container;
  const status = (c: HTMLElement) => c.querySelector("[data-checklist-status]")!.textContent;
  it("says where the member is and what comes next", () => {
    const c = sheet();
    expect(c.querySelector("h1")?.textContent).toBe("My One Big Talk checklist");
    expect(status(c)).toBe("Today: Step 2 of 7, Find events.Your next step: Find three events that fit your idea (about 8 minutes)");
    expect(c.textContent).toContain("Printed Dec 25, 2026");
    expect(within(c).getByRole("link", { name: "Back to Journey" }).closest(".no-print")).toBeTruthy();
  });
  it("is honest when there is no talk, when progress could not be read, and when all is done", () => {
    expect(status(sheet({ started: false, here: null, next: null }))).toBe("You have not started yet."); cleanup();
    expect(status(sheet({ loadError: true, here: null, next: null }))).toBe("Your progress could not be loaded right now, so the boxes are empty. Tick them by hand."); cleanup();
    expect(status(sheet({ here: null, next: null }))).toBe("All 7 steps are done.");
  });
  it("every box says its state in words, and boxes are borders so they print", () => {
    const input = { ...JOURNEY_STATES.emptyActive, ideaCount: 2 };
    const c = sheet({ steps: listFor(input) }); const boxes = [...c.querySelectorAll("[data-box]")];
    expect(boxes.length).toBe(7 + listFor(input).flatMap((s) => s.items).length);
    expect(boxes.filter((b) => b.getAttribute("data-box") === "done").map((b) => b.textContent)).toEqual(["✓Done"]);
    expect(boxes.every((b) => b.className.includes("border-2") && !/\bbg-/.test(b.className))).toBe(true);
  });
  it("reuses the print pattern and never competes with a filled button", () => {
    const page = read("app/(app)/journey/checklist/page.tsx") + read("components/journey/ChecklistSheet.tsx") + read("lib/journey/printLayout.ts");
    for (const token of ["print-sheet", "no-print", "print-card", "@page { margin: ${PRINT.marginMm}mm; }"]) expect(page).toContain(token);
    expect(page).not.toContain("bg-[var(--primary)]");
  });
});

describe("the ways in", () => {
  it("Journey, Today and My account link to it", () => {
    const input = JOURNEY_STATES.emptyActive;
    const journey = render(h(JourneyView, { talkId: "t", action: nextBestAction(input), stages: computeJourney(input), celebrations: [], milestones: [], milestoneEmpty: { text: "x", href: "/find/idea-lab", action: "Open" }, applications: [] }));
    expect(journey.container.querySelector('a[data-row-link][href="/journey/checklist"]')?.textContent).toContain("Print my checklist");
    cleanup(); mountTodayFixture(input);
    expect(document.querySelector('a[data-row-link][href="/journey/checklist"]')?.textContent).toContain("Print my checklist");
    expect(read("app/(app)/me/plan/page.tsx")).toContain('href="/journey/checklist"');
  });
});
