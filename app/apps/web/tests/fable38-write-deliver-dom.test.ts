// @vitest-environment jsdom
import React from "react";
import { renderToString } from "react-dom/server";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { act, cleanup, fireEvent, render, screen, within } from "@testing-library/react";
import { PracticeTimer } from "@onebigtalk/ui";
import { BriefForm, type BriefProps } from "@/components/write/BriefForm";
import { ScriptStudio, UNLOCK_WARNING, type StudioProps } from "@/components/write/ScriptStudio";
import { RunDate } from "@/components/deliver/TimerScreen";
import { MEMORIZE_EMPTY, Memorize } from "@/components/deliver/Memorize";
import type { ScriptDoc } from "@/lib/write/rules";

// Fable 38, write and deliver, on the screen: P2-M2, P2-M4, P2-L4, P2-L6, P2-L7.

const mocks = vi.hoisted(() => ({
  refresh: vi.fn(), replace: vi.fn(),
  saveBrief: vi.fn(), briefCompleteness: vi.fn(), setStructure: vi.fn(), setTalkLength: vi.fn(),
  discardDraft: vi.fn(), startScript: vi.fn(), undoDraftStart: vi.fn(), writeNextSection: vi.fn(),
}));
vi.mock("next/link", async () => (await import("./helpers/tour-mocks")).createNextLinkMock());
vi.mock("next/navigation", () => ({ useRouter: () => ({ refresh: mocks.refresh, push: vi.fn(), replace: mocks.replace }) }));
vi.mock("@/app/(app)/write/actions", () => ({
  saveBrief: mocks.saveBrief, briefCompleteness: mocks.briefCompleteness, setStructure: mocks.setStructure, setTalkLength: mocks.setTalkLength,
  discardDraft: mocks.discardDraft, startScript: mocks.startScript, undoDraftStart: mocks.undoDraftStart, writeNextSection: mocks.writeNextSection,
  lockScript: vi.fn(), restoreVersion: vi.fn(), runPass: vi.fn(), saveScriptEdit: vi.fn(), scoreScript: vi.fn(), setScriptDeadline: vi.fn(), unlockScript: vi.fn(),
}));
vi.mock("@/app/(app)/deliver/actions", () => ({ buildBeatMap: vi.fn(), updateBeat: vi.fn() }));

const h = React.createElement;
beforeEach(() => { vi.stubGlobal("React", React); });
afterEach(() => { cleanup(); vi.unstubAllGlobals(); vi.restoreAllMocks(); vi.resetAllMocks(); });
const flush = () => act(async () => { for (let i = 0; i < 8; i++) await Promise.resolve(); });

describe("P2-L6 the practice timer asks before it throws a run away", () => {
  let now = 0;
  beforeEach(() => { now = 0; vi.spyOn(performance, "now").mockImplementation(() => now); });
  const timer = (onExit = vi.fn()) => { render(h(PracticeTimer, { slotSeconds: 600, mode: "count_up", onFinish: vi.fn(), onExit })); return onExit; };
  const runFor = (seconds: number) => { fireEvent.click(screen.getByRole("button", { name: /^Start/ })); now = seconds * 1000; };

  it("under ten seconds, Leave and Reset act at once", () => {
    const onExit = timer();
    runFor(4);
    fireEvent.click(screen.getByRole("button", { name: /^Leave/ }));
    expect(onExit).toHaveBeenCalledTimes(1);
    expect(screen.queryByRole("group", { name: "Discard this run?" })).toBeNull();
    fireEvent.click(screen.getByRole("button", { name: "Reset" }));
    expect(screen.queryByRole("group", { name: "Discard this run?" })).toBeNull();
  });

  it("after ten seconds Leave asks, pauses the clock and puts focus on the safe answer; Esc in the question cancels", () => {
    const onExit = timer();
    runFor(15);
    const leave = screen.getByRole("button", { name: /^Leave/ });
    fireEvent.click(leave);
    const q = screen.getByRole("group", { name: "Discard this run?" });
    expect(onExit).not.toHaveBeenCalled();
    expect(document.activeElement).toBe(within(q).getByRole("button", { name: "Keep going" }));
    expect(screen.getByRole("button", { name: /^Resume/ })).toBeTruthy();   // paused while deciding
    fireEvent.keyDown(window, { key: "Escape" });
    expect(screen.queryByRole("group", { name: "Discard this run?" })).toBeNull();
    expect(onExit).not.toHaveBeenCalled();
    expect(document.activeElement).toBe(leave);
    expect(screen.getByRole("button", { name: /^Pause/ })).toBeTruthy();   // it was running, so it runs again
  });

  it("Esc outside a question asks once the run is past ten seconds, and Discard leaves", () => {
    const onExit = timer();
    runFor(30);
    fireEvent.keyDown(window, { key: "Escape" });
    expect(screen.getByRole("group", { name: "Discard this run?" })).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: "Discard this run" }));
    expect(onExit).toHaveBeenCalledTimes(1);
  });

  it("Reset asks, and only Discard this run sets the clock back; Reset sits apart from the main buttons", () => {
    timer();
    runFor(20);
    const start = screen.getByRole("button", { name: /^(Pause|Resume|Start)/ });
    const reset = screen.getByRole("button", { name: "Reset" });
    expect(reset.parentElement).not.toBe(start.parentElement);
    fireEvent.click(reset);
    fireEvent.click(screen.getByRole("button", { name: "Keep going" }));
    expect(screen.getByRole("timer").textContent).not.toBe("0:00");
    fireEvent.click(screen.getByRole("button", { name: "Reset" }));
    fireEvent.click(screen.getByRole("button", { name: "Discard this run" }));
    expect(screen.getByRole("timer").textContent).toBe("0:00");
  });

  it("the shortcut hints sit on red fills without opacity", () => {
    timer();
    expect(document.querySelector("kbd.opacity-80")).toBeNull();
  });
});

describe("P2-L7 a run's date is shown in the browser's time zone", () => {
  const iso = "2026-12-25T01:30:00Z";   // 8:30 pm on December 24 in New York
  it("the server renders the UTC date, then the browser's zone replaces it after mount", () => {
    expect(renderToString(h(RunDate, { iso }))).toContain("Dec 25");
    vi.spyOn(Intl.DateTimeFormat.prototype, "resolvedOptions").mockReturnValue({ timeZone: "America/New_York" } as Intl.ResolvedDateTimeFormatOptions);
    render(h(RunDate, { iso }));
    expect(screen.getByText("Dec 24")).toBeTruthy();
  });
});

describe("P2-L4 the length and pace boxes", () => {
  const props: BriefProps = { talkId: "t1", briefId: null, initial: {}, isDraft: true, completeness: null, slotMinutes: 10, targetWpm: 150, measuredWpm: null, template: "ted_four_beat" };
  const slot = () => screen.getByLabelText(/Length of your talk/) as HTMLInputElement;
  const pace = () => screen.getByLabelText(/Target pace/) as HTMLInputElement;
  it("shows the range in the labels", () => {
    render(h(BriefForm, props));
    expect(slot().labels?.[0].textContent).toMatch(/3 to 18/);
    expect(pace().labels?.[0].textContent).toMatch(/110 to 190/);
  });
  it("an emptied box is not saved and goes back to the saved value", async () => {
    render(h(BriefForm, props));
    fireEvent.change(slot(), { target: { value: "" } }); fireEvent.blur(slot()); await flush();
    expect(mocks.setTalkLength).not.toHaveBeenCalled();
    expect(slot().value).toBe("10");
    fireEvent.change(pace(), { target: { value: "" } }); fireEvent.blur(pace()); await flush();
    expect(mocks.setTalkLength).not.toHaveBeenCalled();
    expect(pace().value).toBe("150");
  });
  it("25 minutes is corrected on screen with a note, saved as 18, and the box shows the saved value", async () => {
    mocks.setTalkLength.mockResolvedValue({ ok: true, data: { slotMinutes: 18, targetWpm: 150 } });
    render(h(BriefForm, props));
    fireEvent.change(slot(), { target: { value: "25" } }); fireEvent.blur(slot()); await flush();
    expect(mocks.setTalkLength).toHaveBeenCalledWith("t1", 18, 150);
    expect(slot().value).toBe("18");
    expect(screen.getByText(/can be 3 to 18 minutes, so 25 was changed to 18/)).toBeTruthy();
  });
});

describe("P2-M2 Script Studio after a failed Draft again", () => {
  const sec = (id: string, text: string) => ({ id, kind: "hook" as const, title: id, text, target_seconds: 60, ending_point: false, covered_point_ids: [], uncovered: [] });
  const saved: ScriptDoc = { sections: [sec("a", "Finished opening."), sec("b", "Finished close.")] };
  const base: StudioProps = { talkId: "t1", scriptId: "s1", outline: null, outlineFinal: true, outlineChangedAfterScript: false, doc: saved, draft: null, versionId: "v1", versions: [{ id: "v1", version: 1, source: "llm", pass_key: null, word_count: 4, est_seconds: 10, post_lock: false, created_at: "2026-12-01", rubric: null }], lockedVersionId: null, slotMinutes: 10, targetWpm: 150, measuredWpm: null, rubric: null, deadline: null, hasMemberAccess: true, draftsLeft: 2, passesLeft: 5, uiMode: "expert", draftId: "d1", canDiscard: true, redoAfterFailure: true };
  const studio = (o: Partial<StudioProps> = {}) => render(h(ScriptStudio, { ...base, ...o }));

  it("shows the saved script and offers Draft again for the empty slot a failed try left", () => {
    studio();
    expect(screen.getByDisplayValue("Finished opening.")).toBeTruthy();
    expect(screen.getByRole("button", { name: /Draft again from my finalized outline/ })).toBeTruthy();
  });

  it("a first section that fails puts the previous script back, guarded by the draft this request made", async () => {
    const undo = { draftId: "new", prev: { outlineVersionId: "ov-old", draftDoc: null, draftId: null, draftStartedAt: null } };
    mocks.startScript.mockResolvedValue({ ok: true, data: { scriptId: "s1", undo } });
    mocks.writeNextSection.mockResolvedValue({ ok: false, code: "ALLOWANCE_EXHAUSTED", message: "No drafts left." });
    mocks.undoDraftStart.mockResolvedValue({ ok: true });
    studio();
    fireEvent.click(screen.getByRole("button", { name: /Draft again from my finalized outline/ }));
    fireEvent.click(screen.getByRole("button", { name: "Yes, draft again" })); await flush();
    expect(mocks.undoDraftStart).toHaveBeenCalledWith("s1", undo);
  });

  it("Discard this draft asks inline, then discards by draft id", async () => {
    mocks.discardDraft.mockResolvedValue({ ok: true });
    studio();
    fireEvent.click(screen.getByRole("button", { name: "Discard this draft" }));
    expect(screen.getByText(/Your saved versions are not touched/)).toBeTruthy();
    expect(mocks.discardDraft).not.toHaveBeenCalled();
    fireEvent.click(screen.getByRole("button", { name: "Discard the draft" })); await flush();
    expect(mocks.discardDraft).toHaveBeenCalledWith("s1", "d1");
  });

  it("with no drafts left Draft again is off with a plain reason, but a paid draft can still be continued", () => {
    studio({ draftsLeft: 0 });
    expect((screen.getByRole("button", { name: /Draft again from my finalized outline/ }) as HTMLButtonElement).disabled).toBe(true);
    expect(screen.getByText(/no script drafts left this month/)).toBeTruthy();
    cleanup();
    const half: ScriptDoc = { sections: [sec("a", "Written."), sec("b", "")] };
    studio({ draftsLeft: 0, doc: null, draft: half, versionId: null, versions: [], redoAfterFailure: false });
    expect((screen.getByRole("button", { name: /Continue writing/ }) as HTMLButtonElement).disabled).toBe(false);
    cleanup();
    studio({ draftsLeft: 0, doc: null, draft: { sections: [sec("a", ""), sec("b", "")] }, versionId: null, versions: [], redoAfterFailure: false });
    expect((screen.getByRole("button", { name: /Continue writing/ }) as HTMLButtonElement).disabled).toBe(true);
  });
});

describe("P2-M4 what unlocking and rebuilding say", () => {
  it("the unlock confirmation says what is hidden, what returns and what carries over, before the press", () => {
    const doc: ScriptDoc = { sections: [{ id: "a", kind: "hook", title: "a", text: "Words.", target_seconds: 60, ending_point: false, covered_point_ids: [], uncovered: [] }] };
    render(h(ScriptStudio, { talkId: "t1", scriptId: "s1", outline: null, outlineFinal: true, outlineChangedAfterScript: false, doc, draft: null, versionId: "v1", versions: [{ id: "v1", version: 1, source: "llm", pass_key: null, word_count: 1, est_seconds: 1, post_lock: false, created_at: "2026-12-01", rubric: null }], lockedVersionId: "v1", slotMinutes: 10, targetWpm: 150, measuredWpm: null, rubric: null, deadline: null, hasMemberAccess: true, draftsLeft: 1, passesLeft: 1, uiMode: "expert" }));
    expect(screen.getByText(UNLOCK_WARNING)).toBeTruthy();
    expect(UNLOCK_WARNING).toMatch(/beat map and your practice progress are hidden/);
    expect(UNLOCK_WARNING).toMatch(/come back if you lock this same version again/);
    expect(UNLOCK_WARNING).toMatch(/lines you did not change keep their progress/);
    expect(UNLOCK_WARNING).toMatch(/Sources and notes/);
  });
  it("Memorize's empty state says unchanged lines keep progress", () => {
    render(h(Memorize, { talkId: "t1", rows: [], scriptLocked: true, lockedVersion: 2, sample: false, slotMinutes: 10, title: "Talk" }));
    expect(screen.getByText(MEMORIZE_EMPTY)).toBeTruthy();
    expect(MEMORIZE_EMPTY).toMatch(/lines you did not change keep their progress/);
  });
});
