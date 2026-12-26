// @vitest-environment jsdom
import React from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { act, cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { BriefForm, type BriefProps } from "@/components/write/BriefForm";
import { StoryBank } from "@/components/write/StoryBank";
import { TitleWorkshop } from "@/components/write/TitleWorkshop";
import { Launch, type LaunchProps } from "@/components/amplify/Launch";
import { DrillRunner } from "@/components/deliver/DrillRunner";
import { TimerScreen } from "@/components/deliver/TimerScreen";
import { focusableIn, makeOutsideInert } from "@/components/ui/useModalDialog";
import { UNSAVED_QUESTION } from "@/components/ui/useUnsavedWarning";
import type { BeatRow } from "@/lib/deliver/rules";
import type { StoryCard, TitleCandidate } from "@/lib/phase2b-client";
import { BRIEF_PROMPTS } from "@/lib/write/rules";

// Codex integrated audit, Loop 1, Batch B, on the screen: findings 29, 30, 31, 32, 48 and 49.
// The components are the real ones, rendered in jsdom. Server actions and the network are replaced.

const mocks = vi.hoisted(() => ({
  refresh: vi.fn(),
  saveBrief: vi.fn(), briefCompleteness: vi.fn(), setStructure: vi.fn(), setTalkLength: vi.fn(),
  post: vi.fn(), ai: vi.fn(),
  setPublication: vi.fn(), saveUploadPack: vi.fn(), generateUploadPack: vi.fn(), saveCopyKit: vi.fn(), generateCopyKit: vi.fn(),
  drillResult: vi.fn(), logDrillBlock: vi.fn(), saveRun: vi.fn(), setTargetWpm: vi.fn(),
}));
vi.mock("next/link", async () => (await import("./helpers/tour-mocks")).createNextLinkMock());
vi.mock("next/navigation", () => ({ useRouter: () => ({ refresh: mocks.refresh, push: vi.fn(), replace: vi.fn() }) }));
vi.mock("@/app/(app)/write/actions", () => ({ saveBrief: mocks.saveBrief, briefCompleteness: mocks.briefCompleteness, setStructure: mocks.setStructure, setTalkLength: mocks.setTalkLength }));
vi.mock("@/app/(app)/amplify/actions", () => ({
  setPublication: mocks.setPublication, saveUploadPack: mocks.saveUploadPack, generateUploadPack: mocks.generateUploadPack, saveCopyKit: mocks.saveCopyKit, generateCopyKit: mocks.generateCopyKit,
  datePlanFromLaunch: vi.fn(), generatePlan: vi.fn(), savePlanText: vi.fn(), setItemDoneById: vi.fn(), updateBio: vi.fn(), useStandardPlan: vi.fn(),
}));
vi.mock("@/app/(app)/deliver/actions", () => ({ drillResult: mocks.drillResult, logDrillBlock: mocks.logDrillBlock, saveRun: mocks.saveRun, setTargetWpm: mocks.setTargetWpm }));
vi.mock("@/lib/phase2b-client", async (load) => ({ ...await load<typeof import("@/lib/phase2b-client")>(), postPhase2b: mocks.post, callPhase2bAi: mocks.ai }));

const h = React.createElement;
// A promise the test settles by hand, for "while the save is still on its way".
function deferred<T>() { let resolve!: (value: T) => void; const promise = new Promise<T>((done) => { resolve = done; }); return { promise, resolve }; }
const flush = () => act(async () => { for (let i = 0; i < 6; i++) await Promise.resolve(); });
const settle = <T,>(d: { resolve: (value: T) => void }, value: T) => act(async () => { d.resolve(value); for (let i = 0; i < 6; i++) await Promise.resolve(); });

beforeEach(() => {
  vi.resetAllMocks();
  vi.stubGlobal("React", React);
  vi.stubGlobal("fetch", vi.fn(async () => new Response(JSON.stringify({ founding_seats_remaining: null }))));
});
afterEach(() => { cleanup(); vi.unstubAllGlobals(); vi.restoreAllMocks(); document.body.innerHTML = ""; });

// ---------------------------------------------------------------------------------------------------
// Finding 29: the Brief's final save
// ---------------------------------------------------------------------------------------------------
describe("finding 29: Save brief waits for every draft save and sends the newest text", () => {
  const first = BRIEF_PROMPTS[0];
  const filler = Object.fromEntries(BRIEF_PROMPTS.slice(1).map((q) => [q.key, "x".repeat(120)]));
  const props: BriefProps = { talkId: "t1", briefId: "b1", initial: { ...filler, [first.key]: "Start." }, isDraft: true, completeness: null, slotMinutes: 10, targetWpm: 150, measuredWpm: null, template: "classic" };
  const field = () => screen.getByLabelText(first.label) as HTMLTextAreaElement;
  const sent = () => mocks.saveBrief.mock.calls.map(([, answers, final]) => [answers[first.key], final]);

  it("a second edit left while Save brief is waiting is saved first, and the final save carries it", async () => {
    const draftA = deferred<{ ok: boolean }>(), draftB = deferred<{ ok: boolean }>(), final = deferred<{ ok: boolean; data: { briefId: string } }>();
    mocks.saveBrief.mockReturnValueOnce(draftA.promise).mockReturnValueOnce(draftB.promise).mockReturnValueOnce(final.promise);
    render(h(BriefForm, props));

    // Snapshot A: typed, then the field is left to press Save brief. The blur saves the draft at once.
    fireEvent.change(field(), { target: { value: "Snapshot A." } });
    fireEvent.blur(field());
    fireEvent.click(screen.getByRole("button", { name: "Save brief" }));
    expect(sent()).toEqual([["Snapshot A.", false]]);

    // While Save brief waits for that draft save, the member types again and leaves the field: a second draft save.
    // Saves of one tab go out one at a time (A2-H1), so it is queued behind the first and not sent yet.
    fireEvent.change(field(), { target: { value: "Snapshot B, newer." } });
    fireEvent.blur(field());
    expect(sent()).toEqual([["Snapshot A.", false]]);

    // The first draft save returns and the second goes out. The final save must not go out yet: the second draft save
    // is still on its way, and a final save sent now would be a full write of older text queued behind it.
    await settle(draftA, { ok: true });
    expect(sent()).toHaveLength(2);

    await settle(draftB, { ok: true });
    expect(sent()).toEqual([["Snapshot A.", false], ["Snapshot B, newer.", false], ["Snapshot B, newer.", true]]);
    await settle(final, { ok: true, data: { briefId: "b1" } });
    expect(document.querySelector("[data-step-footer]")?.textContent).toContain("✓ Brief saved.");
  });

  it("text typed while waiting, without leaving the field, is in the final save too", async () => {
    const draft = deferred<{ ok: boolean }>();
    mocks.saveBrief.mockReturnValueOnce(draft.promise).mockResolvedValue({ ok: true, data: { briefId: "b1" } });
    render(h(BriefForm, props));
    fireEvent.change(field(), { target: { value: "Snapshot A." } });
    fireEvent.blur(field());
    fireEvent.click(screen.getByRole("button", { name: "Save brief" }));
    fireEvent.change(field(), { target: { value: "Snapshot A. One more sentence." } });
    await settle(draft, { ok: true });
    expect(sent()).toEqual([["Snapshot A.", false], ["Snapshot A. One more sentence.", true]]);
  });

  it("an edit made while the final save itself runs is not reported as saved", async () => {
    const final = deferred<{ ok: boolean; data: { briefId: string } }>();
    mocks.saveBrief.mockReturnValueOnce(final.promise).mockResolvedValue({ ok: true });
    render(h(BriefForm, props));
    fireEvent.click(screen.getByRole("button", { name: "Save brief" }));
    await flush();
    expect(sent()).toEqual([["Start.", true]]);
    fireEvent.change(field(), { target: { value: "Start. Typed during the save." } });
    await settle(final, { ok: true, data: { briefId: "b1" } });
    expect(document.querySelector("[data-step-footer]")).toBeNull();
  });
});

// ---------------------------------------------------------------------------------------------------
// Finding 30: Story Bank
// ---------------------------------------------------------------------------------------------------
describe("finding 30: the Story Bank editor during a save", () => {
  const bank = (initial: StoryCard[] = []) => h(StoryBank, { talkId: "t1", initial, lockedIdea: "Stop rules" });
  const titleField = () => screen.getByLabelText("Title") as HTMLInputElement;

  it("the fields are locked while the story is being saved, and the editor closes on what was saved", async () => {
    const save = deferred<{ ok: boolean; data?: Partial<StoryCard> }>();
    mocks.post.mockReturnValue(save.promise);
    render(bank());
    fireEvent.click(screen.getByRole("button", { name: "Add a card by hand" }));
    fireEvent.change(titleField(), { target: { value: "The night shift" } });
    fireEvent.click(screen.getByRole("button", { name: "Save story" }));
    // Nothing can be typed into a story whose save is on its way.
    await waitFor(() => expect(titleField().closest("fieldset")!.disabled).toBe(true));
    expect(titleField().matches(":disabled")).toBe(true);
    expect((screen.getByRole("button", { name: "Cancel" }) as HTMLButtonElement).disabled).toBe(true);
    await settle(save, { ok: true, data: { id: "story-1" } });
    expect(screen.queryByLabelText("Title")).toBeNull();
    expect(screen.getByRole("heading", { name: "The night shift" })).toBeTruthy();
    expect(screen.getByRole("status").textContent).toBe("Story saved.");
  });

  it("if the editor does hold newer text when the save returns, it stays open with it and the next save updates the same story", async () => {
    const save = deferred<{ ok: boolean; data?: Partial<StoryCard> }>();
    mocks.post.mockReturnValueOnce(save.promise).mockResolvedValue({ ok: true, data: { id: "story-1" } });
    render(bank());
    fireEvent.click(screen.getByRole("button", { name: "Add a card by hand" }));
    fireEvent.change(titleField(), { target: { value: "The night shift" } });
    fireEvent.click(screen.getByRole("button", { name: "Save story" }));
    // A change that gets past the lock (the audit's case: typed after the click).
    fireEvent.change(titleField(), { target: { value: "The night shift, rewritten" } });
    await settle(save, { ok: true, data: { id: "story-1" } });
    expect(titleField().value).toBe("The night shift, rewritten");
    expect(screen.getByRole("status").textContent).toContain("newer changes that are not saved yet");
    fireEvent.click(screen.getByRole("button", { name: "Save story" }));
    await flush();
    expect(mocks.post.mock.calls[1][0]).toMatchObject({ kind: "story_save", id: "story-1", title: "The night shift, rewritten" });
    // One story, not two.
    expect(screen.getAllByRole("heading", { level: 3 })).toHaveLength(1);
  });

  it("a failed save leaves the editor open with the text, unlocked", async () => {
    mocks.post.mockResolvedValue({ ok: false, code: "SAVE_FAILED", message: "Could not save the story." });
    render(bank());
    fireEvent.click(screen.getByRole("button", { name: "Add a card by hand" }));
    fireEvent.change(titleField(), { target: { value: "The night shift" } });
    fireEvent.click(screen.getByRole("button", { name: "Save story" }));
    await flush();
    expect(screen.getByRole("alert").textContent).toContain("Could not save the story.");
    expect(titleField().value).toBe("The night shift");
    expect(titleField().closest("fieldset")!.disabled).toBe(false);
  });
});

// ---------------------------------------------------------------------------------------------------
// Finding 32: Title Workshop
// ---------------------------------------------------------------------------------------------------
describe("finding 32: removing the last title candidate can be saved", () => {
  const only: TitleCandidate = { title: "The stop rule", catchphrase: "Anyone may stop the operation", angle: "safety", tedx_compliant: true };
  const workshop = (cands: TitleCandidate[], winner: { title: string; catchphrase: string } | null) => h(TitleWorkshop, { talkId: "t1", lockedIdea: "Stop rules", initialCandidates: cands, initialWinner: winner });

  it("the save button stays after the only candidate is removed, and saves an empty shortlist with no winner", async () => {
    mocks.post.mockResolvedValue({ ok: true, data: {} });
    render(workshop([only], { title: only.title, catchphrase: only.catchphrase }));
    fireEvent.click(screen.getByRole("button", { name: "Remove" }));
    expect(screen.queryByText("WINNER")).toBeNull();
    expect(screen.getByText("Unsaved changes.")).toBeTruthy();
    expect(screen.getByText(/No candidates left\. Save to clear your saved shortlist and its winner/)).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: "Save shortlist" }));
    await flush();
    expect(mocks.post).toHaveBeenCalledExactlyOnceWith({ kind: "title_save", talkId: "t1", seen: null, candidates: [], winner_title: "", winner_catchphrase: "" });
    expect(screen.getByText("Shortlist cleared.")).toBeTruthy();
    // Saved: nothing left to save, so the button and the reminder go.
    expect(screen.queryByText("Unsaved changes.")).toBeNull();
    expect(screen.queryByRole("button", { name: "Save shortlist" })).toBeNull();
  });

  it("a failed save of the emptied shortlist keeps the button for another try", async () => {
    mocks.post.mockResolvedValue({ ok: false, code: "SAVE_FAILED", message: "Could not save." });
    render(workshop([only], null));
    fireEvent.click(screen.getByRole("button", { name: "Remove" }));
    fireEvent.click(screen.getByRole("button", { name: "Save shortlist" }));
    await flush();
    expect(screen.getByRole("alert").textContent).toContain("Could not save.");
    expect(screen.getByRole("button", { name: "Save shortlist" })).toBeTruthy();
  });

  it("an untouched workshop with no candidates shows no save button, and one with candidates is as before", () => {
    const empty = render(workshop([], null));
    expect(screen.queryByRole("button", { name: "Save shortlist" })).toBeNull();
    empty.unmount();
    render(workshop([only], null));
    expect(screen.getByRole("button", { name: "Save shortlist" })).toBeTruthy();
    expect(screen.queryByText(/No candidates left/)).toBeNull();
  });
});

// ---------------------------------------------------------------------------------------------------
// Finding 31: Launch
// ---------------------------------------------------------------------------------------------------
describe("finding 31: Launch keeps and guards unsaved edits", () => {
  const launch: LaunchProps = {
    talkId: "t1", publication: "delivered", publishedUrl: null, publishedAt: null, eventName: "TEDxPune", eventDate: null, year: 2027,
    organizerTimeline: null, windowStart: null, windowEnd: null, plan: [], kit: {}, displayName: "Amara", hasMemberAccess: true, ideaLocked: true,
    // A published talk puts an in-app link on the page (the second-talk card), for the leave-page guard to act on.
    publishedTalks: 1, todayIso: "2027-01-05",
    pack: { titles: ["The stop rule"], description: "First description.", bio: "Amara is a nurse.", tags: ["safety"] },
  };
  const description = () => screen.getByLabelText(/^Description/) as HTMLTextAreaElement;
  // Follows an in-app link the way a click does; true when the page let it through.
  function followLink() {
    const stop = (e: Event) => e.preventDefault();   // jsdom cannot navigate; the guard runs before this, in the capture phase
    document.addEventListener("click", stop);
    const link = document.querySelector('a[href="/find/idea-lab"]') as HTMLAnchorElement;
    const event = new MouseEvent("click", { bubbles: true, cancelable: true, button: 0 });
    let reachedLink = false;
    link.addEventListener("click", () => { reachedLink = true; }, { once: true });
    link.dispatchEvent(event);
    document.removeEventListener("click", stop);
    return reachedLink;
  }

  it("an edited publication field asks before the page is left, and stops asking once saved", async () => {
    const confirm = vi.spyOn(window, "confirm").mockReturnValue(false);
    mocks.setPublication.mockResolvedValue({ ok: true, data: { published: false } });
    render(h(Launch, launch));
    expect(followLink()).toBe(true);
    expect(confirm).not.toHaveBeenCalled();

    fireEvent.change(screen.getByLabelText("Event name"), { target: { value: "TEDxPune Women" } });
    expect(screen.getByText("Unsaved changes.")).toBeTruthy();
    expect(followLink()).toBe(false);
    expect(confirm).toHaveBeenCalledExactlyOnceWith(UNSAVED_QUESTION);

    fireEvent.click(screen.getByRole("button", { name: "Save publication" }));
    await flush();
    expect(mocks.setPublication).toHaveBeenCalledExactlyOnceWith("t1", { state: "delivered", url: null, organizerTimeline: null, windowStart: null, windowEnd: null, eventName: "TEDxPune Women" });
    expect(screen.queryByText("Unsaved changes.")).toBeNull();
    expect(screen.getByText("Publication details saved.")).toBeTruthy();
    confirm.mockClear();
    expect(followLink()).toBe(true);
    expect(confirm).not.toHaveBeenCalled();
  });

  it("every publication field counts, and a failed save keeps the warning", async () => {
    vi.spyOn(window, "confirm").mockReturnValue(false);
    mocks.setPublication.mockResolvedValue({ ok: false, code: "BAD_WINDOW", message: "The window ends before it starts." });
    render(h(Launch, launch));
    fireEvent.click(screen.getByRole("radio", { name: "Awaiting the organizer's upload" }));
    expect(followLink()).toBe(false);
    fireEvent.click(screen.getByRole("radio", { name: "Delivered" }));
    expect(followLink()).toBe(true);
    fireEvent.change(screen.getByLabelText("What the organizer said about timing"), { target: { value: "six weeks" } });
    fireEvent.click(screen.getByRole("button", { name: "Save publication" }));
    await flush();
    expect(screen.getByRole("alert").textContent).toContain("The window ends before it starts.");
    expect(screen.getByText("Unsaved changes.")).toBeTruthy();
    expect(followLink()).toBe(false);
  });

  it("an upload-pack edit typed during a save stays unsaved and stays on screen when the saved pack arrives", async () => {
    vi.spyOn(window, "confirm").mockReturnValue(false);
    const save = deferred<{ ok: boolean }>();
    mocks.saveUploadPack.mockReturnValueOnce(save.promise).mockResolvedValue({ ok: true });
    const { rerender } = render(h(Launch, launch));
    fireEvent.change(description(), { target: { value: "Second description." } });
    fireEvent.click(screen.getByRole("button", { name: "Save edits" }));
    expect(mocks.saveUploadPack.mock.calls[0][1].description).toBe("Second description.");
    // Typed while the save is on its way.
    fireEvent.change(description(), { target: { value: "Third description, typed during the save." } });
    await settle(save, { ok: true });
    // Still an unsaved edit: the button is there and leaving asks.
    expect(screen.getByRole("button", { name: "Save edits" })).toBeTruthy();
    expect(followLink()).toBe(false);
    // The page refreshes with what the server stored.
    rerender(h(Launch, { ...launch, pack: { ...launch.pack, description: "Second description." } }));
    expect(description().value).toBe("Third description, typed during the save.");

    // Saving that, with nothing typed meanwhile, clears the flag; the screen then follows the server again.
    fireEvent.click(screen.getByRole("button", { name: "Save edits" }));
    await flush();
    expect(mocks.saveUploadPack.mock.calls[1][1].description).toBe("Third description, typed during the save.");
    expect(screen.queryByRole("button", { name: "Save edits" })).toBeNull();
    expect(followLink()).toBe(true);
    rerender(h(Launch, { ...launch, pack: { ...launch.pack, description: "Third description, tidied by the server." } }));
    expect(description().value).toBe("Third description, tidied by the server.");
  });

  it("a regeneration the member confirmed does replace unsaved pack edits", async () => {
    const dialog = vi.spyOn(window, "confirm");
    mocks.generateUploadPack.mockResolvedValue({ ok: true, data: {} });
    const { rerender } = render(h(Launch, launch));
    fireEvent.change(description(), { target: { value: "Unsaved edit." } });
    fireEvent.click(screen.getAllByRole("button", { name: "Draft again" }).at(-1)!);
    expect(mocks.generateUploadPack).not.toHaveBeenCalled(); expect(dialog).not.toHaveBeenCalled();
    fireEvent.click(screen.getByRole("button", { name: "Yes, replace it" }));
    // The new pack reaches the page before or after the action's result; either way it is shown.
    rerender(h(Launch, { ...launch, pack: { ...launch.pack, description: "A freshly generated description." } }));
    await flush();
    expect(description().value).toBe("A freshly generated description.");
    expect(screen.queryByRole("button", { name: "Save edits" })).toBeNull();
  });

  it("No, keep mine keeps the unsaved pack edits and asks for nothing", async () => {
    render(h(Launch, launch));
    fireEvent.change(description(), { target: { value: "Unsaved edit." } });
    fireEvent.click(screen.getAllByRole("button", { name: "Draft again" }).at(-1)!);
    expect(screen.getByRole("group", { name: "Confirm" }).textContent).toContain("including the edits you have not saved. It cannot be undone.");
    fireEvent.click(screen.getByRole("button", { name: "No, keep mine" }));
    await flush();
    expect(mocks.generateUploadPack).not.toHaveBeenCalled(); expect(description().value).toBe("Unsaved edit.");
    expect(screen.queryByRole("group", { name: "Confirm" })).toBeNull(); expect(screen.getByRole("button", { name: "Save edits" })).toBeTruthy();
  });

  it("a failed regeneration keeps the unsaved pack edits", async () => {
    const dialog = vi.spyOn(window, "confirm");
    mocks.generateUploadPack.mockResolvedValue({ ok: false, code: "TRY_AGAIN", message: "Try again." });
    render(h(Launch, launch));
    fireEvent.change(description(), { target: { value: "Unsaved edit." } });
    fireEvent.click(screen.getAllByRole("button", { name: "Draft again" }).at(-1)!);
    expect(mocks.generateUploadPack).not.toHaveBeenCalled(); expect(dialog).not.toHaveBeenCalled();
    fireEvent.click(screen.getByRole("button", { name: "Yes, replace it" }));
    await flush();
    expect(description().value).toBe("Unsaved edit.");
    expect(screen.getByRole("button", { name: "Save edits" })).toBeTruthy();
  });

  it("the copy kit follows the same rule", async () => {
    const save = deferred<{ ok: boolean }>();
    mocks.saveCopyKit.mockReturnValue(save.promise);
    const withKit = { ...launch, kit: { linkedin_post: "First post. Given at an independently organized TEDx event." } };
    const { rerender } = render(h(Launch, withKit));
    const post = () => screen.getByLabelText("LinkedIn post") as HTMLTextAreaElement;
    fireEvent.change(post(), { target: { value: "Second post. Given at an independently organized TEDx event." } });
    fireEvent.click(screen.getAllByRole("button", { name: "Save edits" })[0]);
    fireEvent.change(post(), { target: { value: "Third post. Given at an independently organized TEDx event." } });
    await settle(save, { ok: true });
    rerender(h(Launch, { ...withKit, kit: { linkedin_post: "Second post. Given at an independently organized TEDx event." } }));
    expect(post().value).toBe("Third post. Given at an independently organized TEDx event.");
    expect(screen.getAllByRole("button", { name: "Save edits" }).length).toBeGreaterThan(0);
  });
});

// ---------------------------------------------------------------------------------------------------
// Finding 48: blank-fill in the drill runner
// ---------------------------------------------------------------------------------------------------
describe("finding 48: the blank-fill drill on beats that are not in Latin script", () => {
  const beat = (text: string): BeatRow => ({ id: "b1", order: 1, section_id: null, text, first_words: text.split(" ").slice(0, 3).join(" "), purpose: null, target_seconds: 20, stage_note: null, state: "new", next_review_at: "2026-12-24", interval_days: 1, hits: 0, misses: 0, due: true });
  const drill = (text: string) => h(DrillRunner, { kind: "blank_fill", rows: [beat(text)], onlyDue: false, sample: true, talkId: "t1" });

  it("a Cyrillic beat has words removed and can be checked by typing", () => {
    const text = "Наша идея меняет привычный порядок работы";
    render(drill(text));
    const shown = screen.getByText((content) => content.startsWith("Наша идея")).textContent!;
    expect(shown).toContain("___");
    expect(shown).not.toBe(text);
    expect(screen.getByRole("button", { name: "Check" })).toBeTruthy();
    expect(screen.getByLabelText("Missing words")).toBeTruthy();
  });

  it("typing the removed Cyrillic words back scores as got it", () => {
    render(drill("Наша идея меняет привычный порядок работы"));
    fireEvent.change(screen.getByLabelText("Missing words"), { target: { value: "меняет привычный порядок работы" } });
    fireEvent.click(screen.getByRole("button", { name: "Check" }));
    expect(screen.getByRole("status").textContent).toContain("that is a got it");
    expect(screen.getByRole("button", { name: "Record got it" })).toBeTruthy();
  });

  it("a beat with no word to remove offers no typed check, and never a recorded miss for typing nothing", () => {
    render(drill("Да, это мы"));
    expect(screen.getByText("Да, это мы")).toBeTruthy();
    expect(screen.getByText("This beat is too short to remove a word from. Say it from memory, then mark it yourself.")).toBeTruthy();
    expect(screen.queryByRole("button", { name: "Check" })).toBeNull();
    expect(screen.queryByLabelText("Missing words")).toBeNull();
    expect(screen.queryByRole("button", { name: /^Record/ })).toBeNull();
    // It is still marked by hand.
    expect(screen.getByRole("button", { name: /^Got it/ })).toBeTruthy();
    expect(screen.getByRole("button", { name: /^Missed/ })).toBeTruthy();
  });
});

// ---------------------------------------------------------------------------------------------------
// Finding 49: the practice timer dialog
// ---------------------------------------------------------------------------------------------------
describe("finding 49: the full-screen timer keeps keyboard focus and gives it back", () => {
  // The timer inside a page: a header with a link before it, a footer button after it.
  const page = () => h("div", { id: "shell" },
    h("header", { id: "page-header" }, h("a", { href: "/today" }, "Today")),
    h("main", null, h(TimerScreen, { talkId: "t1", beats: [], doc: null, slotMinutes: 10, targetWpm: 150, measuredWpm: null, wordCount: 0, runs: [], sample: true })),
    h("footer", { id: "page-footer" }, h("button", { type: "button" }, "Help")));
  const open = () => { const opener = screen.getByRole("button", { name: "Open the timer" }); opener.focus(); fireEvent.click(opener); return screen.getByRole("dialog"); };
  const press = (key: string, shiftKey = false) => fireEvent.keyDown(document.activeElement ?? document.body, { key, code: key === " " ? "Space" : key, shiftKey });

  it("opening moves focus into the timer and makes the page behind it inert", () => {
    render(page());
    const dialog = open();
    expect(dialog.contains(document.activeElement)).toBe(true);
    expect(document.activeElement).toBe(focusableIn(dialog)[0]);
    expect(document.getElementById("page-header")!.hasAttribute("inert")).toBe(true);
    expect(document.getElementById("page-footer")!.hasAttribute("inert")).toBe(true);
    // The timer itself and what contains it are not.
    expect(dialog.closest("[inert]")).toBeNull();
    expect(document.body.style.overflow).toBe("hidden");
  });

  it("Tab and Shift+Tab go round inside the timer", () => {
    render(page());
    const dialog = open();
    const items = focusableIn(dialog);
    expect(items.length).toBeGreaterThan(1);   // Start, Reset, Leave (Finish is disabled until the timer has run)
    const last = items[items.length - 1];
    last.focus();
    press("Tab");
    expect(document.activeElement).toBe(items[0]);
    press("Tab", true);
    expect(document.activeElement).toBe(last);
    // Focus that lands outside by any other route is brought back.
    const help = screen.getByText("Help");
    help.focus();
    fireEvent.focusIn(help);
    expect(dialog.contains(document.activeElement)).toBe(true);
  });

  it("Escape closes the timer and returns focus to Open the timer, with the page usable again", async () => {
    render(page());
    open();
    press("Escape");
    await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
    // The button on screen now is a new element: the one that was clicked went away with the page it was in.
    expect(document.activeElement).toBe(screen.getByRole("button", { name: "Open the timer" }));
    expect(document.querySelector("[inert]")).toBeNull();
    expect(document.body.style.overflow).toBe("");
  });

  it("Leave does the same, and the timer can be opened again", async () => {
    render(page());
    open();
    fireEvent.click(screen.getByRole("button", { name: /^Leave/ }));
    await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
    expect(document.activeElement).toBe(screen.getByRole("button", { name: "Open the timer" }));
    const dialog = open();
    expect(dialog.contains(document.activeElement)).toBe(true);
  });

  it("makeOutsideInert leaves alone what was inert already", () => {
    document.body.innerHTML = '<div id="a" inert></div><div id="b"></div><div id="c"><span id="d"></span><span id="e"></span></div>';
    const undo = makeOutsideInert(document.getElementById("d")!);
    expect(["a", "b", "c", "d", "e"].map((id) => document.getElementById(id)!.hasAttribute("inert"))).toEqual([true, true, false, false, true]);
    undo();
    expect(["a", "b", "c", "d", "e"].map((id) => document.getElementById(id)!.hasAttribute("inert"))).toEqual([true, false, false, false, false]);
  });
});
