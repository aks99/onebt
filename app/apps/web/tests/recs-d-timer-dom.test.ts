// @vitest-environment jsdom
import React from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { act, cleanup, fireEvent, render, screen } from "@testing-library/react";
import { PracticeTimer } from "@onebigtalk/ui";

// The practice timer keeps the screen awake while it runs, and in count-down it carries on past 0:00 and says so.

const h = React.createElement;
let now = 0;
let frames: FrameRequestCallback[] = [];
const sentinels: { released: boolean; release: () => Promise<void> }[] = [];
const request = vi.fn(async () => { const s = { released: false, release: async () => { s.released = true; } }; sentinels.push(s); return s; });
const flush = () => act(async () => { for (let i = 0; i < 8; i++) await Promise.resolve(); });
// Move the clock on and run the frame the timer asked for.
const advance = (seconds: number) => { now += seconds * 1000; act(() => { const f = frames; frames = []; f.forEach((cb) => cb(now)); }); };
const setVisibility = (state: "visible" | "hidden") => { Object.defineProperty(document, "visibilityState", { configurable: true, get: () => state }); document.dispatchEvent(new Event("visibilitychange")); };

beforeEach(() => {
  vi.stubGlobal("React", React);
  now = 0; frames = []; sentinels.length = 0; request.mockClear();
  vi.spyOn(performance, "now").mockImplementation(() => now);
  vi.stubGlobal("requestAnimationFrame", (cb: FrameRequestCallback) => { frames.push(cb); return frames.length; });
  vi.stubGlobal("cancelAnimationFrame", () => { frames = []; });
  Object.defineProperty(navigator, "wakeLock", { configurable: true, value: { request } });
});
afterEach(() => { cleanup(); vi.unstubAllGlobals(); vi.restoreAllMocks(); Reflect.deleteProperty(navigator, "wakeLock"); setVisibility("visible"); });

const mount = (over: Partial<React.ComponentProps<typeof PracticeTimer>> = {}) => {
  const onFinish = vi.fn(), onExit = vi.fn();
  render(h(PracticeTimer, { slotSeconds: 60, mode: "count_down", onFinish, onExit, ...over }));
  return { onFinish, onExit };
};
const start = () => fireEvent.click(screen.getByRole("button", { name: /^Start/ }));

describe("screen wake lock", () => {
  it("asks for the lock when the clock starts and gives it back on pause", async () => {
    mount();
    expect(request).not.toHaveBeenCalled();
    start(); await flush();
    expect(request).toHaveBeenCalledWith("screen");
    fireEvent.click(screen.getByRole("button", { name: /^Pause/ })); await flush();
    expect(sentinels[0].released).toBe(true);
  });

  it("asks again when the member comes back to the tab", async () => {
    mount();
    start(); await flush();
    setVisibility("hidden"); await flush();
    expect(request).toHaveBeenCalledTimes(1);
    setVisibility("visible"); await flush();
    expect(request).toHaveBeenCalledTimes(2);
  });

  it("does not ask while paused, and releases on finish and on unmount", async () => {
    const { onFinish } = mount({ slotSeconds: 600 });
    start(); await flush();
    advance(3);
    fireEvent.click(screen.getByRole("button", { name: /^Finish/ })); await flush();
    expect(onFinish).toHaveBeenCalled();
    expect(sentinels[0].released).toBe(true);
    request.mockClear();
    setVisibility("visible"); await flush();
    expect(request).not.toHaveBeenCalled();
    fireEvent.click(screen.getByRole("button", { name: /^Resume/ })); await flush();
    expect(sentinels).toHaveLength(2);
    cleanup(); await flush();
    expect(sentinels[1].released).toBe(true);
  });

  it("releases when the member leaves", async () => {
    const { onExit } = mount();
    start(); await flush();
    fireEvent.click(screen.getByRole("button", { name: /^Leave/ }));
    expect(onExit).toHaveBeenCalled();
    cleanup(); await flush();
    expect(sentinels[0].released).toBe(true);
  });

  it("works the same where the lock is not supported or is refused", async () => {
    Reflect.deleteProperty(navigator, "wakeLock");
    mount();
    start(); await flush();
    expect(screen.getByRole("button", { name: /^Pause/ })).toBeTruthy();
    cleanup();
    Object.defineProperty(navigator, "wakeLock", { configurable: true, value: { request: vi.fn(async () => { throw new Error("NotAllowedError"); }) } });
    mount();
    start(); await flush();
    expect(screen.getByRole("button", { name: /^Pause/ })).toBeTruthy();
  });
});

describe("overtime in count-down", () => {
  it("keeps counting past 0:00 and says how far over, in words", () => {
    mount();
    start();
    advance(30);
    expect(screen.getByRole("timer").textContent).toBe("0:30");
    advance(30);
    expect(screen.getByRole("timer").textContent).toBe("0:00");
    advance(72);
    expect(screen.getByRole("timer").textContent).toBe("1:12 over");
  });

  it("announces being over once, politely, with a sentence that does not change every second", () => {
    mount();
    start();
    advance(59);
    const live = () => screen.getAllByRole("status").find((n) => n.className.includes("sr-only"))!;
    expect(live().textContent).toBe("");
    advance(5);
    const said = live().textContent;
    expect(said).toContain("past the end of your slot");
    advance(20);
    expect(live().textContent).toBe(said);
    expect(screen.getByRole("timer").getAttribute("aria-live")).toBe("off");
  });

  it("saves the real elapsed time, not the slot", () => {
    const { onFinish } = mount();
    start();
    advance(100);
    fireEvent.click(screen.getByRole("button", { name: /^Finish/ }));
    expect(onFinish).toHaveBeenCalledWith({ durationSeconds: 100, beatReached: null });
  });

  it("count-up never shows an over line", () => {
    mount({ mode: "count_up" });
    start();
    advance(90);
    expect(screen.getByRole("timer").textContent).toBe("1:30");
  });
});
