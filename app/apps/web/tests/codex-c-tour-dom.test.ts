// @vitest-environment jsdom
import React from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { act, fireEvent, screen } from "@testing-library/react";
import { TourProvider } from "@/components/tour/TourProvider";
import { TourTrigger } from "@/components/tour/TourTrigger";
import { revealInCard } from "@/components/tour/useFocusTrap";
import { tourCanScroll } from "@/components/tour/useScrollLock";
import { browserTourStore, clearMemoryTourStoreForTests, seenHowOf, tourKey } from "@/lib/tour/storage";
import type { TourDeps, TourEventName, TourEventProps } from "@/lib/tour/types";
import {
  installMockBrowserEnv,
  installReactGlobal,
  JOURNEY_STATES,
  makeDomRect,
  mountTodayFixture,
  resetTourDom,
  setVisibilityState,
} from "./helpers/tour-dom";

// Codex integrated audit, Batch C, on the screen: findings 36, 37, 38, 39 and 40.
// The provider, trigger, card, focus trap and scroll lock are the real ones, rendered in jsdom over the real Today view.

let mockPathname = "/today";
vi.mock("next/link", async () => (await import("./helpers/tour-mocks")).createNextLinkMock());
vi.mock("next/navigation", () => ({
  useRouter: () => ({ push: vi.fn() }),
  usePathname: () => mockPathname,
}));
vi.mock("@/app/(app)/today/actions", async () => (await import("./helpers/tour-mocks")).createWeekActionsMock());
vi.mock("@/lib/phase2b-client", async () => (await import("./helpers/tour-mocks")).createCelebrationClientMock());

type Tracked = { name: TourEventName; props: TourEventProps };

function mountToday(userId: string, deps: Partial<TourDeps> = {}) {
  const events: Tracked[] = [];
  const navigate = vi.fn();
  const view = mountTodayFixture(JOURNEY_STATES.emptyActive, {
    wrapper: (node) =>
      React.createElement(TourProvider, {
        user: { id: userId, firstName: "Ash" },
        deps: {
          track: (name: TourEventName, props: TourEventProps) => void events.push({ name, props }),
          navigate,
          pathname: () => mockPathname,
          ...deps,
        },
        children: [React.createElement(TourTrigger, { key: "t", onboardingComplete: true }), node],
      }),
  });
  return { ...view, events, navigate };
}

function tick(ms: number) {
  act(() => {
    vi.advanceTimersByTime(ms);
  });
}

function setTabVisibility(value: DocumentVisibilityState) {
  act(() => {
    setVisibilityState(value);
    document.dispatchEvent(new Event("visibilitychange"));
  });
}

function goToFinishCard() {
  act(() => {
    fireEvent.click(screen.getByRole("button", { name: "Show me around" }));
  });
  for (let i = 0; i < 5; i++) {
    act(() => {
      fireEvent.click(screen.getByRole("button", { name: "Next" }));
    });
  }
}

function storedHow(userId: string) {
  return seenHowOf(window.localStorage.getItem(tourKey(userId)));
}

function otherTabWrote(userId: string, how: string) {
  act(() => {
    window.dispatchEvent(
      new StorageEvent("storage", {
        key: tourKey(userId),
        newValue: JSON.stringify({ v: 1, at: 1, how, step: 0 }),
        storageArea: window.localStorage,
      }),
    );
  });
}

// jsdom has no layout, so scroll geometry is given by hand. scrollTop and scrollLeft are made plain writable values.
function giveScroll(el: HTMLElement, o: { scrollHeight?: number; clientHeight?: number; scrollWidth?: number; clientWidth?: number; scrollTop?: number; scrollLeft?: number }) {
  const set = (name: string, value: number, writable = false) => Object.defineProperty(el, name, { configurable: true, writable, value });
  set("scrollHeight", o.scrollHeight ?? 100);
  set("clientHeight", o.clientHeight ?? 100);
  set("scrollWidth", o.scrollWidth ?? 100);
  set("clientWidth", o.clientWidth ?? 100);
  set("scrollTop", o.scrollTop ?? 0, true);
  set("scrollLeft", o.scrollLeft ?? 0, true);
}

function touch(target: Element, type: "touchstart" | "touchmove", x: number, y: number): Event {
  const event = new Event(type, { bubbles: true, cancelable: true });
  Object.defineProperty(event, "touches", { value: [{ clientX: x, clientY: y }] });
  target.dispatchEvent(event);
  return event;
}

beforeEach(() => {
  installReactGlobal();
  clearMemoryTourStoreForTests();
  mockPathname = "/today";
  window.history.replaceState(null, "", "/today");
  installMockBrowserEnv();
  setVisibilityState("visible");
  vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout", "requestAnimationFrame", "cancelAnimationFrame"] });
});

afterEach(() => {
  vi.useRealTimers();
  resetTourDom();
});

describe("finding 36: an open tour is not opened a second time", () => {
  it("records the tour as seen the moment it opens, so a refresh while it is open does not open it again", () => {
    const first = mountToday("u-refresh");
    tick(500);
    expect(screen.getByRole("dialog")).toBeTruthy();
    // Written at open, before any dismissal.
    expect(storedHow("u-refresh")).toBe("opened");
    expect(browserTourStore().hasSeen("u-refresh")).toBe(true);

    // The page goes away with the tour still open (a refresh), then loads again for the same account. A reload
    // empties memory, so only what was written to storage can stop the second opening.
    first.unmount();
    clearMemoryTourStoreForTests();
    expect(storedHow("u-refresh")).toBe("opened");

    const second = mountToday("u-refresh");
    tick(1000);
    expect(screen.queryByRole("dialog")).toBeNull();
    expect(first.events.filter((e) => e.name === "tour_started")).toHaveLength(1);
    expect(second.events).toHaveLength(0);
  });

  it("replaces the opened record with how the tour ended", () => {
    mountToday("u-ended");
    tick(500);
    expect(storedHow("u-ended")).toBe("opened");
    act(() => {
      fireEvent.click(screen.getByRole("button", { name: "Skip tour" }));
    });
    expect(storedHow("u-ended")).toBe("skipped");
  });

  it("drops a start still waiting in this tab once another tab has opened the tour", () => {
    const view = mountToday("u-two-tabs");
    tick(20); // the target is found and the 400 ms wait has begun
    expect(screen.queryByRole("dialog")).toBeNull();
    otherTabWrote("u-two-tabs", "opened");
    tick(1000);
    expect(screen.queryByRole("dialog")).toBeNull();
    expect(view.events).toHaveLength(0);
  });

  it("keeps a tour that is already open when another tab only opened one, and closes it when that tab is dismissed", () => {
    const view = mountToday("u-both-open");
    tick(500);
    expect(screen.getByRole("dialog")).toBeTruthy();

    otherTabWrote("u-both-open", "opened");
    expect(screen.getByRole("dialog")).toBeTruthy();

    otherTabWrote("u-both-open", "skipped");
    expect(screen.queryByRole("dialog")).toBeNull();
    // Closing in step with the other tab is not this tab's skip.
    expect(view.events.map((e) => e.name)).not.toContain("tour_skipped");
  });

  it("does not record anything for the preview", () => {
    const events: Tracked[] = [];
    mountTodayFixture(JOURNEY_STATES.emptyActive, {
      wrapper: (node) =>
        React.createElement(TourProvider, {
          user: { id: "u-preview", firstName: "Ash" },
          mode: "preview",
          deps: { store: browserTourStore(), track: (name: TourEventName, props: TourEventProps) => void events.push({ name, props }), pathname: () => mockPathname },
          children: [React.createElement(TourTrigger, { key: "t", onboardingComplete: true }), node],
        }),
    });
    tick(500);
    expect(screen.getByRole("dialog")).toBeTruthy();
    expect(window.localStorage.getItem(tourKey("u-preview"))).toBeNull();
    expect(events).toHaveLength(0);
  });
});

describe("finding 37: switching tabs does not discard an explicit replay", () => {
  it("opens the replay when the member comes back to the tab, although the replay parameter is already gone", () => {
    // The member has seen the tour before, then chose Take the tour.
    browserTourStore().markSeen("u-replay", { at: 1, how: "completed", step: 6 });
    window.history.replaceState(null, "", "/today?tour=1");
    const view = mountToday("u-replay");
    expect(window.location.search).toBe("");

    tick(20); // inside the 400 ms wait
    setTabVisibility("hidden");
    tick(2000);
    expect(screen.queryByRole("dialog")).toBeNull();
    expect(view.events).toHaveLength(0);

    setTabVisibility("visible");
    tick(500);
    expect(screen.getByRole("dialog")).toBeTruthy();
    expect(view.events[0]).toEqual({ name: "tour_started", props: { step: 0, id: "welcome", kind: "replay" } });
  });

  it("survives the tab being hidden more than once, and still never opens while hidden", () => {
    browserTourStore().markSeen("u-replay-twice", { at: 1, how: "skipped", step: 1 });
    window.history.replaceState(null, "", "/today?tour=1");
    const view = mountToday("u-replay-twice");

    tick(20);
    setTabVisibility("hidden");
    tick(600);
    setTabVisibility("visible");
    tick(100); // back, and inside the wait again
    setTabVisibility("hidden");
    tick(5000);
    expect(screen.queryByRole("dialog")).toBeNull();

    setTabVisibility("visible");
    tick(500);
    expect(screen.getByRole("dialog")).toBeTruthy();
    expect(view.events.filter((e) => e.name === "tour_started")).toHaveLength(1);
  });

  it("keeps a first automatic start too, and gives it up when the member leaves Today meanwhile", () => {
    const view = mountToday("u-auto-hidden");
    tick(20);
    setTabVisibility("hidden");
    tick(1000);
    expect(screen.queryByRole("dialog")).toBeNull();

    // Leaving the page cancels the waiting request for good.
    view.unmount();
    setTabVisibility("visible");
    tick(1000);
    expect(screen.queryByRole("dialog")).toBeNull();
    expect(storedHow("u-auto-hidden")).toBeNull();

    const again = mountToday("u-auto-hidden");
    tick(500);
    expect(screen.getByRole("dialog")).toBeTruthy();
    expect(again.events[0]?.props.kind).toBe("auto");
  });
});

describe("finding 38: dismissing the tour returns focus to where the member was", () => {
  function openFromMeLink(userId: string) {
    const view = mountToday(userId);
    const opener = document.querySelector<HTMLElement>('a[data-tour="me"]');
    if (!opener) throw new Error("the fixture has no Me link");
    opener.focus();
    expect(document.activeElement).toBe(opener);
    tick(500);
    expect(screen.getByRole("dialog")).toBeTruthy();
    // While the tour is open the trap holds focus inside it.
    expect(document.activeElement).toBe(screen.getByRole("button", { name: "Show me around" }));
    return { ...view, opener };
  }

  it("puts focus back on the opener after Escape, not on the page body", () => {
    const { opener } = openFromMeLink("u-focus-esc");
    act(() => {
      fireEvent.keyDown(document, { key: "Escape" });
    });
    expect(screen.queryByRole("dialog")).toBeNull();
    expect(document.activeElement).toBe(opener);
    expect(document.activeElement).not.toBe(document.body);
  });

  it("puts focus back on the opener after Skip tour", () => {
    const { opener } = openFromMeLink("u-focus-skip");
    act(() => {
      fireEvent.click(screen.getByRole("button", { name: "Skip tour" }));
    });
    expect(screen.queryByRole("dialog")).toBeNull();
    expect(document.activeElement).toBe(opener);
  });

  it("puts focus back on the opener after Close tour on the last card", () => {
    const { opener } = openFromMeLink("u-focus-close");
    goToFinishCard();
    act(() => {
      fireEvent.click(screen.getByRole("button", { name: "Close tour" }));
    });
    expect(screen.queryByRole("dialog")).toBeNull();
    expect(document.activeElement).toBe(opener);
  });

  it("falls back to the Start link when there was no opener, and closes once for a repeated Escape", () => {
    const view = mountToday("u-focus-none");
    tick(500);
    act(() => {
      fireEvent.keyDown(document, { key: "Escape" });
      fireEvent.keyDown(document, { key: "Escape" });
    });
    expect(screen.queryByRole("dialog")).toBeNull();
    expect(document.activeElement).toBe(document.querySelector('a[data-tour="first-task"]'));
    expect(view.events.filter((e) => e.name === "tour_skipped")).toHaveLength(1);
  });
});

describe("finding 39: the last card can be dismissed and can go back by touch", () => {
  it("shows Close tour, Back and Let's go on the finish card", () => {
    mountToday("u-finish-controls");
    tick(500);
    goToFinishCard();
    const card = document.querySelector(".obt-tour-card");
    const names = Array.from(card?.querySelectorAll("button") ?? []).map((b) => b.textContent);
    expect(names).toEqual(["Close tour", "Back", "Let's go"]);
  });

  it("Close tour leaves the member on Today: no navigation, and the tour counts as seen", () => {
    const view = mountToday("u-finish-close");
    tick(500);
    goToFinishCard();
    act(() => {
      fireEvent.click(screen.getByRole("button", { name: "Close tour" }));
    });
    expect(screen.queryByRole("dialog")).toBeNull();
    expect(view.navigate).not.toHaveBeenCalled();
    expect(storedHow("u-finish-close")).toBe("skipped");
    expect(view.events.at(-1)).toEqual({ name: "tour_skipped", props: { step: 6, id: "finish", kind: "auto", how: "skipped" } });
    expect(view.events.map((e) => e.name)).not.toContain("tour_completed");
  });

  it("Back on the finish card returns to the card before it", () => {
    const view = mountToday("u-finish-back");
    tick(500);
    goToFinishCard();
    act(() => {
      fireEvent.click(screen.getByRole("button", { name: "Back" }));
    });
    expect(screen.getByText("5 of 6")).toBeTruthy();
    expect(screen.getByRole("button", { name: "Skip tour" })).toBeTruthy();
    expect(screen.getByRole("button", { name: "Next" })).toBeTruthy();
    expect(view.navigate).not.toHaveBeenCalled();
  });

  it("Let's go still hands off to the next step", () => {
    const view = mountToday("u-finish-go");
    tick(500);
    goToFinishCard();
    act(() => {
      fireEvent.click(screen.getByRole("button", { name: "Let's go" }));
    });
    expect(view.navigate).toHaveBeenCalledWith("/find/idea-lab");
    expect(storedHow("u-finish-go")).toBe("completed");
  });
});

describe("finding 40: controls pushed out of view by pinch zoom can be reached", () => {
  function openTightCard(userId: string) {
    mountToday(userId);
    tick(500);
    act(() => {
      fireEvent.click(screen.getByRole("button", { name: "Show me around" }));
    });
    const card = document.querySelector<HTMLElement>(".obt-tour-card");
    const text = document.querySelector<HTMLElement>(".obt-tour-text");
    if (!card || !text) throw new Error("the tour card is missing");
    // 5x zoom: the card is 125px tall, its three wrapped controls need far more. The text itself fits.
    giveScroll(card, { scrollHeight: 300, clientHeight: 125 });
    giveScroll(text, { scrollHeight: 40, clientHeight: 40 });
    return { card, text, next: screen.getByRole("button", { name: "Next" }), skip: screen.getByRole("button", { name: "Skip tour" }) };
  }

  it("lets one finger scroll the card from its controls, and still blocks the page behind", () => {
    const { card, next } = openTightCard("u-zoom-touch");

    // A finger on the controls, moving up: the card has further to scroll, so the move is left to the browser.
    touch(next, "touchstart", 30, 100);
    expect(touch(next, "touchmove", 30, 80).defaultPrevented).toBe(false);

    // At the end of the card the same move would scroll the page, so it is stopped.
    card.scrollTop = 175;
    touch(next, "touchstart", 30, 100);
    expect(touch(next, "touchmove", 30, 80).defaultPrevented).toBe(true);
    // The other way is open again from there.
    touch(next, "touchstart", 30, 80);
    expect(touch(next, "touchmove", 30, 100).defaultPrevented).toBe(false);

    // Outside the card nothing scrolls while the tour is open.
    card.scrollTop = 0;
    touch(document.body, "touchstart", 10, 100);
    expect(touch(document.body, "touchmove", 10, 80).defaultPrevented).toBe(true);
  });

  it("lets the card scroll sideways to a control wider than the visible viewport", () => {
    const { card, skip } = openTightCard("u-zoom-sideways");
    giveScroll(card, { scrollHeight: 125, clientHeight: 125, scrollWidth: 160, clientWidth: 67 });
    touch(skip, "touchstart", 60, 50);
    expect(touch(skip, "touchmove", 30, 52).defaultPrevented).toBe(false);
    // Nothing to scroll up or down in this card, so a vertical move is stopped.
    touch(skip, "touchstart", 60, 50);
    expect(touch(skip, "touchmove", 61, 20).defaultPrevented).toBe(true);
  });

  it("lets the wheel scroll the card from its controls", () => {
    const { next } = openTightCard("u-zoom-wheel");
    const inside = new WheelEvent("wheel", { deltaY: 60, cancelable: true, bubbles: true });
    next.dispatchEvent(inside);
    expect(inside.defaultPrevented).toBe(false);
    const outside = new WheelEvent("wheel", { deltaY: 60, cancelable: true, bubbles: true });
    document.body.dispatchEvent(outside);
    expect(outside.defaultPrevented).toBe(true);
  });

  it("scrolls the text first and then the card around it", () => {
    const { card, text } = openTightCard("u-zoom-chain");
    giveScroll(text, { scrollHeight: 90, clientHeight: 40 });
    const line = text.querySelector("p") ?? text;
    expect(tourCanScroll(line, text, 0, 20)).toBe(true);
    text.scrollTop = 50; // the text is at its end, the card is not
    expect(tourCanScroll(line, text, 0, 20)).toBe(true);
    card.scrollTop = 175; // both at their end
    expect(tourCanScroll(line, text, 0, 20)).toBe(false);
    expect(tourCanScroll(document.body, text, 0, 20)).toBe(false);
  });

  it("brings the control that takes focus into view inside the card", () => {
    const { card, next, skip } = openTightCard("u-zoom-tab");
    const rect = (el: HTMLElement, top: number, height: number) =>
      Object.defineProperty(el, "getBoundingClientRect", { configurable: true, value: () => makeDomRect(top, 4, 59, height) });
    rect(card, 4, 125);
    rect(skip, 150, 44); // below the bottom edge of the card (129)
    rect(next, 250, 44);
    expect(document.activeElement).toBe(next);
    act(() => {
      fireEvent.keyDown(document, { key: "Tab" });
    });
    expect(document.activeElement).toBe(skip);
    expect(card.scrollTop).toBe(150 + 44 - 129 + 8);

    // The helper on its own: a control above the top edge scrolls the card back up, one in view moves nothing.
    card.scrollTop = 100;
    rect(skip, -20, 44);
    revealInCard(card, skip);
    expect(card.scrollTop).toBe(100 - (4 + 20) - 8);
    rect(skip, 40, 44);
    card.scrollTop = 30;
    revealInCard(card, skip);
    expect(card.scrollTop).toBe(30);
  });

  it("starts each new card at its first line", () => {
    const { card, text, next } = openTightCard("u-zoom-reset");
    card.scrollTop = 120;
    text.scrollTop = 15;
    act(() => {
      fireEvent.click(next);
    });
    expect(screen.getByText("2 of 6")).toBeTruthy();
    expect(card.scrollTop).toBe(0);
    expect(text.scrollTop).toBe(0);
  });

  it("scrolls the card with the arrow keys when the text has nothing left to scroll", () => {
    const { card } = openTightCard("u-zoom-keys");
    act(() => {
      fireEvent.keyDown(document, { key: "ArrowDown" });
    });
    expect(card.scrollTop).toBe(40);
    act(() => {
      fireEvent.keyDown(document, { key: "End" });
    });
    expect(card.scrollTop).toBe(300);
    act(() => {
      fireEvent.keyDown(document, { key: "Home" });
    });
    expect(card.scrollTop).toBe(0);
  });
});
