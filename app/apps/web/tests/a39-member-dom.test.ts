// @vitest-environment jsdom
import React from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { act, cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";

const mocks = vi.hoisted(() => ({ path: { current: "/find/pitch" }, refresh: vi.fn(), push: vi.fn() }));
vi.mock("next/link", async () => (await import("./helpers/tour-mocks")).createNextLinkMock());
vi.mock("next/navigation", () => ({ usePathname: () => mocks.path.current, useRouter: () => ({ refresh: mocks.refresh, push: mocks.push }) }));
vi.mock("@/app/(app)/find/idea-lab/actions", () => ({ pickIdea: vi.fn() }));
vi.mock("@/app/onboarding/actions", () => ({ startTalk: vi.fn(), logExistingApplication: vi.fn(), trackEvent: vi.fn() }));
vi.mock("@/app/(app)/today/actions", async () => (await import("./helpers/tour-mocks")).createWeekActionsMock());
vi.mock("@/lib/phase2b-client", async () => (await import("./helpers/tour-mocks")).createCelebrationClientMock());

import { ErrorScreen } from "@/components/analytics/ErrorScreen";
import { Gate, gateFor } from "@/components/Gate";
import { AppShell } from "@/components/AppShell";
import { UiModeProvider } from "@/components/ui/GuidedHint";
import { SaveEvents, PathAndQuestions } from "@/components/onboarding/Steps";
import { TodayView, type TodayViewProps } from "@/components/dashboard/TodayView";
import { AllowanceMeter, GateNotice } from "@onebigtalk/ui";
import { pipelineGroups } from "@/lib/journey/progress";
import { computeJourney, nextBestAction, weekMessage } from "@/lib/journey/recommender";
import { JOURNEY_STATES } from "./helpers/tour-dom";

const h = React.createElement;
beforeEach(() => { vi.stubGlobal("React", React); mocks.refresh.mockReset(); mocks.push.mockReset(); });
afterEach(() => { cleanup(); vi.unstubAllGlobals(); vi.restoreAllMocks(); });

describe("A1-M8: Try again loads the page's data again", () => {
  it("refreshes the route and resets the boundary together", async () => {
    vi.stubGlobal("fetch", vi.fn(async () => ({ ok: true })));
    const reset = vi.fn();
    render(h(ErrorScreen, { error: new Error("x"), reset }));
    fireEvent.click(screen.getByRole("button", { name: "Try again" }));
    await waitFor(() => expect(mocks.refresh).toHaveBeenCalledTimes(1));
    expect(reset).toHaveBeenCalledTimes(1);
  });
  it("the bare global error screen has no router and still resets", () => {
    vi.stubGlobal("fetch", vi.fn(async () => ({ ok: true })));
    const reset = vi.fn();
    render(h(ErrorScreen, { error: new Error("x"), reset, bare: true }));
    fireEvent.click(screen.getByRole("button", { name: "Try again" }));
    expect(reset).toHaveBeenCalledTimes(1);
    expect(mocks.refresh).not.toHaveBeenCalled();
  });
});

describe("Gate: checkout tier, TERMS_CHANGED and the bio limit", () => {
  function stubFetch(checkout: { status: number; body: unknown }, seats = 12) {
    const f = vi.fn(async (url: string, init?: RequestInit) => {
      if (url.startsWith("/api/public-counts")) return { ok: true, json: async () => ({ founding_seats_remaining: seats }) };
      if (url.startsWith("/api/me/plan-state")) return { ok: true, json: async () => ({ paid: false, paused: false }) };
      if (url.startsWith("/api/billing/checkout")) { void init; return { ok: checkout.status < 400, status: checkout.status, json: async () => checkout.body }; }
      return { ok: true, json: async () => ({}) };
    });
    vi.stubGlobal("fetch", f);
    return f;
  }
  it("sends the tier with the period", async () => {
    const f = stubFetch({ status: 200, body: {} });
    render(h(Gate, { what: "Outlines", reason: "Members only." }));
    fireEvent.click(await screen.findByRole("button", { name: /\$17 a month/ }));
    await waitFor(() => expect(f.mock.calls.some((c) => String(c[0]).startsWith("/api/billing/checkout"))).toBe(true));
    const call = f.mock.calls.find((c) => String(c[0]).startsWith("/api/billing/checkout"))!;
    expect(JSON.parse(String((call[1] as RequestInit).body))).toEqual({ period: "monthly", tier: "founding" });
  });
  it("on TERMS_CHANGED shows the message and the price that is on offer now", async () => {
    stubFetch({ status: 409, body: { error: "TERMS_CHANGED", message: "The founding price is no longer available. Nothing was charged." } });
    render(h(Gate, { what: "Outlines", reason: "Members only." }));
    fireEvent.click(await screen.findByRole("button", { name: /\$17 a month/ }));
    expect(await screen.findByText(/no longer available/)).toBeTruthy();
    expect(await screen.findByRole("button", { name: /\$97 a month/ })).toBeTruthy();
    expect(screen.queryByRole("button", { name: /\$17 a month/ })).toBeNull();
  });
  it("gateFor maps SPARK_BIO_LIMIT like SPARK_PACK_LIMIT", () => {
    expect(gateFor("SPARK_BIO_LIMIT", "The free plan includes one bio rewrite.", "Bio")).toEqual(gateFor("SPARK_PACK_LIMIT", "The free plan includes one bio rewrite.", "Bio"));
    expect(gateFor("SPARK_BIO_LIMIT", "m", "Bio")).not.toBeNull();
  });
});

describe("A1-L2: Not now only when it can do something", () => {
  const props = { what: "Event Finder", reason: "Members only.", seatsRemaining: 5, trialAvailable: false };
  it("is absent without a callback and present with one", () => {
    render(h(GateNotice, props));
    expect(screen.queryByRole("button", { name: "Not now" })).toBeNull();
    cleanup();
    render(h(GateNotice, { ...props, onNotNow: () => undefined }));
    expect(screen.getByRole("button", { name: "Not now" })).toBeTruthy();
  });
});

describe("AllowanceMeter note (agreed with the plan page)", () => {
  it("shows the note instead of the reset text, and no reset text when resetsOn is empty", () => {
    const { container } = render(h(AllowanceMeter, { label: "Ideas", used: 1, allowed: 3, resetsOn: "Jan 1", note: "One set for the whole free plan." }));
    expect(container.textContent).toContain("One set for the whole free plan.");
    expect(container.textContent).not.toContain("Resets");
    cleanup();
    const again = render(h(AllowanceMeter, { label: "Ideas", used: 3, allowed: 3, resetsOn: "" }));
    expect(again.container.textContent).not.toContain("Resets");
    expect(again.container.textContent).not.toContain("Used up.");
  });
});

describe("A1-L4: section tabs", () => {
  it("are 44px tall and centre the open tab again when the row changes width", () => {
    const observers: Array<() => void> = [];
    vi.stubGlobal("ResizeObserver", class { constructor(cb: () => void) { observers.push(cb); } observe() {} disconnect() {} });
    mocks.path.current = "/find/applications";
    const { container } = render(h(UiModeProvider, { mode: "expert", children: h(AppShell, { children: "x" }) }));
    const nav = container.querySelector('nav[aria-label="Section"]')!;
    const links = [...nav.querySelectorAll("a")];
    expect(links.length).toBeGreaterThan(3);
    expect(links.every((a) => a.className.includes("h-11") && !a.className.includes("h-10"))).toBe(true);
    const ul = nav.querySelector("ul") as HTMLUListElement;
    const scrollTo = vi.fn();
    Object.defineProperty(ul, "scrollWidth", { configurable: true, value: 900 });
    Object.defineProperty(ul, "clientWidth", { configurable: true, value: 300 });
    ul.scrollTo = scrollTo as unknown as typeof ul.scrollTo;
    const active = ul.querySelector('[aria-current="page"]') as HTMLElement;
    Object.defineProperty(active, "offsetLeft", { configurable: true, value: 600 });
    Object.defineProperty(active, "offsetWidth", { configurable: true, value: 100 });
    // The observer's first report is the start-up one; the next is a real change of width.
    act(() => { observers.forEach((cb) => cb()); });
    expect(scrollTo).not.toHaveBeenCalled();
    act(() => { observers.forEach((cb) => cb()); });
    expect(scrollTo).toHaveBeenCalledWith({ left: 500, behavior: "auto" });
  });
  it("falls back to a window resize when there is no ResizeObserver", () => {
    vi.stubGlobal("ResizeObserver", undefined);
    mocks.path.current = "/find/applications";
    const { container } = render(h(UiModeProvider, { mode: "expert", children: h(AppShell, { children: "x" }) }));
    const ul = container.querySelector('nav[aria-label="Section"] ul') as HTMLUListElement;
    const scrollTo = vi.fn();
    Object.defineProperty(ul, "scrollWidth", { configurable: true, value: 900 });
    Object.defineProperty(ul, "clientWidth", { configurable: true, value: 300 });
    ul.scrollTo = scrollTo as unknown as typeof ul.scrollTo;
    act(() => { window.dispatchEvent(new Event("resize")); });
    expect(scrollTo).toHaveBeenCalled();
  });
});

describe("A1-L5: a failed event read is not an empty catalogue", () => {
  const base = { talkId: "t", matches: [], showDeadlines: false, path: "apply" as const, today: "2026-12-25" };
  it("says the events could not be loaded, offers Try again and a way to continue", () => {
    render(h(SaveEvents, { ...base, loadError: true }));
    expect(screen.getByRole("alert").textContent).toContain("could not load the events");
    expect(document.body.textContent).not.toContain("No open calls in the catalogue");
    fireEvent.click(screen.getByRole("button", { name: "Try again" }));
    expect(mocks.refresh).toHaveBeenCalled();
    expect(screen.getAllByRole("link").some((a) => a.getAttribute("href") === "/onboarding?step=expect")).toBe(true);
  });
  it("an empty catalogue that read fine still says so", () => {
    render(h(SaveEvents, base));
    expect(document.body.textContent).toContain("No open calls in the catalogue");
  });
});

describe("A1-L1: the answers step", () => {
  it("shows the saved answers, lets the path be chosen again, and leaving goes back to What to expect", () => {
    render(h(PathAndQuestions, { initialPath: "published", editing: true, initial: { expertise: "patient safety in surgery", city: "Pune", countryCode: "IN", targetMonth: null, publishedUrl: "https://www.youtube.com/watch?v=abcdefghijk" } }));
    expect((screen.getByLabelText("City") as HTMLInputElement).value).toBe("Pune");
    expect((screen.getByLabelText(/Link to the published talk/) as HTMLInputElement).value).toContain("abcdefghijk");
    expect(screen.getByRole("button", { name: /Choose a different starting point/ })).toBeTruthy();
    expect(screen.getByRole("link", { name: /Leave my answers as they were/ }).getAttribute("href")).toBe("/onboarding?step=expect");
  });
});

describe("A1-M9: the overdue line on Today", () => {
  function todayProps(over: Partial<TodayViewProps> = {}): TodayViewProps {
    const input = JOURNEY_STATES.emptyActive;
    return { talkId: "t", action: nextBestAction(input), stages: computeJourney(input), celebrations: [], week: { completed: 0, target: 3, paused: false, message: weekMessage(input, false) },
      deadlines: [], deadlinesHidden: false, savedTargetsCount: 0, trackedEvents: 0, pipeline: pipelineGroups([]), applicationsCount: 2, readiness: null, ...over };
  }
  it("shows one calm line linking to Applications", () => {
    render(h(TodayView, todayProps({ overdueCount: 2 })));
    const line = document.querySelector("[data-overdue]") as HTMLElement;
    expect(line.textContent).toBe("2 applications have a deadline that has passed. Open them to update or park them.");
    expect(line.querySelector("a")?.getAttribute("href")).toBe("/find/applications");
  });
  it("shows nothing when none is overdue", () => {
    render(h(TodayView, todayProps({ overdueCount: 0 })));
    expect(document.querySelector("[data-overdue]")).toBeNull();
  });
});
