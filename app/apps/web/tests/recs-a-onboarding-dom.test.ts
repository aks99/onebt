// @vitest-environment jsdom
import React from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { act, cleanup, fireEvent, render, screen, within } from "@testing-library/react";

const mocks = vi.hoisted(() => ({ push: vi.fn(), refresh: vi.fn(), startTalk: vi.fn() }));
vi.mock("next/link", async () => (await import("./helpers/tour-mocks")).createNextLinkMock());
vi.mock("next/navigation", () => ({ useRouter: () => ({ push: mocks.push, refresh: mocks.refresh }), usePathname: () => "/onboarding" }));
vi.mock("@/app/onboarding/actions", () => ({ startTalk: mocks.startTalk, logExistingApplication: vi.fn(), trackEvent: vi.fn() }));
vi.mock("@/app/(app)/find/idea-lab/actions", () => ({ pickIdea: vi.fn() }));

import { PathAndQuestions, PickAndMatch } from "@/components/onboarding/Steps";
import { StepLine } from "@/components/onboarding/StepLine";
import { CompactTextSize } from "@/components/me/TextSizeControl";
import { GuideBar } from "@/components/guide/GuideBar";
import { ChecklistSheet } from "@/components/journey/ChecklistSheet";
import { buildChecklist } from "@/lib/journey/checklist";
import { PATH_CHANGE_MESSAGE } from "@/lib/onboarding/steps";

const h = React.createElement;
const root = document.documentElement;
const saved = { expertise: "patient safety in surgery", city: "Pune", countryCode: "IN", targetMonth: null };
const submit = () => act(async () => { fireEvent.click(screen.getByRole("button", { name: /^Continue/ })); });
const month = () => screen.getByLabelText("Month") as HTMLSelectElement;
const year = () => screen.getByLabelText("Year") as HTMLSelectElement;
const notSure = () => screen.getByLabelText(/Not sure yet/) as HTMLInputElement;

beforeEach(() => { vi.stubGlobal("React", React); mocks.startTalk.mockReset(); mocks.push.mockReset(); mocks.refresh.mockReset(); });
afterEach(() => { cleanup(); root.removeAttribute("data-text-size"); window.localStorage.clear(); document.cookie = "obt_text_size=; Path=/; Max-Age=0"; vi.unstubAllGlobals(); });

describe("text size where there is no member shell (login, onboarding)", () => {
  it("works signed out: one tap sets the page, the cookie and localStorage, and is announced", () => {
    render(h(CompactTextSize));
    const group = screen.getByRole("radiogroup", { name: "Text size" });
    expect(within(group).getAllByRole("radio").map((r) => r.textContent)).toEqual(["✓ Standard", "Large", "Extra large"]);
    fireEvent.click(within(group).getByRole("radio", { name: "Extra large" }));
    expect(root.getAttribute("data-text-size")).toBe("xl");
    expect(document.cookie).toContain("obt_text_size=xl");
    expect(window.localStorage.getItem("obt_text_size")).toBe("xl");
    expect(within(group).getByRole("radio", { name: /Extra large/ }).getAttribute("aria-checked")).toBe("true");
    expect(screen.getByRole("status").textContent).toBe("Saved");
  });
  it("starts from the size the server read, and lets the last button move down when three do not fit", () => {
    render(h(CompactTextSize, { initial: "large" }));
    expect(screen.getByRole("radio", { name: /Large/ }).getAttribute("aria-checked")).toBe("true");
    const group = screen.getByRole("radiogroup");
    expect(group.className).toContain("flex-wrap");
    for (const r of screen.getAllByRole("radio")) expect(r.className).toContain("min-h-11");
  });
});

describe("Step 1: path cue and the month and year menus", () => {
  it("says Choose one in words, tied to the group of three paths", () => {
    render(h(PathAndQuestions, {}));
    const group = screen.getByRole("group", { name: "What brings you here?" });
    const cue = document.getElementById(group.getAttribute("aria-describedby") ?? "");
    expect(cue?.textContent).toBe("Choose one of these three.");
    expect(within(group).getAllByRole("button")).toHaveLength(3);
  });
  it("keeps Month and Year usable, and choosing one unticks Not sure yet", () => {
    render(h(PathAndQuestions, { initialPath: "apply", thisYear: 2027 }));
    expect(notSure().checked).toBe(true);
    expect(month().disabled).toBe(false); expect(year().disabled).toBe(false);
    fireEvent.change(year(), { target: { value: "2028" } });
    expect(notSure().checked).toBe(false);
  });
  it("ticking Not sure yet clears both menus", () => {
    render(h(PathAndQuestions, { initialPath: "apply", thisYear: 2027 }));
    fireEvent.change(month(), { target: { value: "03" } });
    fireEvent.change(year(), { target: { value: "2027" } });
    expect(notSure().checked).toBe(false);
    fireEvent.click(notSure());
    expect(month().value).toBe(""); expect(year().value).toBe("");
  });
  it("names the missing half of a half-chosen date, in a boxed note, and saves nothing", async () => {
    render(h(PathAndQuestions, { initialPath: "apply", thisYear: 2027, initial: saved }));
    fireEvent.change(month(), { target: { value: "03" } });
    await submit();
    const alert = screen.getByRole("alert");
    expect(alert.textContent).toContain("Choose a year as well as the month");
    expect(alert.textContent?.startsWith("!")).toBe(true);
    expect(mocks.startTalk).not.toHaveBeenCalled();
    fireEvent.change(year(), { target: { value: "2027" } });
    fireEvent.change(month(), { target: { value: "" } });
    await submit();
    expect(screen.getByRole("alert").textContent).toContain("Choose a month as well as the year");
  });
  it("an unticked box with nothing chosen is explained, not saved as not sure", async () => {
    render(h(PathAndQuestions, { initialPath: "apply", initial: saved }));
    fireEvent.click(notSure());
    await submit();
    expect(screen.getByRole("alert").textContent).toContain("tick Not sure yet");
    expect(mocks.startTalk).not.toHaveBeenCalled();
  });
  it("opens with a saved month and year chosen and the box unticked", () => {
    render(h(PathAndQuestions, { initialPath: "apply", thisYear: 2027, editing: true, initial: { ...saved, targetMonth: "2027-09" } }));
    expect(month().value).toBe("09"); expect(year().value).toBe("2027"); expect(notSure().checked).toBe(false);
  });
});

describe("Change my answers", () => {
  it("is offered on the later steps, and opens step 1 with the saved answers", () => {
    render(h(StepLine, { path: "apply", current: "spark", canChange: true }));
    expect(screen.getByRole("link", { name: "Change my answers" }).getAttribute("href")).toBe("/onboarding?step=answers");
    cleanup();
    render(h(PickAndMatch, { ideas: [], path: "apply" }));
    expect(screen.getByRole("link", { name: "Change my answers" })).toBeTruthy();
    cleanup();
    render(h(StepLine, { path: "apply", current: "path" }));
    expect(screen.queryByRole("link", { name: "Change my answers" })).toBeNull();
  });
  it("lets the path be chosen again, marking the current one, and keeps what was typed", async () => {
    mocks.startTalk.mockResolvedValue({ ok: true, data: { talkId: "t" } });
    render(h(PathAndQuestions, { initialPath: "apply", editing: true, initial: saved }));
    fireEvent.click(screen.getByRole("button", { name: /Choose a different starting point/ }));
    const current = screen.getByRole("button", { name: /I want to apply for a stage/ });
    expect(current.getAttribute("aria-pressed")).toBe("true");
    expect(current.textContent).toContain("Your current choice");
    fireEvent.click(screen.getByRole("button", { name: /My talk is published/ }));
    expect((screen.getByLabelText("City") as HTMLInputElement).value).toBe("Pune");
    fireEvent.change(screen.getByLabelText(/Link to the published talk/), { target: { value: "https://www.youtube.com/watch?v=abcDEF12345" } });
    await submit();
    expect(mocks.startTalk).toHaveBeenCalledWith("published", expect.objectContaining({ city: "Pune" }));
    expect(mocks.push).toHaveBeenCalledWith("/onboarding?step=expect");
  });
  it("moving to a path with more steps lets the page resolve the next step", async () => {
    mocks.startTalk.mockResolvedValue({ ok: true, data: { talkId: "t" } });
    render(h(PathAndQuestions, { initialPath: "published", editing: true, initial: { ...saved, publishedUrl: "https://youtu.be/abcDEF12345" } }));
    fireEvent.click(screen.getByRole("button", { name: /Choose a different starting point/ }));
    fireEvent.click(screen.getByRole("button", { name: /I want to apply for a stage/ }));
    await submit();
    expect(mocks.startTalk).toHaveBeenCalledWith("apply", expect.anything());
    expect(mocks.push).toHaveBeenCalledWith("/onboarding");
  });
  it("a same-path re-save still saves the edited answers", async () => {
    mocks.startTalk.mockResolvedValue({ ok: true, data: { talkId: "t" } });
    render(h(PathAndQuestions, { initialPath: "apply", editing: true, initial: saved }));
    fireEvent.change(screen.getByLabelText("City"), { target: { value: "Mumbai" } });
    await submit();
    expect(mocks.startTalk).toHaveBeenCalledWith("apply", expect.objectContaining({ city: "Mumbai", expertise: saved.expertise }));
    expect(mocks.push).toHaveBeenCalledWith("/onboarding");
  });
  it("shows the kind refusal in a boxed note and stays on the form", async () => {
    mocks.startTalk.mockResolvedValue({ ok: false, code: "PATH_CHANGE_NOT_ALLOWED", message: PATH_CHANGE_MESSAGE });
    render(h(PathAndQuestions, { initialPath: "apply", editing: true, initial: saved }));
    await submit();
    expect(screen.getByRole("alert").textContent).toContain("Your other answers were saved");
    expect(mocks.push).not.toHaveBeenCalled();
  });
});

describe("GuideBar on a phone", () => {
  it("keeps the step and Next in view, moves the rest to screen readers, and wraps long labels", () => {
    render(h(GuideBar, { path: "/find/applications" }));
    const step = document.querySelector("[data-guide=step]") as HTMLElement;
    expect(step.textContent).toBe("Step 3 of 7: Send applications");
    expect(step.className).not.toContain("sr-only");
    const here = document.querySelector("[data-guide=here]") as HTMLElement;
    expect(here.className).toContain("max-sm:sr-only");
    expect(here.textContent).toContain("Applications");
    const next = document.querySelector("[data-guide=next]") as HTMLElement;
    expect(next.textContent).toMatch(/^Next: /);
    expect(next.className).toContain("break-words");
    expect(next.className).toContain("pointer-coarse:min-h-11");
    expect(document.querySelector("[data-guide=back]")?.getAttribute("href")).toBe("/today");
  });
  it("a screen with no step keeps You are on in view", () => {
    render(h(GuideBar, { path: "/today" }));
    expect((document.querySelector("[data-guide=here]") as HTMLElement).className).not.toContain("sr-only");
  });
});

describe("Checklist print button", () => {
  it("prints the page on press, is 44px, and sits in the part that does not print", () => {
    const print = vi.fn(); vi.stubGlobal("print", print);
    render(h(ChecklistSheet, { steps: buildChecklist(null, null), today: "2026-12-25", started: false, loadError: false, here: null, next: null }));
    const button = screen.getByRole("button", { name: "Print this page" });
    expect(button.className).toContain("min-h-11");
    expect(button.closest(".no-print")).not.toBeNull();
    fireEvent.click(button);
    expect(print).toHaveBeenCalledOnce();
    expect(screen.getByText(/boxes tick themselves as your work is saved/).closest(".no-print")).not.toBeNull();
    expect(screen.queryByText(/Ctrl or Cmd/)).toBeNull();
  });
});
