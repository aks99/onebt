// @vitest-environment jsdom
import React from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { act, cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";

vi.mock("next/link", async () => (await import("./helpers/tour-mocks")).createNextLinkMock());
vi.mock("next/navigation", () => ({ useRouter: () => ({ refresh: () => undefined, push: () => undefined }) }));
vi.mock("@/app/(app)/find/idea-lab/actions", () => ({ generateIdeas: vi.fn(), savePastedMaterial: vi.fn() }));
vi.mock("@/app/(app)/today/actions", async () => (await import("./helpers/tour-mocks")).createWeekActionsMock());
vi.mock("@/lib/phase2b-client", async () => (await import("./helpers/tour-mocks")).createCelebrationClientMock());

import { Gate, gateFor } from "@/components/Gate";
import { IdeaSpark } from "@/components/idea-lab/IdeaSpark";
import { MemberReviews } from "@/components/reviews/MemberReviews";
import { TodayView, type TodayViewProps } from "@/components/dashboard/TodayView";
import { pipelineGroups } from "@/lib/journey/progress";
import { computeJourney, nextBestAction, weekMessage } from "@/lib/journey/recommender";
import { JOURNEY_STATES } from "./helpers/tour-dom";

const h = React.createElement;
const FUTURE = new Date(Date.now() + 20 * 86400000).toISOString();
beforeEach(() => { vi.stubGlobal("React", React); });
afterEach(() => { cleanup(); vi.unstubAllGlobals(); vi.restoreAllMocks(); });

const json = (body: unknown, ok = true) => ({ ok, status: ok ? 200 : 500, json: async () => body });
// fetch answers by address; a planState of "pending" never answers.
function stubFetch(planState: unknown, seats: number | null = 12) {
  const fetchMock = vi.fn((url: string) => {
    if (url.startsWith("/api/me/plan-state")) return planState === "pending" ? new Promise(() => undefined) : planState === "fail" ? Promise.reject(new Error("x")) : Promise.resolve(json(planState));
    if (url.startsWith("/api/public-counts")) return Promise.resolve(json({ founding_seats_remaining: seats }));
    return Promise.resolve(json({}));
  });
  vi.stubGlobal("fetch", fetchMock);
  return fetchMock;
}
const prices = () => document.body.textContent?.match(/\$\d+/g) ?? [];

describe("P1-M1: Gate and a paused plan", () => {
  it("a paused member sees the date and a way to resume, and no prices", async () => {
    stubFetch({ paid: true, paused: true, pausedUntil: FUTURE });
    render(h(Gate, { what: "Outlines", reason: "This is a member feature." }));
    await waitFor(() => expect(screen.getByText(/Your plan is paused until/)).toBeTruthy());
    expect(screen.getByRole("link", { name: "Resume your plan" }).getAttribute("href")).toBe("/me/plan");
    expect(prices()).toEqual([]);
    expect(screen.queryByText("See the plans")).toBeNull();
  });
  it("no price button shows before the plan state arrives", async () => {
    stubFetch("pending");
    render(h(Gate, { what: "Outlines", reason: "This is a member feature." }));
    await act(async () => { await new Promise((r) => setTimeout(r, 20)); });
    expect(prices()).toEqual([]);
    expect(screen.queryByRole("button", { name: /a month/ })).toBeNull();
    expect(screen.getByText("This is a member feature.")).toBeTruthy();
  });
  it("a member with no plan still gets the prices once the answer says so", async () => {
    stubFetch({ paid: false, paused: false, pausedUntil: null });
    render(h(Gate, { what: "Outlines", reason: "This is a member feature." }));
    await waitFor(() => expect(screen.getByRole("button", { name: "$17 a month" })).toBeTruthy());
  });
  it("a state that cannot be read shows a link to the plans and no price", async () => {
    stubFetch("fail");
    render(h(Gate, { what: "Outlines", reason: "This is a member feature." }));
    await waitFor(() => expect(screen.getByRole("link", { name: "See the plans" })).toBeTruthy());
    expect(prices()).toEqual([]);
  });
  it("a Gate told it is paused (PLAN_PAUSED) uses the server's sentence and asks nothing", () => {
    const f = stubFetch({ paid: true, paused: true, pausedUntil: FUTURE });
    render(h(Gate, { ...gateFor("PLAN_PAUSED", "Your plan is paused until March 1, 2027.", "Fact-check")! }));
    expect(screen.getByText(/Your plan is paused until March 1, 2027\./)).toBeTruthy();
    expect(screen.getByRole("link", { name: "Resume your plan" })).toBeTruthy();
    expect(f.mock.calls.some(([u]) => String(u).includes("plan-state"))).toBe(false);
  });
  it("a pause with no end says so", async () => {
    stubFetch({ paid: true, paused: true, pausedUntil: "9999-12-31T00:00:00Z" });
    render(h(Gate, { what: "Outlines", reason: "x" }));
    await waitFor(() => expect(screen.getByText(/paused until you resume it/)).toBeTruthy());
  });
});

describe("P2-M8: usage limits", () => {
  it("FAIR_USE_REACHED shows the used-this-month notice with the reset date, with no prices or plan buttons, and asks nothing", () => {
    const f = stubFetch({ paid: true, paused: false, pausedUntil: null });
    render(h(Gate, { ...gateFor("FAIR_USE_REACHED", "This month's fair-use limit of 10 for fact check is reached.", "Fact-check")! }));
    const note = screen.getByRole("status");
    expect(note.textContent).toMatch(/You have used this month's allowance for fact-check\. It resets on [A-Z][a-z]+ 1, \d{4}\./);
    expect(prices()).toEqual([]);
    expect(screen.queryByRole("button")).toBeNull();
    expect(f.mock.calls.some(([u]) => String(u).includes("plan-state"))).toBe(false);
  });
  it("COST_CAP_REACHED is the same notice", () => {
    stubFetch(null);
    render(h(Gate, { ...gateFor("COST_CAP_REACHED", "You have reached this month's limit.", "Sets of ideas")! }));
    expect(screen.getByRole("status").textContent).toMatch(/resets on/);
    expect(prices()).toEqual([]);
  });
  it("ALLOWANCE_EXHAUSTED has no buy buttons", () => {
    stubFetch(null);
    render(h(Gate, { ...gateFor("ALLOWANCE_EXHAUSTED", "You have used this month's 3 script drafts. Resets Jan 1.", "Script drafts")! }));
    expect(screen.getByRole("status").textContent).toMatch(/Resets Jan 1/);
    expect(screen.queryByRole("button")).toBeNull();
    expect(prices()).toEqual([]);
  });
  it("a free limit (TRIAL_LIMIT) for a free member still shows the plans", async () => {
    stubFetch({ paid: false, paused: false, pausedUntil: null });
    render(h(Gate, { ...gateFor("TRIAL_LIMIT", "Your trial covers one idea and three events.", "Sets of ideas")! }));
    await waitFor(() => expect(screen.getByRole("button", { name: "$17 a month" })).toBeTruthy());
  });
});

describe("P2-M7 and P1-M1: the Idea Lab note and button agree", () => {
  const text = "x".repeat(400);
  const props = (plan: any) => ({ talkId: "t", initialText: text, allowanceLeft: 0, interviewHref: "/find/idea-lab/interview", plan });
  const go = () => screen.getByRole("button", { name: /Draft five ideas/ }) as HTMLButtonElement;
  it("a free member before use: one set promised, the button works", () => {
    render(h(IdeaSpark, props({ kind: "free", used: false })));
    expect(screen.getByText("Your free plan includes one set of ideas.")).toBeTruthy();
    expect(go().disabled).toBe(false);
    expect(document.body.textContent).not.toMatch(/more sets? of ideas this month|No more sets/);
  });
  it("a free member after use: said in the past tense, no more promised, the button is off", () => {
    render(h(IdeaSpark, props({ kind: "free", used: true })));
    expect(screen.getByText(/Your free plan included one set of ideas\. You have used it\./)).toBeTruthy();
    expect(go().disabled).toBe(true);
    expect(document.body.textContent).not.toMatch(/this month/);
  });
  it("a paused member is not a free member: paused is said and the button is off", () => {
    render(h(IdeaSpark, props({ kind: "paused", pausedText: "Your plan is paused until March 1, 2027." })));
    expect(screen.getByText(/Your plan is paused until March 1, 2027\./)).toBeTruthy();
    expect(screen.getByRole("link", { name: "Resume your plan" }).getAttribute("href")).toBe("/me/plan");
    expect(go().disabled).toBe(true);
    expect(document.body.textContent).not.toMatch(/free plan/);
  });
  it("a member with a monthly count keeps the count", () => {
    render(h(IdeaSpark, { talkId: "t", initialText: text, allowanceLeft: 9, interviewHref: "/x" }));
    expect(screen.getByText(/You have 9 more sets of ideas this month\./)).toBeTruthy();
    expect(go().disabled).toBe(false);
  });
});

function todayProps(over: Partial<TodayViewProps> = {}): TodayViewProps {
  const input = JOURNEY_STATES.emptyActive;
  return { talkId: "t", action: nextBestAction(input), stages: computeJourney(input), celebrations: [], week: { completed: 0, target: 3, paused: false, message: weekMessage(input, false) },
    deadlines: [], deadlinesHidden: false, savedTargetsCount: 2, trackedEvents: 2, pipeline: pipelineGroups([]), applicationsCount: 0, readiness: null, ...over };
}
describe("P1-L2: the Deadlines panel for members who cannot see dates", () => {
  const panel = () => document.querySelector('[data-panel="deadlines"]') as HTMLElement;
  it("a free member is told dates are shown to members, with a link to the plans", () => {
    render(h(TodayView, todayProps({ deadlinesLocked: "plans" })));
    expect(panel().textContent).toContain("Deadline dates are shown to members.");
    expect(panel().textContent).not.toContain("once you start an application");
    expect(panel().querySelector("a")?.getAttribute("href")).toBe("/pricing");
  });
  it("a paused member is told they come back on resume, with a link to My account", () => {
    render(h(TodayView, todayProps({ deadlinesLocked: "paused" })));
    expect(panel().textContent).toContain("They come back when your plan is resumed.");
    expect(panel().querySelector("a")?.getAttribute("href")).toBe("/me/plan");
  });
  it("a member with access keeps the current text", () => {
    render(h(TodayView, todayProps()));
    expect(panel().textContent).toContain("Deadlines show here once you start an application.");
  });
});

describe("P2-M6: the review-ready card on Today", () => {
  it("shows when a review is returned and unopened, linking to that review", () => {
    render(h(TodayView, todayProps({ reviewsReady: { count: 1, firstId: "abc" } })));
    expect(screen.getByText("Your review is ready to read")).toBeTruthy();
    expect(screen.getByRole("link", { name: "Read your review" }).getAttribute("href")).toBe("/reviews#review-abc");
  });
  it("is not there without one (including a database with no opened_at yet)", () => {
    render(h(TodayView, todayProps({ reviewsReady: null })));
    expect(screen.queryByText(/ready to read/)).toBeNull();
    cleanup();
    render(h(TodayView, todayProps()));
    expect(screen.queryByText(/ready to read/)).toBeNull();
  });
});

describe("P1-L9 and P2-M6 on the Reviews screen", () => {
  const purchased = { id: "r1", kind: "application_review", status: "purchased", opened_at: null };
  const returned = (opened_at: unknown) => ({ id: "r2", kind: "application_review", status: "returned", opened_at, result: { organizer_eyes: "Clear.", edits: [], next_step: "Send it." } });
  function reviewsFetch(rows: unknown[]) {
    const f = vi.fn((url: string, init?: RequestInit) => Promise.resolve(url === "/api/reviews" ? json({ reviews: rows }) : json({ ok: true }, true)));
    vi.stubGlobal("fetch", f); return f;
  }
  it("notes alone are not enough: the form says so and sends nothing", async () => {
    const f = reviewsFetch([purchased]);
    render(h(MemberReviews, { applications: [{ id: "a1", label: "TEDxFoo" }], scripts: [], canBuy: true }));
    await waitFor(() => expect(screen.getByText("Submit for review")).toBeTruthy());
    expect(document.body.textContent).toContain("Notes alone are not enough.");
    fireEvent.change(screen.getByPlaceholderText("The event, the deadline, what worries you"), { target: { value: "Please be gentle" } });
    fireEvent.click(screen.getByText("Submit for review"));
    await waitFor(() => expect(screen.getByRole("alert").textContent).toContain("Notes alone are not enough."));
    expect(f.mock.calls.some(([u]) => String(u).includes("/submit"))).toBe(false);
    fireEvent.change(screen.getByPlaceholderText("Paste it here"), { target: { value: "..." } });
    fireEvent.click(screen.getByText("Submit for review"));
    await waitFor(() => expect(f.mock.calls.some(([u]) => String(u).includes("/submit"))).toBe(false));
    fireEvent.change(screen.getByPlaceholderText("Paste it here"), { target: { value: "My application text." } });
    fireEvent.click(screen.getByText("Submit for review"));
    await waitFor(() => expect(f.mock.calls.some(([u]) => String(u).includes("/api/reviews/r1/submit"))).toBe(true));
  });
  it("reading a returned, unopened review marks it opened once; an opened one or a missing column marks nothing", async () => {
    let f = reviewsFetch([returned(null)]);
    render(h(MemberReviews, { applications: [], scripts: [], canBuy: true }));
    await waitFor(() => expect(f.mock.calls.filter(([u]) => String(u) === "/api/reviews/r2/opened")).toHaveLength(1));
    expect(document.getElementById("review-r2")).toBeTruthy();
    cleanup();
    for (const opened of ["2026-12-01T00:00:00Z", undefined]) {
      f = reviewsFetch([returned(opened)]);
      render(h(MemberReviews, { applications: [], scripts: [], canBuy: true }));
      await waitFor(() => expect(screen.getByText("Through an organizer's eyes")).toBeTruthy());
      expect(f.mock.calls.some(([u]) => String(u).includes("/opened"))).toBe(false);
      cleanup();
    }
  });
});
