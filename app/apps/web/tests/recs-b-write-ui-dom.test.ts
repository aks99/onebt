// @vitest-environment jsdom
import React from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { act, cleanup, fireEvent, render, screen } from "@testing-library/react";
import { BriefForm, type BriefProps } from "@/components/write/BriefForm";
import { OutlineEditor } from "@/components/write/OutlineEditor";
import { ScriptStudio, type StudioProps } from "@/components/write/ScriptStudio";
import { IdeaSpark } from "@/components/idea-lab/IdeaSpark";
import { BRIEF_PROMPTS, type OutlineDoc } from "@/lib/write/rules";

// The upstream changes say what they will hide or reset before they run (a question next to the button that asked), the
// brief says what editing a saved brief does, and Idea Lab no longer offers a Stop that stops nothing.

const mocks = vi.hoisted(() => ({
  refresh: vi.fn(), replace: vi.fn(),
  saveBrief: vi.fn(), briefCompleteness: vi.fn(), setStructure: vi.fn(), setTalkLength: vi.fn(),
  saveOutline: vi.fn(), finalizeOutline: vi.fn(), generateOutline: vi.fn(), reopenOutline: vi.fn(),
  startScript: vi.fn(), writeNextSection: vi.fn(), undoDraftStart: vi.fn(), discardDraft: vi.fn(), unlockScript: vi.fn(),
  generateIdeas: vi.fn(), savePastedMaterial: vi.fn(),
}));
vi.mock("next/link", async () => (await import("./helpers/tour-mocks")).createNextLinkMock());
vi.mock("next/navigation", () => ({ useRouter: () => ({ refresh: mocks.refresh, push: vi.fn(), replace: mocks.replace }) }));
vi.mock("@/app/(app)/write/actions", () => ({
  saveBrief: mocks.saveBrief, briefCompleteness: mocks.briefCompleteness, setStructure: mocks.setStructure, setTalkLength: mocks.setTalkLength,
  saveOutline: mocks.saveOutline, finalizeOutline: mocks.finalizeOutline, generateOutline: mocks.generateOutline, reopenOutline: mocks.reopenOutline,
  startScript: mocks.startScript, writeNextSection: mocks.writeNextSection, undoDraftStart: mocks.undoDraftStart, discardDraft: mocks.discardDraft, saveScriptEdit: vi.fn(),
  lockScript: vi.fn(), restoreVersion: vi.fn(), runPass: vi.fn(), scoreScript: vi.fn(), setScriptDeadline: vi.fn(), unlockScript: mocks.unlockScript,
}));
vi.mock("@/app/(app)/find/idea-lab/actions", () => ({ generateIdeas: mocks.generateIdeas, savePastedMaterial: mocks.savePastedMaterial }));

const h = React.createElement;
const flush = () => act(async () => { for (let i = 0; i < 8; i++) await Promise.resolve(); });
const click = (name: string | RegExp) => fireEvent.click(screen.getByRole("button", { name }));
const none = (name: string | RegExp) => expect(screen.queryByRole("button", { name })).toBeNull();
beforeEach(() => { vi.resetAllMocks(); vi.stubGlobal("React", React); });
afterEach(() => { cleanup(); vi.unstubAllGlobals(); document.body.innerHTML = ""; });

describe("Idea Lab: no Stop that stops nothing", () => {
  const spark = () => render(h(IdeaSpark, { talkId: "t1", initialText: "x".repeat(400), allowanceLeft: 3, interviewHref: "/find/idea-lab/interview" }));
  it("while the set is being made there is no Stop, the button stays off, and a second press cannot start a second set", async () => {
    let finish!: (v: unknown) => void;
    mocks.savePastedMaterial.mockResolvedValue({ ok: true });
    mocks.generateIdeas.mockReturnValue(new Promise((done) => { finish = done; }));
    spark();
    click("Draft five ideas with our system"); await flush();
    none(/^Stop$/);
    expect(screen.getByText(/cannot be stopped/)).toBeTruthy();
    const again = screen.getAllByRole("button").find((b) => /Writing your five ideas/.test(b.textContent ?? ""));
    if (again) fireEvent.click(again);
    await flush();
    expect(mocks.generateIdeas).toHaveBeenCalledTimes(1);
    await act(async () => { finish({ ok: true, data: {} }); await Promise.resolve(); });
    await flush();
    expect(mocks.generateIdeas).toHaveBeenCalledTimes(1);
  });
});

describe("the Idea Brief says what editing a saved brief does", () => {
  const filler = Object.fromEntries(BRIEF_PROMPTS.map((q) => [q.key, "x".repeat(120)]));
  const props = (over: Partial<BriefProps> = {}): BriefProps => ({ talkId: "t1", briefId: "b1", revision: 3, initial: filler, isDraft: false, completeness: null, slotMinutes: 10, targetWpm: 150, measuredWpm: null, template: "classic", ...over });
  it("a saved brief shows it, and it says the outline waits and the voice material leaves it out", () => {
    render(h(BriefForm, props()));
    const note = screen.getByText(/If you change this saved brief, it goes back to a draft/);
    expect(note.textContent).toMatch(/outline cannot be drafted/);
    expect(note.textContent).toMatch(/voice/);
    expect(note.getAttribute("role")).toBe("status");
  });
  it("a draft brief does not show it", () => {
    render(h(BriefForm, props({ isDraft: true })));
    expect(screen.queryByText(/goes back to a draft/)).toBeNull();
    expect(screen.queryByText(/is a draft again/)).toBeNull();
  });
  it("typing in a saved brief changes the wording to say it is a draft now", async () => {
    mocks.saveBrief.mockResolvedValue({ ok: true, data: { id: "b1", briefId: "b1", revision: 4, isDraft: true, chars: 1, saved: false } });
    render(h(BriefForm, props()));
    fireEvent.change(screen.getByLabelText(BRIEF_PROMPTS[0].label), { target: { value: "A new start to this answer." } });
    expect(screen.getByText(/This brief is a draft again/)).toBeTruthy();
    expect(screen.queryByText(/If you change this saved brief/)).toBeNull();
  });
});

describe("the outline names what it will change before it does it", () => {
  const sec = (id: string, purpose: string) => ({ id, kind: "hook" as const, purpose, talking_points: [{ id: `${id}-p1`, kind: "claim" as const, text: "The night shift", source: "brief" as const, consent: "not_a_story" as const }], story_slot: false, target_seconds: 60, target_words: 150, ending_point: false });
  const doc: OutlineDoc = { sections: [sec("a", "Open")] };
  const editor = (status: "draft" | "final", over: Record<string, unknown> = {}) => render(h(OutlineEditor, { talkId: "t1", versionId: "v1", doc, status, versions: [], slotMinutes: 10, hasBrief: true, outlinesLeft: 3, hasScript: false, ...over } as never));
  it("Draft again over an outline asks first, and Keep leaves everything as it was", async () => {
    editor("draft");
    click("Draft again from my brief");
    expect(mocks.generateOutline).not.toHaveBeenCalled();
    const q = screen.getByText(/Draft the outline again from your brief/);
    expect(q.textContent).toMatch(/uses one outline/);
    expect(q.textContent).toMatch(/finalized again/);
    expect(q.textContent).toMatch(/kept under Versions/);
    click("No, keep this outline"); await flush();
    expect(screen.queryByText(/Draft the outline again/)).toBeNull();
    expect(mocks.generateOutline).not.toHaveBeenCalled();
  });
  it("Yes drafts it, naming the version it replaces", async () => {
    mocks.generateOutline.mockResolvedValue({ ok: true, data: { versionId: "v2", version: 2, notice: null } });
    editor("draft");
    click("Draft again from my brief"); click("Yes, draft again"); await flush();
    expect(mocks.generateOutline).toHaveBeenCalledWith("t1");
    expect(mocks.replace).toHaveBeenCalledWith("/write/outline?v=v2");
  });
  it("the first draft, with nothing to replace, does not ask", async () => {
    mocks.generateOutline.mockResolvedValue({ ok: true, data: { versionId: "v1", version: 1, notice: null } });
    render(h(OutlineEditor, { talkId: "t1", versionId: null, doc: null, status: null, versions: [], slotMinutes: 10, hasBrief: true, outlinesLeft: 3, hasScript: false } as never));
    click("Draft my outline with our system"); await flush();
    expect(mocks.generateOutline).toHaveBeenCalledTimes(1);
  });
  it("Reopen to edit says the script waits for it to be finalized again, and the script part appears only when there is a script", async () => {
    mocks.reopenOutline.mockResolvedValue({ ok: true });
    editor("final", { hasScript: true });
    click("Reopen to edit");
    expect(mocks.reopenOutline).not.toHaveBeenCalled();
    const q = screen.getByText(/Reopen this outline to edit/);
    expect(q.textContent).toMatch(/script cannot be drafted or continued until you finalize it again/);
    expect(q.textContent).toMatch(/earlier outline/);
    click("Yes, reopen it"); await flush();
    expect(mocks.reopenOutline).toHaveBeenCalledWith("v1");
  });
  it("without a script, Reopen leaves the script sentence out and No keeps it final", async () => {
    editor("final");
    click("Reopen to edit");
    expect(screen.getByText(/Reopen this outline to edit/).textContent).not.toMatch(/Your script stays/);
    click("No, keep it final");
    expect(mocks.reopenOutline).not.toHaveBeenCalled();
    expect(screen.getByRole("button", { name: "Reopen to edit" })).toBeTruthy();
  });
});

describe("the script names what it will hide or reset before it does it", () => {
  const sec = (id: string, text: string) => ({ id, kind: "hook" as const, title: id, text, target_seconds: 60, ending_point: false, covered_point_ids: [] as string[], uncovered: [] as { id: string; why: string }[] });
  const outline: OutlineDoc = { sections: [{ id: "a", kind: "hook", purpose: "Open", talking_points: [{ id: "p1", kind: "claim", text: "The night shift", source: "brief", consent: "not_a_story" }], story_slot: false, target_seconds: 60, target_words: 150, ending_point: false }] };
  const base: StudioProps = { talkId: "t1", scriptId: "s1", outline, outlineFinal: true, outlineChangedAfterScript: false, doc: null, draft: null, versionId: null, versions: [], lockedVersionId: null, slotMinutes: 10, targetWpm: 150, measuredWpm: null, rubric: null, deadline: null, hasMemberAccess: true, draftsLeft: 2, passesLeft: 5, uiMode: "expert" };
  const version = { id: "v1", version: 1, source: "llm", pass_key: null, word_count: 4, est_seconds: 10, post_lock: false, created_at: "2026-12-01", rubric: null };
  const saved = { ...base, doc: { sections: [sec("a", "Old words here.")] }, versionId: "v1", versions: [version] };

  it("Draft again over a script says it uses a draft, keeps saved versions and needs a new score and fact-check", async () => {
    mocks.startScript.mockResolvedValue({ ok: false, code: "X", message: "stop" });
    render(h(ScriptStudio, { ...saved, outlineChangedAfterScript: true }));
    click(/Draft again from my finalized outline/);
    expect(mocks.startScript).not.toHaveBeenCalled();
    const q = screen.getByText(/Draft the script again/);
    expect(q.textContent).toMatch(/uses one script draft/);
    expect(q.textContent).toMatch(/saved versions are kept/);
    expect(q.textContent).toMatch(/no score yet/);
    expect(q.textContent).toMatch(/fact-check/);
    click("No, keep my script"); await flush();
    expect(mocks.startScript).not.toHaveBeenCalled();
    click(/Draft again from my finalized outline/); click("Yes, draft again"); await flush();
    expect(mocks.startScript).toHaveBeenCalledWith("t1");
  });
  it("Start again over a draft from an earlier outline says how many written sections are set aside", async () => {
    mocks.startScript.mockResolvedValue({ ok: false, code: "X", message: "stop" });
    render(h(ScriptStudio, { ...base, draft: { sections: [sec("a", "Written."), sec("b", "")] }, draftId: "d1", canDiscard: true, draftFromEarlierOutline: true }));
    click("Start again from my current outline");
    expect(screen.getByText(/already written in the earlier draft/).textContent).toMatch(/The 1 of 2 sections/);
    expect(mocks.startScript).not.toHaveBeenCalled();
    click("Yes, start again"); await flush();
    expect(mocks.startScript).toHaveBeenCalledWith("t1", true);
  });
  it("Unlock asks after the reason is typed: it names the beat map and practice progress, and No keeps the lock", async () => {
    mocks.unlockScript.mockResolvedValue({ ok: true });
    render(h(ScriptStudio, { ...saved, lockedVersionId: "v1" }));
    fireEvent.change(screen.getByLabelText(/Why unlock/), { target: { value: "I want to change the ending." } });
    fireEvent.submit(screen.getByLabelText(/Why unlock/).closest("form")!);
    const q = screen.getByText(/Unlock this script\?/);
    expect(q.textContent).toMatch(/beat map and your practice progress are hidden/);
    expect(mocks.unlockScript).not.toHaveBeenCalled();
    click("No, keep it locked");
    expect(screen.queryByText(/Unlock this script\?/)).toBeNull();
    expect(mocks.unlockScript).not.toHaveBeenCalled();
  });
  it("Yes unlocks with the reason that was typed", async () => {
    mocks.unlockScript.mockResolvedValue({ ok: true });
    render(h(ScriptStudio, { ...saved, lockedVersionId: "v1" }));
    fireEvent.change(screen.getByLabelText(/Why unlock/), { target: { value: "I want to change the ending." } });
    fireEvent.submit(screen.getByLabelText(/Why unlock/).closest("form")!);
    click("Yes, unlock it"); await flush();
    expect(mocks.unlockScript).toHaveBeenCalledWith("s1", "I want to change the ending.");
  });
});
