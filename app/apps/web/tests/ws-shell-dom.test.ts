// @vitest-environment jsdom
import React from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { act, cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";

const mocks = vi.hoisted(() => ({ path: { current: "/find/pitch" }, refresh: vi.fn(), skip: vi.fn() }));
vi.mock("next/link", async () => (await import("./helpers/tour-mocks")).createNextLinkMock());
vi.mock("next/navigation", () => ({ usePathname: () => mocks.path.current, useRouter: () => ({ refresh: mocks.refresh, push: vi.fn() }) }));
vi.mock("@/lib/workspace/field-actions", () => ({ skipStep: mocks.skip }));

import { AppShell } from "@/components/AppShell";
import { UiModeProvider } from "@/components/ui/GuidedHint";
import { revealInScrollBox } from "@/components/tour/useSpotlight";
import { STAGES, STEPS } from "@/lib/workspace/steps";
import type { StepView, WorkspaceView } from "@/lib/workspace/types";

// The five-stage shell: rail, next-step bar, drawer and kicker, and the old layout when no view is passed.

const h = React.createElement;
// Loose prop types: the tests pass props by name, the way the layout does.
const Shell = AppShell as React.ComponentType<Record<string, unknown>>;
const Mode = UiModeProvider as React.ComponentType<Record<string, unknown>>;
beforeEach(() => { vi.stubGlobal("React", React); mocks.path.current = "/find/pitch"; mocks.refresh.mockReset(); mocks.skip.mockReset(); });
afterEach(() => { cleanup(); vi.unstubAllGlobals(); });

// Six of sixteen done, the Pitch Pack next (position 7), What's new carries a badge, Practice timer is half done.
function view(over: Partial<WorkspaceView> = {}): WorkspaceView {
  const doneKeys = new Set(["idea", "promise", "brief", "outline", "script", "events"]);
  const stages = STAGES.map((st) => {
    const steps: StepView[] = STEPS.filter((s) => s.stage === st.key).map((s) => ({
      key: s.key, code: s.code, label: s.label, href: s.href, membersOnly: s.membersOnly, auto: s.key === "memorize",
      state: doneKeys.has(s.key) ? "done" : s.key === "timer" ? "partial" : "todo", percent: doneKeys.has(s.key) ? 100 : s.key === "timer" ? 50 : 0,
      isNext: s.key === "pitch", ...(s.key === "whats_new" ? { badge: 3 } : {}),
    }));
    return { key: st.key, number: st.number, label: st.label, percent: 40, steps };
  });
  return {
    talkId: "11111111-1111-4111-8111-111111111111", stages, done: 6, total: 16, percent: 37, firstName: "Sam", memberAccess: true,
    next: { step: "pitch", code: "L3", label: "Pitch Pack", title: "Write your Pitch Pack", href: "/find/pitch", minutes: 15, position: 7, skippable: true },
    ...over,
  };
}
const mount = (workspace?: WorkspaceView | null, props: Record<string, unknown> = {}) =>
  render(h(Mode, { mode: "guided" }, h(Shell, { featureFlags: [], workspace, ...props }, h("h1", null, "Page title"))));
const rail = () => document.querySelector('nav[aria-label="Main"][class*="fixed inset-y-0"]') as HTMLElement;
const bar = () => document.querySelector("[data-next-bar]") as HTMLElement | null;

describe("workspace shell: the rail", () => {
  it("the tour brings a row that is out of sight into view inside the rail, and leaves a visible one alone", () => {
    mount(view());
    const box = document.querySelector<HTMLElement>("[data-stage-scroll]")!;
    const row = rail().querySelector<HTMLElement>('[data-tour="journey"]')!;
    const at = (top: number, height: number) => ({ top, height, bottom: top + height, left: 0, right: 200, width: 200, x: 0, y: top, toJSON: () => ({}) }) as DOMRect;
    // The rail box shows 162 to 696; the row starts at 986 and moves up as the box scrolls.
    vi.spyOn(box, "getBoundingClientRect").mockReturnValue(at(162, 534));
    vi.spyOn(row, "getBoundingClientRect").mockImplementation(() => at(986 - box.scrollTop, 44));
    vi.spyOn(row, "getClientRects").mockReturnValue([at(986, 44)] as unknown as DOMRectList);
    revealInScrollBox(document, "journey");
    const r = row.getBoundingClientRect();
    expect(r.top).toBeGreaterThanOrEqual(162);
    expect(r.bottom).toBeLessThanOrEqual(696);
    const settled = box.scrollTop;
    revealInScrollBox(document, "journey");
    expect(box.scrollTop).toBe(settled);
  });
  it("prints the progress line and five numbered stage headings", () => {
    mount(view());
    const r = within(rail());
    expect(r.getByText("37% done · 6 of 16 completed")).toBeTruthy();
    const bars = r.getAllByRole("progressbar");
    expect(bars).toHaveLength(1);
    expect(bars[0].getAttribute("aria-valuenow")).toBe("37");
    expect(bars[0].getAttribute("aria-valuetext")).toBe("37% done · 6 of 16 completed");
    const headings = r.getAllByRole("heading", { level: 2 }).map((n) => n.textContent);
    expect(headings).toEqual(["1. START40%", "2. BUILD YOUR TALK40%", "3. LAND THE STAGE40%", "4. YOUR PLAN40%", "5. KEEP IT CURRENT40%"]);
    expect(r.getByRole("link", { name: "Home" }).getAttribute("href")).toBe("/today");
  });
  it("names every row with its code, label and state, and marks the open step", () => {
    mount(view());
    const r = within(rail());
    expect(r.getAllByRole("link").filter((a) => a.getAttribute("data-step"))).toHaveLength(18);
    expect(r.getByRole("link", { name: "S2 Speaker Promise, done" })).toBeTruthy();
    expect(r.getByRole("link", { name: "T6 Practice timer, 50% done" })).toBeTruthy();
    expect(r.getByRole("link", { name: "L3 Pitch Pack, not started, next step" }).getAttribute("aria-current")).toBe("page");
    expect(r.getByRole("link", { name: "T5 Memorize, Not needed for your path" })).toBeTruthy();
    // Not counted, so no state and no empty ring that could never be filled.
    expect(r.getByRole("link", { name: "K1 What's new, 3 new" }).querySelector(".rounded-full.border-2")).toBeNull();
    expect(r.getByRole("link", { name: "P4 Your journey" }).querySelector(".rounded-full.border-2")).toBeNull();
    expect(r.getByRole("link", { name: "P1 Readiness Scorecard, not started" }).querySelector(".rounded-full.border-2")).toBeTruthy();
    expect(rail().querySelectorAll('[aria-current="page"]')).toHaveLength(1);
  });
  it("tags the member-only rows Members for a free member and not for a paying one", () => {
    mount(view({ memberAccess: false }));
    const r = within(rail());
    expect(r.getByRole("link", { name: "S2 Speaker Promise, done, Members" })).toBeTruthy();
    expect(r.getAllByText("Members")).toHaveLength(STEPS.filter((s) => s.membersOnly).length);
    expect(r.queryByRole("link", { name: "S1 Your idea, done, Members" })).toBeNull();
    cleanup();
    mount(view({ memberAccess: true }));
    expect(within(rail()).queryAllByText("Members")).toHaveLength(0);
  });
  it("scrolls inside the rail: one scroll box carries the pillars mark, the P4 row carries the journey mark", () => {
    mount(view());
    const box = rail().querySelector("[data-stage-scroll]") as HTMLElement;
    expect(box.className).toMatch(/overflow-y-auto/);
    expect(box.className).toMatch(/min-h-0/);
    expect(box.className).toMatch(/overscroll-contain/);
    expect(box.getAttribute("data-tour")).toBe("pillars");
    expect(document.querySelectorAll('[data-tour="journey"]')).toHaveLength(2);   // the rail row and the phone tab
    const marked = rail().querySelector('[data-tour="journey"]') as HTMLElement;
    expect(marked.getAttribute("data-step")).toBe("journey");
    expect(within(rail()).getByRole("link", { name: /Wordmark|One Big Talk/ })).toBeTruthy();
    expect(within(rail()).getByRole("link", { name: "My account" })).toBeTruthy();
  });
  it("centers the open row inside the rail's own scroll box and never scrolls the page", () => {
    const dims = { scrollHeight: 1000, clientHeight: 300, offsetTop: 700, offsetHeight: 44 };
    const saved = Object.entries(dims).map(([k]) => [k, Object.getOwnPropertyDescriptor(HTMLElement.prototype, k)] as const);
    for (const [k, v] of Object.entries(dims)) Object.defineProperty(HTMLElement.prototype, k, { value: v, configurable: true });
    const scrollTo = vi.fn();
    const old = HTMLElement.prototype.scrollTo;
    HTMLElement.prototype.scrollTo = scrollTo as unknown as typeof old;
    const pageScroll = vi.spyOn(window, "scrollTo").mockImplementation(() => {});
    try {
      mount(view());
      expect(scrollTo).toHaveBeenCalledWith({ top: 700 - (300 - 44) / 2 });
      expect(pageScroll).not.toHaveBeenCalled();
    } finally {
      HTMLElement.prototype.scrollTo = old;
      for (const [k, d] of saved) { if (d) Object.defineProperty(HTMLElement.prototype, k, d); else delete (HTMLElement.prototype as unknown as Record<string, unknown>)[k]; }
    }
  });
});

describe("workspace shell: the next-step bar", () => {
  it("reads NEXT STEP, the position of the total, and offers one primary link", () => {
    mocks.path.current = "/find/applications";
    mount(view());
    const b2 = within(bar()!);
    expect(b2.getByText("NEXT STEP · 7 OF 16")).toBeTruthy();
    expect(b2.getByText("Write your Pitch Pack")).toBeTruthy();
    const links = b2.getAllByRole("link");
    expect(links).toHaveLength(1);
    expect(links[0].textContent).toContain("Open Pitch Pack");
    expect(links[0].getAttribute("href")).toBe("/find/pitch");
    expect(b2.getByRole("button", { name: "Not now" })).toBeTruthy();
  });
  it("reads THIS STEP with no link on the step's own page", () => {
    mount(view());
    const b = within(bar()!);
    expect(b.getByText("THIS STEP · 7 OF 16")).toBeTruthy();
    expect(b.queryAllByRole("link")).toHaveLength(0);
  });
  it("says Start this step when the next action is not a registry step", () => {
    mount(view({ next: { step: null, code: null, label: "Applications", title: "Follow up today", href: "/find/applications/abc", minutes: 5, position: 7, skippable: false } }));
    const link = within(bar()!).getByRole("link");
    expect(link.textContent).toContain("Start this step");
    expect(link.getAttribute("href")).toBe("/find/applications/abc");
    expect(within(bar()!).queryByRole("button", { name: "Not now" })).toBeNull();
  });
  it("reads ALL 16 DONE with a link to What's new when nothing is left", () => {
    mount(view({ next: null, done: 16, percent: 100 }));
    const b = within(bar()!);
    expect(b.getByText("ALL 16 DONE")).toBeTruthy();
    expect(b.getByRole("link", { name: /What's new/ }).getAttribute("href")).toBe("/journey/whats-new");
  });
  it.each(["/today", "/journey", "/journey/", "/admin", "/admin/members", "/curate", "/me/plan", "/reviews", "/deliver/print/cue-cards"])("is not shown on %s", (p) => {
    mocks.path.current = p;
    mount(view());
    expect(bar()).toBeNull();
  });
  it.each(["/journey/checklist", "/journey/scorecard", "/me-too", "/find/pitch"])("is shown on %s", (p) => {
    mocks.path.current = p;
    mount(view());
    expect(bar()).not.toBeNull();
  });
  it("sits between the rail and the content, below the header, and scrolls with the page on a phone", () => {
    mount(view());
    const order = Array.from(document.querySelectorAll("a.skip-link, header, nav[aria-label='Main'], [data-next-bar], main"));
    const names = order.map((n) => n.tagName === "A" ? "skip" : n.tagName === "HEADER" ? "header" : n.tagName === "MAIN" ? "main" : n.hasAttribute("data-next-bar") ? "bar" : n.getAttribute("class")?.includes("fixed inset-y-0") ? "rail" : "tabs");
    expect(names.slice(0, 5)).toEqual(["skip", "header", "rail", "bar", "main"]);
    const cls = bar()!.className;
    expect(cls).toMatch(/\bsm:sticky\b/);
    expect(cls).not.toMatch(/(^|\s)sticky\b/);
    expect(cls).toMatch(/\bz-20\b/);
  });
  it("Not now saves the skip once, refreshes the page, and ignores a second press while busy", async () => {
    let finish!: (v: { ok: true }) => void;
    mocks.skip.mockReturnValue(new Promise((r) => { finish = r; }));
    mocks.path.current = "/find/applications";
    mount(view());
    const btn = screen.getByRole("button", { name: "Not now" });
    fireEvent.click(btn);
    fireEvent.click(btn);
    expect(mocks.skip).toHaveBeenCalledTimes(1);
    expect(mocks.skip).toHaveBeenCalledWith("11111111-1111-4111-8111-111111111111", "pitch", true);
    expect((screen.getByRole("button", { name: /Saving/ }) as HTMLButtonElement).disabled).toBe(true);
    expect(mocks.refresh).not.toHaveBeenCalled();
    await act(async () => { finish({ ok: true }); });
    await waitFor(() => expect(mocks.refresh).toHaveBeenCalledTimes(1));
    expect((screen.getByRole("button", { name: "Not now" }) as HTMLButtonElement).disabled).toBe(false);
  });
  it("shows the reason when the skip is refused, and does not refresh", async () => {
    mocks.skip.mockResolvedValue({ ok: false, code: "SAVE_FAILED", message: "Could not save that. Try again." });
    mocks.path.current = "/find/applications";
    mount(view());
    fireEvent.click(screen.getByRole("button", { name: "Not now" }));
    expect((await screen.findByRole("alert")).textContent).toContain("Could not save that. Try again.");
    expect(mocks.refresh).not.toHaveBeenCalled();
  });
});

describe("workspace shell: the steps drawer", () => {
  const open = () => { fireEvent.click(screen.getByRole("button", { name: "Steps" })); return screen.getByRole("dialog", { name: "Your steps" }); };
  it("opens from Steps with the same list, and keeps the rail's marks and ids to itself", () => {
    mount(view());
    const dialog = open();
    expect(within(dialog).getAllByRole("heading", { level: 2 })).toHaveLength(5);
    expect(within(dialog).getByRole("link", { name: "L3 Pitch Pack, not started, next step" })).toBeTruthy();
    expect(dialog.querySelectorAll("[data-tour]")).toHaveLength(0);
    const ids = Array.from(document.querySelectorAll("[id]")).map((n) => n.id);
    expect(new Set(ids).size).toBe(ids.length);
    expect(document.querySelectorAll('[data-tour="pillars"]').length).toBeGreaterThan(0);
    expect(dialog.closest("[data-stage-drawer]")).not.toBeNull();
  });
  it("closes on Escape and returns focus to the Steps button", () => {
    mount(view());
    const opener = screen.getByRole("button", { name: "Steps" });
    open();
    fireEvent.keyDown(document, { key: "Escape" });
    expect(screen.queryByRole("dialog")).toBeNull();
    expect(document.activeElement).toBe(opener);
  });
  it("closes on Close and on a press on the backdrop, but not on a press inside the panel", () => {
    mount(view());
    let dialog = open();
    fireEvent.click(dialog);
    expect(screen.queryByRole("dialog")).not.toBeNull();
    fireEvent.click(within(dialog).getByRole("button", { name: "Close" }));
    expect(screen.queryByRole("dialog")).toBeNull();
    dialog = open();
    fireEvent.click(dialog.parentElement as HTMLElement);
    expect(screen.queryByRole("dialog")).toBeNull();
  });
  it("closes after a link is followed and after the path changes", () => {
    const { rerender } = mount(view());
    let dialog = open();
    fireEvent.click(within(dialog).getByRole("link", { name: /S1 Your idea/ }));
    expect(screen.queryByRole("dialog")).toBeNull();
    dialog = open();
    mocks.path.current = "/write/brief";
    rerender(h(Mode, { mode: "guided" }, h(Shell, { featureFlags: [], workspace: view() }, h("h1", null, "Page title"))));
    expect(screen.queryByRole("dialog")).toBeNull();
  });
  it("closes and frees the page when the screen turns wide while it is open", () => {
    const listeners = new Set<() => void>();
    const wide = { matches: false, addEventListener: (_: string, f: () => void) => listeners.add(f), removeEventListener: (_: string, f: () => void) => listeners.delete(f) };
    vi.stubGlobal("matchMedia", () => wide);
    mount(view());
    fireEvent.click(screen.getByRole("button", { name: "Steps" }));
    expect(document.querySelector("main")!.hasAttribute("inert")).toBe(true);
    act(() => { wide.matches = true; for (const f of [...listeners]) f(); });
    expect(screen.queryByRole("dialog")).toBeNull();
    expect(document.querySelector("main")!.hasAttribute("inert")).toBe(false);
    expect(document.body.style.overflow).not.toBe("hidden");
  });
  it("traps Tab inside while open and makes the page behind inert", () => {
    mount(view());
    const dialog = open();
    expect(dialog.contains(document.activeElement)).toBe(true);
    expect(document.querySelector("header")!.closest("[inert]")).not.toBeNull();
    const links = within(dialog).getAllByRole("link");
    (links[links.length - 1] as HTMLElement).focus();
    fireEvent.keyDown(document, { key: "Tab" });
    expect(dialog.contains(document.activeElement)).toBe(true);
  });
  it("is still reachable from a compact Steps row where the bar is hidden", () => {
    mocks.path.current = "/today";
    mount(view());
    expect(bar()).toBeNull();
    expect(document.querySelector("[data-steps-row]")).not.toBeNull();
    expect(open()).toBeTruthy();
  });
  it("has no Steps row on staff screens", () => {
    mocks.path.current = "/admin";
    mount(view(), { admin: true });
    expect(screen.queryByRole("button", { name: "Steps" })).toBeNull();
  });
});

describe("workspace shell: the kicker, the guide line and the old layout", () => {
  it("puts the kicker first in main, as plain text and not a heading", () => {
    mocks.path.current = "/find/promise";
    mount(view());
    const main = document.querySelector("main") as HTMLElement;
    const kicker = main.firstElementChild as HTMLElement;
    expect(kicker.hasAttribute("data-step-kicker")).toBe(true);
    expect(kicker.textContent).toContain("STEP 1 · YOUR PROMISE");
    expect(kicker.textContent).toContain("S2");
    expect(kicker.textContent).toContain("Say who your talk is for");
    expect(kicker.querySelector("h1, h2, h3, [role=heading]")).toBeNull();
    expect(kicker.className).toMatch(/print:hidden/);
    expect(within(main).getAllByRole("heading")).toHaveLength(1);
  });
  it("shows no kicker on a screen that is not a step", () => {
    mocks.path.current = "/find/targets";
    mount(view());
    expect(document.querySelector("[data-step-kicker]")).toBeNull();
  });
  it("hides the old guide line in workspace mode and keeps it in the old layout", () => {
    mount(view());
    expect(document.querySelector("[data-guide-bar]")).toBeNull();
    cleanup();
    mount(null);
    expect(document.querySelector("[data-guide-bar]")).not.toBeNull();
    cleanup();
    mount(undefined);
    expect(document.querySelector("[data-guide-bar]")).not.toBeNull();
  });
  it("without a view keeps the six legacy rail links and none of the new parts", () => {
    mount(undefined);
    const links = within(rail()).getAllByRole("link").map((a) => a.getAttribute("href"));
    expect(links.slice(0, 7)).toEqual(["/today", "/today", "/journey", "/find/idea-lab", "/write/brief", "/deliver/memorize", "/amplify/launch"]);
    expect(bar()).toBeNull();
    expect(document.querySelector("[data-step-kicker]")).toBeNull();
    expect(document.querySelector("[data-stage-scroll]")).toBeNull();
    expect(screen.queryByRole("button", { name: "Steps" })).toBeNull();
  });
  it("leaves the free-plan message on the six new screens to their own panel, and keeps the notice on the older tools", () => {
    for (const p of ["/find/promise", "/find/avatar", "/journey/scorecard", "/journey/visibility", "/journey/plan", "/journey/whats-new", "/find/pitch"]) {
      mocks.path.current = p;
      mount(view({ memberAccess: false }), { memberAccess: false });
      expect(screen.queryByRole("note"), p).toBeNull();
      cleanup();
    }
    mocks.path.current = "/write/stories";
    mount(view({ memberAccess: false }), { memberAccess: false });
    expect(screen.getByRole("note").textContent).toContain("This is a member tool");
    cleanup();
    mount(view(), { memberAccess: true });
    expect(screen.queryByRole("note")).toBeNull();
  });
});
