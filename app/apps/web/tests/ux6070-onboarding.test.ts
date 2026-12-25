// @vitest-environment jsdom
import React from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { act, cleanup, fireEvent, render, screen, within } from "@testing-library/react";

const mocks = vi.hoisted(() => ({ startTalk: vi.fn(), trackEvent: vi.fn(), pickIdea: vi.fn(), refresh: vi.fn() }));
vi.mock("next/link", async () => (await import("./helpers/tour-mocks")).createNextLinkMock());
vi.mock("next/navigation", () => ({ useRouter: () => ({ refresh: mocks.refresh, push: vi.fn() }) }));
vi.mock("@/app/onboarding/actions", () => ({ startTalk: mocks.startTalk, trackEvent: mocks.trackEvent, logExistingApplication: vi.fn() }));
vi.mock("@/app/(app)/find/idea-lab/actions", () => ({ pickIdea: mocks.pickIdea }));

import { PathAndQuestions, PickAndMatch, SaveEvents } from "@/components/onboarding/Steps";
import { StepLine } from "@/components/onboarding/StepLine";
import { continueLabel, onboardingSteps, stepLine } from "@/lib/onboarding/steps";
import { COUNTRIES, COUNTRIES_US_FIRST } from "@/lib/onboarding/countries";

// QW1 and M3: each onboarding step has a number and a name, and choosing an idea is a step of its own.

const h = React.createElement;
const type = (label: string | RegExp, value: string) => fireEvent.change(screen.getByLabelText(label), { target: { value } });
beforeEach(() => { vi.resetAllMocks(); vi.stubGlobal("React", React); vi.stubGlobal("fetch", vi.fn(async () => new Response("{}"))); });
afterEach(() => { cleanup(); vi.unstubAllGlobals(); });

describe("the steps of each path", () => {
  it("apply has five, invited four, published two; before a choice the full list", () => {
    expect(onboardingSteps("apply")).toEqual(["path", "spark", "pick", "events", "expect"]);
    expect(onboardingSteps(null)).toEqual(onboardingSteps("apply"));
    expect(onboardingSteps("invited")).toEqual(["path", "spark", "pick", "expect"]);
    expect(onboardingSteps("published")).toEqual(["path", "expect"]);
  });
  it("names the step and the next one", () => {
    expect(stepLine(null, "path")).toBe("Step 1: About you");
    expect(stepLine("apply", "spark")).toBe("Step 2 of 5: Share your background");
    expect(stepLine("invited", "expect")).toBe("Step 4 of 4: What to expect");
    expect(continueLabel("apply", "path")).toBe("Continue to Step 2: Share your background");
    expect(continueLabel("apply", "pick")).toBe("Continue to Step 4: Save events you like (optional)");
    expect(continueLabel("invited", "pick")).toBe("Continue to Step 4: What to expect");
    expect(continueLabel("published", "path")).toBe("Continue to Step 2: What to expect");
    expect([continueLabel(null, "path"), continueLabel("apply", "expect")]).toEqual(["Continue", "Continue"]);
  });
  it("the line lists every step, with Done and You are here in words", () => {
    render(h(StepLine, { path: "apply", current: "pick" }));
    expect(screen.getByText("Step 3 of 5: Choose your idea")).toBeTruthy();
    const items = screen.getAllByRole("listitem");
    expect(items.map((li) => li.textContent)).toEqual(["1. About you · Done", "2. Share your background · Done", "3. Choose your idea · You are here", "4. Save events you like (optional)", "5. What to expect"]);
    expect(items.filter((li) => li.getAttribute("aria-current") === "step")).toEqual([items[2]]);
    cleanup(); render(h(StepLine, { path: null, current: "path" })); expect(screen.queryByRole("list")).toBeNull();
  });
});

describe("About you", () => {
  it("has the United States first and every other country once", () => {
    expect(COUNTRIES_US_FIRST[0]).toEqual(["US", "United States"]);
    expect([...COUNTRIES_US_FIRST].sort()).toEqual([...COUNTRIES].sort());
    render(h(PathAndQuestions, { initialPath: "apply", thisYear: 2026 }));
    expect(within(screen.getByLabelText(/^Country/)).getAllByRole("option").slice(0, 2).map((o) => o.textContent)).toEqual(["Pick a country", "United States"]);
  });
  const fill = () => { render(h(PathAndQuestions, { initialPath: "apply", thisYear: 2026 })); type(/Your expertise/, "Patient safety"); type(/^City/, "Boston"); type(/^Country/, "US"); };
  const submit = () => act(async () => { fireEvent.click(screen.getByRole("button", { name: "Continue to Step 2: Share your background" })); });
  it("month and year are two lists that make the same value the server always took", async () => {
    mocks.startTalk.mockResolvedValue({ ok: true });
    fill(); fireEvent.click(screen.getByLabelText(/Not sure yet/));
    expect(within(screen.getByLabelText("Year")).getAllByRole("option").map((o) => o.textContent)).toEqual(["Year", "2026", "2027", "2028", "2029"]);
    type("Month", "06"); type("Year", "2027"); await submit();
    expect(mocks.startTalk).toHaveBeenCalledExactlyOnceWith("apply", expect.objectContaining({ countryCode: "US", targetMonth: "2027-06" }));
  });
  it("a month without a year is explained, not sent and not dropped", async () => {
    fill(); fireEvent.click(screen.getByLabelText(/Not sure yet/)); type("Month", "06"); await submit();
    expect(mocks.startTalk).not.toHaveBeenCalled(); expect(screen.getByRole("alert")).toBeTruthy();
    expect((screen.getByLabelText("Month") as HTMLSelectElement).value).toBe("06");
  });
  it("Not sure yet sends no month", async () => {
    mocks.startTalk.mockResolvedValue({ ok: true }); fill(); await submit();
    expect(mocks.startTalk.mock.calls[0][1].targetMonth).toBeNull();
  });
});

describe("Choose your idea", () => {
  const ideas = [{ id: "i1", title_working: "The stop rule", throughline: "Anyone may stop the room.", score: { scores: [{ criterion: 1, level: 3, reason: "One clear claim." }], total: 3 } as never }];
  it("is about ideas only, and says that picking can wait", () => {
    const { container } = render(h(PickAndMatch, { ideas, path: "apply" }));
    expect(container.textContent).toContain("You have not picked an idea yet. That is fine. You can pick one later in the Idea Lab.");
    expect(container.textContent).not.toMatch(/events that match|Save for later/);
    expect(screen.getByRole("link", { name: /^Continue/ }).getAttribute("href")).toBe("/onboarding?step=events");
    expect(container.querySelector("details")?.textContent).toMatch(/Why this idea.*Level 3 of 4\. One clear claim\./);
  });
  it("marks the picked idea with more than a color, and the note goes away", async () => {
    mocks.pickIdea.mockResolvedValue({ ok: true });
    const { container } = render(h(PickAndMatch, { ideas, path: "invited" }));
    await act(async () => { fireEvent.click(screen.getByRole("button", { name: "Pick this" })); });
    expect(container.querySelector("[data-selected-mark]")).toBeTruthy(); expect(screen.getByRole("button", { name: "Picked" }).getAttribute("aria-pressed")).toBe("true");
    expect(container.textContent).not.toContain("You have not picked an idea yet");
    expect(screen.getByRole("link", { name: /^Continue/ }).getAttribute("href")).toBe("/onboarding?step=expect");
  });
});

describe("Save events you like", () => {
  const match = { id: "e1", name: "TEDxBoston", city: "Boston", country_code: "US", theme: null, application_deadline: "2027-01-15", event_date: null, reasons: ["open call"], tracked: false };
  it("saves for later with the same action, and has a way back and on", async () => {
    mocks.trackEvent.mockResolvedValue({ ok: true });
    render(h(SaveEvents, { talkId: "t1", matches: [match], showDeadlines: true, path: "apply", today: "2027-01-01" }));
    expect(screen.getByText("Deadline Jan 15, 2027 (14 days)")).toBeTruthy();
    await act(async () => { fireEvent.click(screen.getByRole("button", { name: "Save for later" })); });
    expect(mocks.trackEvent).toHaveBeenCalledExactlyOnceWith("t1", "e1"); expect(mocks.refresh).toHaveBeenCalled();
    expect(screen.getByRole("link", { name: "Back" }).getAttribute("href")).toBe("/onboarding");
    expect(screen.getByRole("link", { name: "Continue to Step 5: What to expect" }).getAttribute("href")).toBe("/onboarding?step=expect");
    expect(screen.getByText("Already applied somewhere?").closest("details")?.open).toBe(false);
  });
});
