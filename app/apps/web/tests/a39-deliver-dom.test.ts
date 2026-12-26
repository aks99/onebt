// @vitest-environment jsdom
import React from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { act, cleanup, fireEvent, render, screen } from "@testing-library/react";
import { DrillRunner } from "@/components/deliver/DrillRunner";
import { TimerScreen } from "@/components/deliver/TimerScreen";
import type { BeatRow } from "@/lib/deliver/rules";

// A39 A2-M18 (the timer keeps the version it began with, and a failed save can be pressed again) and A2-L2 (a drill
// result belongs to the text that was checked).

const mocks = vi.hoisted(() => ({ refresh: vi.fn(), saveRun: vi.fn(), setTargetWpm: vi.fn(), drillResult: vi.fn(), logDrillBlock: vi.fn() }));
vi.mock("next/link", async () => (await import("./helpers/tour-mocks")).createNextLinkMock());
vi.mock("next/navigation", () => ({ useRouter: () => ({ refresh: mocks.refresh, push: vi.fn(), replace: vi.fn() }) }));
vi.mock("@/app/(app)/deliver/actions", () => ({ drillResult: mocks.drillResult, logDrillBlock: mocks.logDrillBlock, saveRun: mocks.saveRun, setTargetWpm: mocks.setTargetWpm }));
// The real timer needs a clock; a button that finishes a 300 second run is enough for what is tested here.
vi.mock("@onebigtalk/ui", async (load) => {
  const ui = await load<typeof import("@onebigtalk/ui")>();
  return { ...ui, PracticeTimer: (p: { onFinish: (r: { durationSeconds: number; beatReached: number | null }) => void }) => React.createElement("button", { type: "button", onClick: () => p.onFinish({ durationSeconds: 300, beatReached: 2 }) }, "Finish now") };
});

const h = React.createElement;
const flush = () => act(async () => { for (let i = 0; i < 8; i++) await Promise.resolve(); });
beforeEach(() => { vi.resetAllMocks(); vi.stubGlobal("React", React); });
afterEach(() => { cleanup(); vi.unstubAllGlobals(); document.body.innerHTML = ""; });

describe("A2-M18 TimerScreen", () => {
  const props = { talkId: "t1", beats: [], doc: null, slotMinutes: 10, targetWpm: 150, measuredWpm: null, wordCount: 700, runs: [], sample: false };

  it("fixes the version when the run starts: a refresh with another version during the run does not change it", async () => {
    mocks.saveRun.mockResolvedValue({ ok: true, data: { id: "r", measured_wpm: null, under_slot: true, note: null } });
    const { rerender } = render(h(TimerScreen, { ...props, scriptVersionId: "v2" }));
    fireEvent.click(screen.getByRole("button", { name: "Open the timer" }));
    rerender(h(TimerScreen, { ...props, scriptVersionId: "v3", wordCount: 900 }));
    fireEvent.click(screen.getByRole("button", { name: "Finish now" }));
    await flush();
    expect(mocks.saveRun).toHaveBeenCalledWith("t1", 300, 2, "v2");
  });

  it("sends null when there is no locked script", async () => {
    mocks.saveRun.mockResolvedValue({ ok: true, data: { id: "r", measured_wpm: null, under_slot: true, note: null } });
    render(h(TimerScreen, { ...props, wordCount: 0 }));
    fireEvent.click(screen.getByRole("button", { name: "Open the timer" }));
    fireEvent.click(screen.getByRole("button", { name: "Finish now" }));
    await flush();
    expect(mocks.saveRun).toHaveBeenCalledWith("t1", 300, 2, null);
  });

  it("says that the run belongs to the old version when the script has changed since", async () => {
    mocks.saveRun.mockResolvedValue({ ok: true, data: { id: "r", measured_wpm: null, under_slot: true, note: "Saved for version 2, the one you practiced. Your script has since changed, so practice the new one too." } });
    render(h(TimerScreen, { ...props, scriptVersionId: "v2" }));
    fireEvent.click(screen.getByRole("button", { name: "Open the timer" }));
    fireEvent.click(screen.getByRole("button", { name: "Finish now" }));
    await flush();
    expect(screen.getByRole("status").textContent).toContain("Saved for version 2, the one you practiced.");
  });

  it("never loses a finished run: when the save fails the member can press save again", async () => {
    mocks.saveRun.mockResolvedValueOnce({ ok: false, code: "SAVE_FAILED", message: "Could not save the run." }).mockResolvedValueOnce({ ok: true, data: { id: "r", measured_wpm: null, under_slot: true, note: null } });
    render(h(TimerScreen, { ...props, scriptVersionId: "v2" }));
    fireEvent.click(screen.getByRole("button", { name: "Open the timer" }));
    fireEvent.click(screen.getByRole("button", { name: "Finish now" }));
    await flush();
    expect(screen.getByText(/run is not saved yet/)).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: "Save this run again" }));
    await flush();
    expect(mocks.saveRun).toHaveBeenCalledTimes(2);
    expect(mocks.saveRun.mock.calls[1]).toEqual(["t1", 300, 2, "v2"]);
    expect(screen.queryByRole("button", { name: "Save this run again" })).toBeNull();
  });
});

describe("A2-L2 DrillRunner blank-fill", () => {
  const beat: BeatRow = { id: "b1", order: 1, section_id: null, text: "Our idea changes the usual order of work", first_words: "Our idea changes", purpose: null, target_seconds: 20, stage_note: null, state: "new", next_review_at: "2026-12-24", interval_days: 1, hits: 0, misses: 0, due: true };
  const answers = () => {
    // The words that are blanked out are the ones missing from what is shown.
    const shown = screen.getByText((c) => c.includes("___")).textContent!.split(" ");
    return beat.text.split(" ").filter((w, i) => shown[i] !== w).join(" ");
  };

  it("clears the check as soon as the answer changes, and Record needs a fresh check", () => {
    render(h(DrillRunner, { kind: "blank_fill", rows: [beat], onlyDue: false, sample: true, talkId: "t1" }));
    const box = screen.getByLabelText("Missing words");
    fireEvent.change(box, { target: { value: answers() } });
    fireEvent.click(screen.getByRole("button", { name: "Check" }));
    expect(screen.getByRole("button", { name: "Record got it" })).toBeTruthy();
    fireEvent.change(box, { target: { value: "something else" } });
    expect(screen.queryByRole("button", { name: /^Record/ })).toBeNull();
    expect(screen.queryByRole("status")).toBeNull();
    fireEvent.click(screen.getByRole("button", { name: "Check" }));
    expect(screen.getByRole("button", { name: "Record missed" })).toBeTruthy();
  });
});
