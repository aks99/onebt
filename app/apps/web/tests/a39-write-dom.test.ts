// @vitest-environment jsdom
import React from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { act, cleanup, fireEvent, render, renderHook, screen, within } from "@testing-library/react";
import { BriefForm, type BriefProps } from "@/components/write/BriefForm";
import { OutlineEditor } from "@/components/write/OutlineEditor";
import { ScriptStudio, type StudioProps } from "@/components/write/ScriptStudio";
import { StoryBank } from "@/components/write/StoryBank";
import { FactcheckPanel } from "@/components/write/FactcheckPanel";
import { useServerState } from "@/components/ui/useServerState";
import { BRIEF_PROMPTS, type OutlineDoc, type ScriptDoc } from "@/lib/write/rules";
import type { StoryCard } from "@/lib/phase2b-client";

// Astra 6.3, group C (Write), on the screen: A2-H1, H2, H3, M2, M4, M6, M7, M8, M9, L1.

const mocks = vi.hoisted(() => ({
  refresh: vi.fn(), replace: vi.fn(),
  saveBrief: vi.fn(), briefCompleteness: vi.fn(), setStructure: vi.fn(), setTalkLength: vi.fn(),
  saveOutline: vi.fn(), finalizeOutline: vi.fn(), generateOutline: vi.fn(), reopenOutline: vi.fn(),
  startScript: vi.fn(), writeNextSection: vi.fn(), undoDraftStart: vi.fn(), discardDraft: vi.fn(), saveScriptEdit: vi.fn(),
  post: vi.fn(), ai: vi.fn(),
}));
vi.mock("next/link", async () => (await import("./helpers/tour-mocks")).createNextLinkMock());
vi.mock("next/navigation", () => ({ useRouter: () => ({ refresh: mocks.refresh, push: vi.fn(), replace: mocks.replace }) }));
vi.mock("@/app/(app)/write/actions", () => ({
  saveBrief: mocks.saveBrief, briefCompleteness: mocks.briefCompleteness, setStructure: mocks.setStructure, setTalkLength: mocks.setTalkLength,
  saveOutline: mocks.saveOutline, finalizeOutline: mocks.finalizeOutline, generateOutline: mocks.generateOutline, reopenOutline: mocks.reopenOutline,
  startScript: mocks.startScript, writeNextSection: mocks.writeNextSection, undoDraftStart: mocks.undoDraftStart, discardDraft: mocks.discardDraft, saveScriptEdit: mocks.saveScriptEdit,
  lockScript: vi.fn(), restoreVersion: vi.fn(), runPass: vi.fn(), scoreScript: vi.fn(), setScriptDeadline: vi.fn(), unlockScript: vi.fn(), runFactcheck: vi.fn(), updateClaim: vi.fn(),
}));
vi.mock("@/lib/phase2b-client", async (load) => ({ ...await load<typeof import("@/lib/phase2b-client")>(), postPhase2b: mocks.post, callPhase2bAi: mocks.ai }));

const h = React.createElement;
function deferred<T>() { let resolve!: (value: T) => void; const promise = new Promise<T>((done) => { resolve = done; }); return { promise, resolve }; }
const flush = () => act(async () => { for (let i = 0; i < 8; i++) await Promise.resolve(); });
const settle = <T,>(d: { resolve: (value: T) => void }, value: T) => act(async () => { d.resolve(value); for (let i = 0; i < 8; i++) await Promise.resolve(); });

beforeEach(() => { vi.resetAllMocks(); vi.stubGlobal("React", React); });
afterEach(() => { cleanup(); vi.unstubAllGlobals(); document.body.innerHTML = ""; });

// ---------------------------------------------------------------------------------------------------
describe("A2-H1 and A2-M2: the Idea Brief with two tabs", () => {
  const first = BRIEF_PROMPTS[0], second = BRIEF_PROMPTS[1];
  const filler = Object.fromEntries(BRIEF_PROMPTS.slice(2).map((q) => [q.key, "x".repeat(120)]));
  const initial = { ...filler, [first.key]: "First start.", [second.key]: "Second start." };
  const props: BriefProps = { talkId: "t1", briefId: "b1", revision: 3, initial, isDraft: true, completeness: null, slotMinutes: 10, targetWpm: 150, measuredWpm: null, template: "classic" };
  const field = (q: { label: string }) => screen.getByLabelText(q.label) as HTMLTextAreaElement;
  const ok = (revision: number) => ({ ok: true, data: { id: "b1", briefId: "b1", revision, isDraft: true, chars: 1, saved: false } });

  it("every save names the brief and revision of the save before it, and two saves are never in the air together", async () => {
    const a = deferred<unknown>(), b = deferred<unknown>();
    mocks.saveBrief.mockReturnValueOnce(a.promise).mockReturnValueOnce(b.promise);
    render(h(BriefForm, props));
    fireEvent.change(field(first), { target: { value: "First A." } }); fireEvent.blur(field(first));
    fireEvent.change(field(first), { target: { value: "First B." } }); fireEvent.blur(field(first));
    expect(mocks.saveBrief).toHaveBeenCalledTimes(1);
    expect(mocks.saveBrief.mock.calls[0][3]).toEqual({ briefId: "b1", revision: 3 });
    await settle(a, ok(4));
    expect(mocks.saveBrief).toHaveBeenCalledTimes(2);
    expect(mocks.saveBrief.mock.calls[1][3]).toEqual({ briefId: "b1", revision: 4 });
    await settle(b, ok(5));
  });

  it("a conflict merges per question: the other tab's text where I did not type, mine where I did, then one retry", async () => {
    const theirs = { ...initial, [second.key]: "Second from the other tab." };
    mocks.saveBrief
      .mockResolvedValueOnce({ ok: false, code: "CONFLICT", message: "x", detail: { briefId: "b1", revision: 9, isDraft: true, answers: theirs } })
      .mockResolvedValueOnce(ok(10));
    render(h(BriefForm, props));
    fireEvent.change(field(first), { target: { value: "First, typed here." } }); fireEvent.blur(field(first));
    await flush();
    expect(mocks.saveBrief).toHaveBeenCalledTimes(2);
    expect(mocks.saveBrief.mock.calls[1][1]).toMatchObject({ [first.key]: "First, typed here.", [second.key]: "Second from the other tab." });
    expect(mocks.saveBrief.mock.calls[1][3]).toEqual({ briefId: "b1", revision: 9 });
    expect(field(second).value).toBe("Second from the other tab.");
    expect(field(first).value).toBe("First, typed here.");
  });

  it("a save that waited behind a merge does not put back the text from before it", async () => {
    const a = deferred<unknown>();
    const theirs = { ...initial, [second.key]: "Second from the other tab." };
    mocks.saveBrief.mockReturnValueOnce(a.promise).mockResolvedValueOnce(ok(10)).mockResolvedValue(ok(11));
    render(h(BriefForm, props));
    fireEvent.change(field(first), { target: { value: "First A." } }); fireEvent.blur(field(first));
    fireEvent.change(field(first), { target: { value: "First B." } }); fireEvent.blur(field(first));   // waits behind the first
    await settle(a, { ok: false, code: "CONFLICT", message: "x", detail: { briefId: "b1", revision: 9, isDraft: true, answers: theirs } });
    await flush();
    for (const call of mocks.saveBrief.mock.calls.slice(1)) expect(call[1][second.key]).toBe("Second from the other tab.");
    expect(mocks.saveBrief.mock.calls.at(-1)![1][first.key]).toBe("First B.");
    expect(mocks.saveBrief.mock.calls.length).toBeGreaterThan(2);
  });

  it("two conflicts in a row are both merged, and a failed retry leaves the merged text on screen", async () => {
    const one = { ...initial, [second.key]: "Second, once." }, two = { ...initial, [second.key]: "Second, twice." };
    const conflict = (revision: number, answers: Record<string, string>) => ({ ok: false, code: "CONFLICT", message: "x", detail: { briefId: "b1", revision, isDraft: true, answers } });
    mocks.saveBrief.mockResolvedValueOnce(conflict(9, one)).mockResolvedValueOnce(conflict(10, two)).mockResolvedValueOnce({ ok: false, code: "SAVE_FAILED", message: "Could not save." });
    render(h(BriefForm, props));
    fireEvent.change(field(first), { target: { value: "First, typed here." } }); fireEvent.blur(field(first));
    await flush();
    expect(mocks.saveBrief.mock.calls[2][1]).toMatchObject({ [first.key]: "First, typed here.", [second.key]: "Second, twice." });
    expect(mocks.saveBrief.mock.calls[2][3]).toEqual({ briefId: "b1", revision: 10 });
    expect(field(second).value).toBe("Second, twice.");
    expect(field(first).value).toBe("First, typed here.");
  });

  it("when the same question changed in both tabs, my text stays, saving stops, the question is named, and the member chooses", async () => {
    const theirs = { ...initial, [first.key]: "First from the other tab." };
    mocks.saveBrief.mockResolvedValueOnce({ ok: false, code: "CONFLICT", message: "x", detail: { briefId: "b1", revision: 9, isDraft: true, answers: theirs } }).mockResolvedValue(ok(10));
    render(h(BriefForm, props));
    fireEvent.change(field(first), { target: { value: "First, mine." } }); fireEvent.blur(field(first));
    await flush();
    const notice = screen.getByRole("alert");
    expect(notice.textContent).toContain(first.label);
    expect(notice.textContent).toContain("First from the other tab.");
    expect(field(first).value).toBe("First, mine.");
    // Autosave is paused: more typing sends nothing.
    fireEvent.change(field(second), { target: { value: "More typing." } }); fireEvent.blur(field(second));
    await flush();
    expect(mocks.saveBrief).toHaveBeenCalledTimes(1);
    // Use the other one: their text goes on screen and is saved with the new revision.
    fireEvent.click(within(notice).getByRole("button", { name: "Use the other one" }));
    await flush();
    expect(field(first).value).toBe("First from the other tab.");
    expect(mocks.saveBrief).toHaveBeenCalledTimes(2);
    expect(mocks.saveBrief.mock.calls[1][1]).toMatchObject({ [first.key]: "First from the other tab.", [second.key]: "More typing." });
    expect(mocks.saveBrief.mock.calls[1][3]).toEqual({ briefId: "b1", revision: 9 });
    expect(screen.queryByRole("alert")).toBeNull();
  });

  it("Keep mine saves my text over the other tab's", async () => {
    const theirs = { ...initial, [first.key]: "First from the other tab." };
    mocks.saveBrief.mockResolvedValueOnce({ ok: false, code: "CONFLICT", message: "x", detail: { briefId: "b1", revision: 9, isDraft: true, answers: theirs } }).mockResolvedValue(ok(10));
    render(h(BriefForm, props));
    fireEvent.change(field(first), { target: { value: "First, mine." } }); fireEvent.blur(field(first));
    await flush();
    fireEvent.click(screen.getByRole("button", { name: "Keep mine" }));
    await flush();
    expect(mocks.saveBrief.mock.calls[1][1][first.key]).toBe("First, mine.");
  });

  it("completeness advice and thin labels show only while the answers on screen are the ones assessed", () => {
    const completeness = { answers: [{ key: first.key, present: true, strength: "thin", ask: "Say more." }], ready_for_outline: false, note: "Needs detail." };
    render(h(BriefForm, { ...props, completeness }));
    expect(screen.getByText(/Needs detail\./)).toBeTruthy();
    expect(screen.getByText("thin")).toBeTruthy();
    fireEvent.change(document.getElementById(`brief-${first.key}`)!, { target: { value: "Changed." } });
    expect(screen.queryByText(/Needs detail\./)).toBeNull();
    expect(screen.queryByText("thin")).toBeNull();
    expect(screen.getByText(/advice was for your earlier answers/)).toBeTruthy();
  });

  it("500 spaces do not open Save brief", () => {
    render(h(BriefForm, { ...props, initial: { [first.key]: " ".repeat(600) } }));
    expect((screen.getByRole("button", { name: "Save brief" }) as HTMLButtonElement).disabled).toBe(true);
  });
});

// ---------------------------------------------------------------------------------------------------
describe("A2-H2 and A2-M4: the Outline editor", () => {
  const sec = (id: string, purpose: string, text = "") => ({ id, kind: "hook" as const, purpose, talking_points: text ? [{ id: `${id}-p1`, kind: "claim" as const, text, source: "brief" as const, consent: "not_a_story" as const }] : [], story_slot: false, target_seconds: 60, target_words: 150, ending_point: false });
  const doc: OutlineDoc = { sections: [sec("a", "Open", "The night shift")] };
  const editor = (d: OutlineDoc | null = doc, over: Record<string, unknown> = {}) => render(h(OutlineEditor, { talkId: "t1", versionId: "v1", doc: d, status: "draft", versions: [], slotMinutes: 10, hasBrief: true, outlinesLeft: 3, hasScript: false, ...over } as never));
  const purpose = () => screen.getByLabelText("Purpose") as HTMLInputElement;

  it("while a save runs the fields are read-only with a status line, and nothing typed is replaced", async () => {
    const save = deferred<unknown>();
    mocks.saveOutline.mockReturnValue(save.promise);
    editor();
    fireEvent.change(purpose(), { target: { value: "Open, edited" } });
    fireEvent.click(screen.getByRole("button", { name: "Save edits" }));
    await flush();
    expect(mocks.saveOutline).toHaveBeenCalledWith("v1", expect.objectContaining({ sections: [expect.objectContaining({ purpose: "Open, edited" })] }));
    expect(purpose().disabled).toBe(true);
    expect(purpose().value).toBe("Open, edited");
    expect(screen.getByText(/read-only until this finishes/)).toBeTruthy();
    await settle(save, { ok: true, data: { versionId: "v2" } });
    expect(purpose().disabled).toBe(false);
  });

  it("useServerState keeps dirty text for the same version, and takes the server's text for another version", () => {
    const { result, rerender } = renderHook(({ server, version, dirty }) => useServerState(server, version, { dirty }), { initialProps: { server: "saved", version: "v1", dirty: false } });
    act(() => result.current[1]("typed, not saved"));
    rerender({ server: "newer from server", version: "v1", dirty: true });
    expect(result.current[0]).toBe("typed, not saved");
    rerender({ server: "other version", version: "v2", dirty: true });
    expect(result.current[0]).toBe("other version");
    rerender({ server: "later", version: "v2", dirty: false });
    expect(result.current[0]).toBe("later");
  });

  it("deleting the last section is allowed, but Save and Finalize stay off and say why", () => {
    editor();
    fireEvent.change(purpose(), { target: { value: "Open, edited" } });
    fireEvent.click(screen.getByRole("button", { name: "Delete section" }));
    expect((screen.getByRole("button", { name: "Save edits" }) as HTMLButtonElement).disabled).toBe(true);
    expect((screen.getByRole("button", { name: "Finalize outline" }) as HTMLButtonElement).disabled).toBe(true);
    expect(screen.getByRole("alert").textContent).toContain("at least one section with a purpose or a talking point");
  });
});

// ---------------------------------------------------------------------------------------------------
describe("A2-H3 and A2-M6: Script Studio", () => {
  const sec = (id: string, text: string, extra: Record<string, unknown> = {}) => ({ id, kind: "hook" as const, title: id, text, target_seconds: 60, ending_point: false, covered_point_ids: [] as string[], uncovered: [] as { id: string; why: string }[], ...extra });
  const outline: OutlineDoc = { sections: [{ id: "a", kind: "hook", purpose: "Open", talking_points: [{ id: "p1", kind: "claim", text: "The night shift", source: "brief", consent: "not_a_story" }, { id: "p2", kind: "claim", text: "The stop rule", source: "brief", consent: "not_a_story" }], story_slot: false, target_seconds: 60, target_words: 150, ending_point: false }] };
  const base: StudioProps = { talkId: "t1", scriptId: "s1", outline, outlineFinal: true, outlineChangedAfterScript: false, doc: null, draft: null, versionId: null, versions: [], lockedVersionId: null, slotMinutes: 10, targetWpm: 150, measuredWpm: null, rubric: null, deadline: null, hasMemberAccess: true, draftsLeft: 2, passesLeft: 5, uiMode: "expert" };
  const version = { id: "v1", version: 1, source: "llm", pass_key: null, word_count: 4, est_seconds: 10, post_lock: false, created_at: "2026-12-01", rubric: null };

  it("a partial draft from an earlier outline is not offered for continuing: start again or discard", async () => {
    const draft: ScriptDoc = { sections: [sec("a", "Written."), sec("b", "")] };
    mocks.startScript.mockResolvedValue({ ok: false, code: "X", message: "stop" });
    render(h(ScriptStudio, { ...base, draft, draftId: "d1", canDiscard: true, draftFromEarlierOutline: true }));
    expect(screen.queryByRole("button", { name: /Continue writing/ })).toBeNull();
    expect(screen.getByText(/written from an earlier outline/)).toBeTruthy();
    expect(screen.getByRole("button", { name: "Discard this draft" })).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: "Start again from my current outline" }));
    fireEvent.click(screen.getByRole("button", { name: "Yes, start again" }));
    await flush();
    expect(mocks.startScript).toHaveBeenCalledWith("t1", true);
  });

  it("a draft from the current outline still says Continue writing", () => {
    render(h(ScriptStudio, { ...base, draft: { sections: [sec("a", "Written."), sec("b", "")] }, draftFromEarlierOutline: false }));
    expect(screen.getByRole("button", { name: /Continue writing/ })).toBeTruthy();
    expect(screen.queryByRole("button", { name: "Start again from my current outline" })).toBeNull();
  });

  it("editing a section marks it, says coverage was not checked, and does not list points as covered", () => {
    const doc: ScriptDoc = { sections: [sec("a", "Night shift and the stop rule.", { covered_point_ids: ["p1", "p2"] })] };
    render(h(ScriptStudio, { ...base, doc, versionId: "v1", versions: [version] }));
    expect(screen.getByText(/Covers 2 of 2 talking points/)).toBeTruthy();
    fireEvent.change(screen.getByLabelText("Section 1 text"), { target: { value: "Something quite different." } });
    expect(screen.queryByText(/Covers 2 of 2 talking points/)).toBeNull();
    expect(screen.getByText("Coverage not checked since the text changed")).toBeTruthy();
    expect(screen.getByText(/1 section has new text/)).toBeTruthy();
  });

  it("the member can settle it with ticks and 'I checked this section', and the save sends that section id", async () => {
    mocks.saveScriptEdit.mockResolvedValue({ ok: true, data: { versionId: "v2", version: 2 } });
    const doc: ScriptDoc = { sections: [sec("a", "Night shift and the stop rule.", { covered_point_ids: ["p1", "p2"] })] };
    render(h(ScriptStudio, { ...base, doc, versionId: "v1", versions: [version] }));
    fireEvent.change(screen.getByLabelText("Section 1 text"), { target: { value: "Only the night shift now." } });
    fireEvent.click(screen.getByLabelText("The stop rule"));
    fireEvent.click(screen.getByRole("button", { name: "I checked this section" }));
    expect(screen.getByText(/Covers 1 of 2 talking points, 1 uncovered/)).toBeTruthy();
    expect(screen.queryByText("Coverage not checked since the text changed")).toBeNull();
    fireEvent.click(screen.getByRole("button", { name: "Save edits" }));
    await flush();
    const [, sent, baseId, settled] = mocks.saveScriptEdit.mock.calls[0];
    expect(baseId).toBe("v1");
    expect(settled).toEqual(["a"]);
    expect(sent.sections[0]).toMatchObject({ covered_point_ids: ["p1"], text: "Only the night shift now." });
    expect("coverage_checked" in sent.sections[0]).toBe(false);
  });

  it("a section the AI wrote has fresh coverage and no mark", () => {
    const doc: ScriptDoc = { sections: [sec("a", "Fresh from the AI.", { covered_point_ids: ["p1"] })] };
    render(h(ScriptStudio, { ...base, doc, versionId: "v1", versions: [version] }));
    expect(screen.queryByText(/Coverage not checked/)).toBeNull();
    expect(screen.getByText(/Covers 1 of 2 talking points/)).toBeTruthy();
  });
});

// ---------------------------------------------------------------------------------------------------
describe("A2-M7, M8, M9: the Story Bank", () => {
  const bank = (initial: StoryCard[] = []) => render(h(StoryBank, { talkId: "t1", initial, lockedIdea: "Stop rules" }));
  const card = (id: string, title: string): StoryCard => ({ id, prompt_key: "custom", raw_notes: "", title, moment: "", turning_point: "", takeaway: "", placement: "middle" });
  const title = () => screen.getByLabelText("Title") as HTMLInputElement;

  it("choosing another card with unsaved text asks Save, Discard or Cancel", async () => {
    mocks.post.mockResolvedValue({ ok: true, data: { id: "s1" } });
    bank([card("s1", "One"), card("s2", "Two")]);
    fireEvent.click(screen.getAllByRole("button", { name: "Edit" })[0]);
    fireEvent.change(title(), { target: { value: "One, changed" } });
    fireEvent.click(screen.getAllByRole("button", { name: "Edit" })[1]);
    const ask = screen.getByRole("group", { name: "Unsaved story" });
    expect(within(ask).getAllByRole("button").map((b) => b.textContent)).toEqual(["Save", "Discard", "Cancel"]);
    expect(title().value).toBe("One, changed");
    fireEvent.click(within(ask).getByRole("button", { name: "Cancel" }));
    expect(title().value).toBe("One, changed");
    fireEvent.click(screen.getAllByRole("button", { name: "Edit" })[1]);
    fireEvent.click(within(screen.getByRole("group", { name: "Unsaved story" })).getByRole("button", { name: "Discard" }));
    expect(title().value).toBe("Two");
    expect(mocks.post).not.toHaveBeenCalled();
  });

  it("Save in that question saves the first story and then opens the next", async () => {
    mocks.post.mockResolvedValue({ ok: true, data: { id: "s1" } });
    bank([card("s1", "One"), card("s2", "Two")]);
    fireEvent.click(screen.getAllByRole("button", { name: "Edit" })[0]);
    fireEvent.change(title(), { target: { value: "One, changed" } });
    fireEvent.click(screen.getByRole("button", { name: "Add a card by hand" }));
    fireEvent.click(within(screen.getByRole("group", { name: "Unsaved story" })).getByRole("button", { name: "Save" }));
    await flush();
    expect(mocks.post).toHaveBeenCalledWith(expect.objectContaining({ kind: "story_save", id: "s1", title: "One, changed" }));
    expect(title().value).toBe("");
    expect(screen.getByText("New story")).toBeTruthy();
  });

  it("with nothing typed, switching cards does not ask", () => {
    bank([card("s1", "One"), card("s2", "Two")]);
    fireEvent.click(screen.getAllByRole("button", { name: "Edit" })[0]);
    fireEvent.click(screen.getAllByRole("button", { name: "Edit" })[1]);
    expect(screen.queryByRole("group", { name: "Unsaved story" })).toBeNull();
    expect(title().value).toBe("Two");
  });

  it("drafted cards that fail to save stay on screen with Save this one and Dismiss, and the generation does not move until each is dealt with", async () => {
    mocks.ai.mockResolvedValue({ ok: true, data: { stories: [{ title: "A", moment: "", turning_point: "", takeaway: "", placement: "hook" }, { title: "B", moment: "", turning_point: "", takeaway: "", placement: "close" }] }, generation: "g1" });
    mocks.post.mockResolvedValueOnce({ ok: true, data: { id: "a" } }).mockResolvedValueOnce({ ok: false, code: "SAVE_FAILED", message: "Could not save B." }).mockResolvedValue({ ok: true, data: { id: "b" } });
    bank();
    fireEvent.change(screen.getByLabelText("Your raw notes"), { target: { value: "A long enough note about a turning point." } });
    fireEvent.click(screen.getByRole("button", { name: /Draft story cards/ })); await flush();
    expect(screen.getByRole("heading", { name: "Not saved yet" })).toBeTruthy();
    expect(screen.getByText("Could not save B.")).toBeTruthy();
    // A second draft press still carries the old generation (null): nothing new was drafted or charged.
    mocks.ai.mockClear();
    fireEvent.click(screen.getByRole("button", { name: "Save this one" })); await flush();
    expect(screen.queryByRole("heading", { name: "Not saved yet" })).toBeNull();
    fireEvent.click(screen.getByRole("button", { name: /Draft story cards/ })); await flush();
    expect(mocks.ai.mock.calls[0][3]).toBe("g1");
  });

  it("Dismiss removes the card and lets the generation move on", async () => {
    mocks.ai.mockResolvedValue({ ok: true, data: { stories: [{ title: "A", moment: "", turning_point: "", takeaway: "", placement: "hook" }] }, generation: "g1" });
    mocks.post.mockResolvedValue({ ok: false, code: "SAVE_FAILED", message: "Could not save A." });
    bank();
    fireEvent.change(screen.getByLabelText("Your raw notes"), { target: { value: "A long enough note about a turning point." } });
    fireEvent.click(screen.getByRole("button", { name: /Draft story cards/ })); await flush();
    fireEvent.click(screen.getByRole("button", { name: "Dismiss" }));
    expect(screen.queryByRole("heading", { name: "Not saved yet" })).toBeNull();
    mocks.ai.mockClear();
    fireEvent.click(screen.getByRole("button", { name: /Draft story cards/ })); await flush();
    expect(mocks.ai.mock.calls[0][3]).toBe("g1");
  });

  it("the story fields stop at the shared limit and show a counter near it", () => {
    bank();
    fireEvent.click(screen.getByRole("button", { name: "Add a card by hand" }));
    expect(title().maxLength).toBe(300);
    expect((screen.getByLabelText("The moment") as HTMLTextAreaElement).maxLength).toBe(12000);
    fireEvent.change(title(), { target: { value: "t".repeat(260) } });
    expect(screen.getByText(/260 of 300 characters/)).toBeTruthy();
  });

  it("an overlong card is refused with the field and the limit, never cut", async () => {
    bank([{ ...card("s1", "t".repeat(301)) }]);
    fireEvent.click(screen.getByRole("button", { name: "Edit" }));
    fireEvent.click(screen.getByRole("button", { name: "Save story" })); await flush();
    expect(screen.getByRole("alert").textContent).toContain("Title is too long. The limit is 300 characters.");
    expect(mocks.post).not.toHaveBeenCalled();
  });
});

// ---------------------------------------------------------------------------------------------------
describe("A2-L1: the fact-check number indicator", () => {
  it("a claim with 50 does not cover a script number 5", () => {
    const claim = { id: "c1", section_id: "a", text: "Fifty percent, that is 50 of them.", claim_type: null, risk: null, status: "needs_source", source_url: null, note: null, r5_flag: false, overclaim_flag: false };
    render(h(FactcheckPanel, { versionId: "v1", version: 1, claims: [claim], sections: [{ id: "a", title: "A" }], numbersInScript: ["5", "50"] }));
    expect(screen.getByText(/2 numbers in the script, 1 in the claim list; check: 5\./)).toBeTruthy();
  });
});
