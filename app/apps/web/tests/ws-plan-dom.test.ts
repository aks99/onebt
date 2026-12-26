// @vitest-environment jsdom
import React from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { act, cleanup, fireEvent, render, screen, within } from "@testing-library/react";

const mocks = vi.hoisted(() => ({
  startPlan: vi.fn(), tailorPlan: vi.fn(), toggleAction: vi.fn(), saveWhereStart: vi.fn(), savePitchCheck: vi.fn(), resetPitchCheck: vi.fn(),
  refresh: vi.fn(), screen: vi.fn(),
}));
vi.mock("@/app/(app)/journey/plan/actions", () => ({
  startPlan: mocks.startPlan, tailorPlan: mocks.tailorPlan, toggleAction: mocks.toggleAction, saveWhereStart: mocks.saveWhereStart,
  savePitchCheck: mocks.savePitchCheck, resetPitchCheck: mocks.resetPitchCheck,
}));
vi.mock("@/lib/workspace/field-actions", () => ({ polishField: vi.fn(), listVersions: vi.fn(async () => ({ ok: true, data: [] })), restoreVersion: vi.fn() }));
vi.mock("next/navigation", () => ({ useRouter: () => ({ refresh: mocks.refresh, push: vi.fn() }) }));
vi.mock("@/lib/workspace/access", () => ({ openWorkspaceScreen: (...a: unknown[]) => mocks.screen(...a) }));

import { StagePlan, NO_SCORECARD_NOTE, type PlanView } from "@/components/plan/StagePlan";
import PlanPage from "@/app/(app)/journey/plan/page";
import { buildWeeks } from "@/lib/workspace/planTemplates";

const h = React.createElement;
const flush = () => act(async () => { for (let i = 0; i < 10; i++) await Promise.resolve(); });
const deferred = <T,>() => { let resolve!: (v: T) => void; const promise = new Promise<T>((r) => { resolve = r; }); return { promise, resolve }; };
beforeEach(() => {
  vi.resetAllMocks(); vi.stubGlobal("React", React);
  vi.stubGlobal("fetch", vi.fn(async () => new Response(JSON.stringify({ founding_seats_remaining: null, paused: false }))));
  mocks.toggleAction.mockResolvedValue({ ok: true, data: {} });
  mocks.savePitchCheck.mockResolvedValue({ ok: true, data: {} });
  mocks.saveWhereStart.mockResolvedValue({ ok: true });
});
afterEach(() => { cleanup(); vi.unstubAllGlobals(); document.body.innerHTML = ""; });

const plan = (over: Partial<PlanView> = {}): PlanView => ({ id: "p1", starts_on: "2026-12-25", where_start: "", weeks: buildWeeks("hook_clarity", "bio_authority"), tailored: false, ...over });
const view = (over: Record<string, unknown> = {}) => render(h(StagePlan, { talkId: "t1", plan: plan(), planError: false, suggestion: { anchor: "hook_clarity", source: "scorecard" }, checklist: { ticks: {}, runs: 0 }, ...over } as never));
const boxes = () => screen.getAllByRole("checkbox") as HTMLInputElement[];

describe("no plan yet", () => {
  it("shows the suggested focus and starts with it when the member does not change it", async () => {
    mocks.startPlan.mockResolvedValue({ ok: true, data: { planId: "p9" } });
    view({ plan: null });
    expect(screen.getByRole("heading", { level: 1, name: "30-Day Stage Plan" })).toBeTruthy();
    expect(screen.getByText("Hook clarity", { selector: "strong" })).toBeTruthy();
    expect(screen.queryByText(NO_SCORECARD_NOTE)).toBeNull();
    fireEvent.click(screen.getByRole("button", { name: "Start my 30 days" })); await flush();
    expect(mocks.startPlan).toHaveBeenCalledWith("t1", undefined);
    expect(mocks.refresh).toHaveBeenCalled();
  });
  it("lets the member choose another of the eight, and sends it", async () => {
    mocks.startPlan.mockResolvedValue({ ok: true, data: { planId: "p9" } });
    view({ plan: null });
    const select = screen.getByLabelText("Choose a different first focus") as HTMLSelectElement;
    expect(select.options).toHaveLength(8);
    fireEvent.change(select, { target: { value: "video_presence" } });
    fireEvent.click(screen.getByRole("button", { name: "Start my 30 days" })); await flush();
    expect(mocks.startPlan).toHaveBeenCalledWith("t1", "video_presence");
  });
  it("without a scorecard shows the exact note and the way to the scorecard", () => {
    view({ plan: null, suggestion: { anchor: "bio_authority", source: "workspace" } });
    expect(NO_SCORECARD_NOTE).toBe("Based on what is filled in so far. Run your Readiness Scorecard for a sharper plan.");
    expect(screen.getByText(NO_SCORECARD_NOTE, { exact: false })).toBeTruthy();
    expect(document.querySelector('a[href="/journey/scorecard"]')).toBeTruthy();
  });
  it("shows a refusal as it is, and sends one request for two presses", async () => {
    const d = deferred<any>(); mocks.startPlan.mockReturnValue(d.promise);
    view({ plan: null });
    const b = screen.getByRole("button", { name: "Start my 30 days" });
    fireEvent.click(b); fireEvent.click(b);
    expect(mocks.startPlan).toHaveBeenCalledTimes(1);
    d.resolve({ ok: false, code: "TRY_AGAIN", message: "The new plan could not be saved. Nothing was changed." }); await flush();
    expect(screen.getByRole("alert").textContent).toContain("Nothing was changed");
    expect(mocks.refresh).not.toHaveBeenCalled();
  });
  it("a failed read of the plan offers no start button, and still shows the pitch check", () => {
    view({ plan: null, planError: true });
    expect(screen.queryByRole("button", { name: "Start my 30 days" })).toBeNull();
    expect(screen.getByRole("alert").textContent).toContain("could not be read");
    expect(document.getElementById("before-your-next-pitch")).toBeTruthy();
  });
});

describe("the plan", () => {
  it("shows four week cards with their dates, twelve 24px boxes with labels, and the count in words", () => {
    view();
    expect(screen.getByRole("heading", { level: 2, name: "Week 1 · Hook clarity" })).toBeTruthy();
    expect(screen.getByRole("heading", { level: 2, name: "Week 3 · Pitching" })).toBeTruthy();
    expect(screen.getByText("Dec 25 to Dec 31")).toBeTruthy();
    expect(screen.getByText("Jan 1 to Jan 7")).toBeTruthy();
    const plan12 = boxes().filter((b) => !b.closest("#before-your-next-pitch"));
    expect(plan12).toHaveLength(12);
    plan12.forEach((b) => { expect(b.className).toContain("h-6"); expect(b.className).toContain("w-6"); expect(b.closest("label")?.className).toContain("min-h-11"); });
    expect(screen.getByText("0 of 12 done")).toBeTruthy();
    expect(screen.getByLabelText("Write your idea in 15 words or fewer.")).toBeTruthy();
  });
  it("gives every link its own accessible name", () => {
    view();
    const links = screen.getAllByRole("link", { name: /^Open this step: / });
    const names = links.map((l) => l.getAttribute("aria-label"));
    expect(new Set(names).size).toBe(names.length);
    expect(names.length).toBeGreaterThanOrEqual(10);
  });
  it("ticks at once, and rolls back with a message when the save fails", async () => {
    const d = deferred<any>(); mocks.toggleAction.mockReturnValue(d.promise);
    view();
    const box = screen.getByLabelText("Write your idea in 15 words or fewer.") as HTMLInputElement;
    fireEvent.click(box); await flush();
    expect(box.checked).toBe(true); expect(screen.getByText("1 of 12 done")).toBeTruthy();
    expect(mocks.toggleAction).toHaveBeenCalledWith("p1", "hook_clarity.1", true);
    d.resolve({ ok: false, code: "TRY_AGAIN", message: "That tick was not saved. Try again." }); await flush();
    expect(box.checked).toBe(false); expect(screen.getByText("0 of 12 done")).toBeTruthy();
    expect(screen.getByRole("alert").textContent).toContain("not saved");
  });
  it("quick ticks of several boxes all survive", async () => {
    const waits = [deferred<any>(), deferred<any>(), deferred<any>()]; let i = 0;
    mocks.toggleAction.mockImplementation(() => waits[i++].promise);
    view();
    const ids = ["Write your idea in 15 words or fewer.", "Save the short version you could say at a party.", "Start one application and run your pitch check first."];
    ids.forEach((t) => fireEvent.click(screen.getByLabelText(t)));
    expect(screen.getByText("3 of 12 done")).toBeTruthy();
    waits[2].resolve({ ok: true }); waits[0].resolve({ ok: true }); waits[1].resolve({ ok: true }); await flush();
    ids.forEach((t) => expect((screen.getByLabelText(t) as HTMLInputElement).checked).toBe(true));
    expect(screen.getByText("3 of 12 done")).toBeTruthy();
    expect(mocks.toggleAction).toHaveBeenCalledTimes(3);
  });
  it("says so and points to a fresh scorecard when all 12 are done", () => {
    const weeks = buildWeeks("hook_clarity", "bio_authority").map((w) => ({ ...w, actions: w.actions.map((a) => ({ ...a, done: true, done_at: "2026-12-26T00:00:00Z" })) }));
    view({ plan: plan({ weeks }) });
    expect(screen.getByText("12 of 12 done")).toBeTruthy();
    expect(screen.getByRole("link", { name: "Run a fresh Readiness Scorecard" }).getAttribute("href")).toBe("/journey/scorecard");
  });
  it("saves Where I will start on blur and shows it saved", async () => {
    view();
    const t = screen.getByLabelText("Where I will start, and why") as HTMLTextAreaElement;
    fireEvent.change(t, { target: { value: "My hook is weak" } });
    fireEvent.blur(t); await flush();
    expect(mocks.saveWhereStart).toHaveBeenCalledWith("p1", "My hook is weak", "member");
    expect(document.querySelector('[data-save-status="saved"]')).toBeTruthy();
    expect(screen.getByText("15 of 2000 characters")).toBeTruthy();
  });
  it("does not send text over 2000 characters and says so", async () => {
    view();
    const t = screen.getByLabelText("Where I will start, and why");
    fireEvent.change(t, { target: { value: "x".repeat(2001) } });
    fireEvent.blur(t); await flush();
    expect(mocks.saveWhereStart).not.toHaveBeenCalled();
    expect(screen.getByRole("alert").textContent).toContain("2000");
  });
  it("tailors with our system, then offers it again with a From OneBigTalk pill", async () => {
    const tailored = buildWeeks("hook_clarity", "bio_authority");
    tailored[0].actions[0].text = "Write your idea about night-shift nurses in 15 words.";
    mocks.tailorPlan.mockResolvedValue({ ok: true, data: { weeks: tailored, whereStart: "", notice: null } });
    view();
    expect(document.querySelector("[data-ai-note]")).toBeTruthy();
    fireEvent.click(screen.getByLabelText("Write your idea in 15 words or fewer."));   // ticked before the answer arrives
    fireEvent.click(screen.getByRole("button", { name: "Tailor my plan with our system" })); await flush();
    expect(screen.getByLabelText("Write your idea about night-shift nurses in 15 words.")).toBeTruthy();
    expect((screen.getByLabelText("Write your idea about night-shift nurses in 15 words.") as HTMLInputElement).checked).toBe(true);
    expect(screen.getByRole("button", { name: "Tailor it again" })).toBeTruthy();
    expect(document.querySelector('[data-provenance="system"]')?.textContent).toBe("From OneBigTalk");
  });
  it("asks before a new 30 days and says the old plan is kept", async () => {
    mocks.startPlan.mockResolvedValue({ ok: true, data: { planId: "p2" } });
    view();
    fireEvent.click(screen.getByRole("button", { name: "Start a new 30 days" }));
    const box = screen.getByRole("group", { name: "Confirm" });
    expect(box.textContent).toContain("This plan is kept");
    expect(mocks.startPlan).not.toHaveBeenCalled();
    fireEvent.click(within(box).getByRole("button", { name: "Yes, start a new plan" })); await flush();
    expect(mocks.startPlan).toHaveBeenCalledWith("t1");
  });
  it("ends with the way back to the scorecard and on to the Visibility Score", () => {
    view();
    expect(screen.getByRole("link", { name: /Back: Readiness Scorecard/ }).getAttribute("href")).toBe("/journey/scorecard");
    expect(screen.getByRole("link", { name: /Next: Visibility Score/ }).getAttribute("href")).toBe("/journey/visibility");
  });
});

describe("Before your next pitch", () => {
  const section = () => document.getElementById("before-your-next-pitch")!;
  it("is a section with eight boxes, a count in words and how many checks were finished before", () => {
    view({ checklist: { ticks: { one_story: true }, runs: 2 } });
    expect(within(section()).getByRole("heading", { name: "Before your next pitch" })).toBeTruthy();
    expect(within(section()).getAllByRole("checkbox")).toHaveLength(8);
    expect(within(section()).getByText("1 of 8 ticked")).toBeTruthy();
    expect(within(section()).getByText("You have finished 2 checks before.")).toBeTruthy();
  });
  it("shows it with no plan too, and saves each tick on its own", async () => {
    view({ plan: null });
    fireEvent.click(screen.getByLabelText("One true story is in the pitch."));
    fireEvent.click(screen.getByLabelText("I read it out loud once and timed it.")); await flush();
    expect(mocks.savePitchCheck).toHaveBeenCalledWith("t1", "one_story", true);
    expect(mocks.savePitchCheck).toHaveBeenCalledWith("t1", "read_aloud", true);
    expect(within(section()).getByText("2 of 8 ticked")).toBeTruthy();
  });
  it("rolls back a tick that did not save", async () => {
    mocks.savePitchCheck.mockResolvedValue({ ok: false, code: "TRY_AGAIN", message: "That was not saved. Try again." });
    view({ plan: null });
    const b = screen.getByLabelText("One true story is in the pitch.") as HTMLInputElement;
    fireEvent.click(b); await flush();
    expect(b.checked).toBe(false);
    expect(within(section()).getByRole("alert").textContent).toContain("not saved");
  });
  it("starts fresh at once when nothing is ticked, and asks first when something is", async () => {
    mocks.resetPitchCheck.mockResolvedValue({ ok: true, data: { ticks: {}, runs: 1 } });
    view({ plan: null });
    fireEvent.click(screen.getByRole("button", { name: "Start a fresh check" })); await flush();
    expect(mocks.resetPitchCheck).toHaveBeenCalledTimes(1);
    expect(screen.queryByRole("group", { name: "Confirm" })).toBeNull();
    cleanup(); mocks.resetPitchCheck.mockClear();
    mocks.resetPitchCheck.mockResolvedValue({ ok: true, data: { ticks: {}, runs: 3 } });
    view({ plan: null, checklist: { ticks: { one_story: true }, runs: 2 } });
    fireEvent.click(screen.getByRole("button", { name: "Start a fresh check" }));
    expect(mocks.resetPitchCheck).not.toHaveBeenCalled();
    fireEvent.click(within(screen.getByRole("group", { name: "Confirm" })).getByRole("button", { name: "Clear and start fresh" })); await flush();
    expect(mocks.resetPitchCheck).toHaveBeenCalledWith("t1");
    expect(within(section()).getByText("0 of 8 ticked")).toBeTruthy();
    expect(within(section()).getByText("You have finished 3 checks before.")).toBeTruthy();
  });
  it("says when the ticks could not be read and shows no boxes", () => {
    view({ plan: null, checklist: null });
    expect(within(section()).queryAllByRole("checkbox")).toHaveLength(0);
    expect(within(section()).getByRole("alert")).toBeTruthy();
  });
});

describe("the page", () => {
  const talk = { id: "t1" };
  const sbWith = (planResult: { data: unknown; error: unknown }) => ({
    from: (t: string) => {
      const q: any = { select: () => q, eq: () => q, order: () => q, limit: () => q, maybeSingle: async () => (t === "stage_plans" ? planResult : { data: null, error: null }) };
      return q;
    },
  });
  it("sends a free member to the plans, with no start button, and still shows their saved plan", async () => {
    const saved = { id: "p1", starts_on: "2026-12-25", where_start: "My own words", weeks: buildWeeks("hook_clarity", "bio_authority"), tailored: false };
    mocks.screen.mockResolvedValue({ user: { id: "u1" }, talk, sb: sbWith({ data: saved, error: null }), access: false, plan: null });
    render(await PlanPage());
    expect(mocks.screen).toHaveBeenCalledWith("/journey/plan");
    expect(document.querySelector('a[href="/pricing"]')).toBeTruthy();
    expect(screen.queryByRole("button", { name: "Start my 30 days" })).toBeNull();
    expect(screen.getByText("My own words")).toBeTruthy();
    expect(screen.getByRole("heading", { name: "Week 1 · Hook clarity" })).toBeTruthy();
  });
  it("a free member with no plan sees only the members page", async () => {
    mocks.screen.mockResolvedValue({ user: { id: "u1" }, talk, sb: sbWith({ data: null, error: null }), access: false, plan: null });
    render(await PlanPage());
    expect(document.querySelector("[data-members-only]")).toBeTruthy();
    expect(screen.queryByRole("checkbox")).toBeNull();
  });
  it("a failed read of the plan is not shown as no plan", async () => {
    mocks.screen.mockResolvedValue({ user: { id: "u1" }, talk, sb: sbWith({ data: null, error: { message: "down" } }), access: true, plan: null });
    render(await PlanPage());
    expect(screen.queryByRole("button", { name: "Start my 30 days" })).toBeNull();
    expect(screen.getByRole("alert").textContent).toContain("could not be read");
  });
});
