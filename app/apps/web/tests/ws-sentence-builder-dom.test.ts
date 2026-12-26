// @vitest-environment jsdom
import React from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { act, cleanup, fireEvent, render, screen } from "@testing-library/react";
import { SentenceBuilder } from "@/components/workspace/SentenceBuilder";
import { TEMPLATES } from "@/lib/workspace/sentences";
import { polishField, restoreVersion, listVersions } from "@/lib/workspace/field-actions";

vi.mock("@/lib/workspace/field-actions", () => ({ polishField: vi.fn(), listVersions: vi.fn(async () => ({ ok: true, data: [] })), restoreVersion: vi.fn() }));

const h = React.createElement;
const flush = () => act(async () => { for (let i = 0; i < 8; i++) await Promise.resolve(); });
beforeEach(() => { vi.resetAllMocks(); vi.stubGlobal("React", React); });
afterEach(() => { cleanup(); vi.useRealTimers(); vi.unstubAllGlobals(); document.body.innerHTML = ""; });

type Init = { parts: Record<string, string>; sentence: string; mode: "builder" | "freeform"; source: "system" | "member" | "polish" };
const EMPTY: Init = { parts: {}, sentence: "", mode: "builder", source: "member" };
const ok = async (_v?: unknown): Promise<{ ok: boolean; message?: string }> => ({ ok: true });
function mount(key: keyof typeof TEMPLATES, over: Record<string, unknown> = {}, initial: Init = EMPTY) {
  const onSave = vi.fn(ok);
  const props = { template: TEMPLATES[key], initial, freeformLabel: "Your own wording", onSave, ...over };
  const r = render(h(SentenceBuilder, props as never));
  return { onSave, props, rerender: (o: Record<string, unknown> = {}) => r.rerender(h(SentenceBuilder, { ...props, ...o } as never)) };
}
const box = (name: RegExp) => screen.getByRole("textbox", { name }) as HTMLInputElement;
const type = (el: HTMLElement, v: string) => fireEvent.change(el, { target: { value: v } });
const live = () => document.querySelector('[aria-live="polite"]') as HTMLElement;
const sentenceText = () => document.querySelector("[data-sentence]")!.textContent;
const FILLED = { who: "busy teachers", verb: "get", what: "their evenings back", result: "can teach with energy" };

describe("live preview", () => {
  it("shows YOUR SENTENCE in a paper panel with an edge, the composed sentence as it is typed, and the read-aloud cue", () => {
    mount("promise");
    const panel = screen.getByRole("region", { name: "YOUR SENTENCE" });
    expect(panel.className).toMatch(/\bpaper\b/);
    expect(panel.className).toContain("border-[var(--border)]");
    expect(sentenceText()).toContain("[who]");
    type(box(/^I help who/), "busy teachers");
    expect(sentenceText()).toContain("I help busy teachers");
    expect(screen.getByText("Read it out loud. If it does not sound like you, change it.")).toBeTruthy();
  });

  it("announces the sentence after a pause, not on each key", () => {
    vi.useFakeTimers();
    mount("promise");
    const before = live().textContent;
    for (const v of ["b", "bu", "bus", "busy"]) type(box(/^I help who/), v);
    expect(live().textContent).toBe(before);
    act(() => { vi.advanceTimersByTime(900); });
    expect(live().textContent).toContain("I help busy");
    expect(live().getAttribute("aria-live")).toBe("polite");
  });

  it("counts words against the limit and warns in words when over", () => {
    mount("hook");
    expect(screen.getByText(/0 of 15 words/)).toBeTruthy();
    type(box(/^What if/), "one two three four five six seven eight");
    type(box(/^is really/), "nine ten eleven twelve thirteen");
    expect(screen.getByText(/over the limit/).textContent).toMatch(/over the limit/);
    expect(screen.getByText(/of 15 words/).textContent).toMatch(/^\d+ of 15 words/);
  });

  it("uses native selects with labels for the option blanks", () => {
    mount("promise");
    const verb = screen.getByRole("combobox", { name: /see or get/ }) as HTMLSelectElement;
    expect(verb.tagName).toBe("SELECT");
    expect([...verb.options].map((o) => o.value)).toEqual(["", "see", "get"]);
    fireEvent.change(verb, { target: { value: "see" } });
    expect(sentenceText()).toContain("see [what]");
    cleanup();
    mount("bio");
    expect([...(screen.getByRole("combobox", { name: /He, She or They/ }) as HTMLSelectElement).options].map((o) => o.value)).toEqual(["", "He", "She", "They"]);
  });
});

describe("saving", () => {
  it("saves parts and sentence together on blur, with source member after a keystroke", async () => {
    const { onSave } = mount("promise", {}, { ...EMPTY, source: "system" });
    expect(screen.getByText("From OneBigTalk")).toBeTruthy();
    type(box(/^I help who/), "busy teachers");
    expect(screen.getByText("Your edit")).toBeTruthy();
    fireEvent.blur(box(/^I help who/)); await flush();
    expect(onSave).toHaveBeenCalledTimes(1);
    expect(onSave.mock.calls[0][0]).toEqual({ parts: { who: "busy teachers" }, sentence: expect.stringContaining("I help busy teachers"), mode: "builder", source: "member" });
    expect(document.querySelector('[data-save-status="saved"]')).toBeTruthy();
  });

  it("does not save on blur when nothing was typed", async () => {
    const { onSave } = mount("promise");
    fireEvent.blur(box(/^I help who/)); await flush();
    expect(onSave).not.toHaveBeenCalled();
  });

  it("keeps the typed text when a save fails, says so, and a retry saves it", async () => {
    const onSave = vi.fn(ok).mockResolvedValueOnce({ ok: false, message: "Could not save. Check your connection." }).mockResolvedValue({ ok: true });
    mount("promise", { onSave });
    type(box(/^I help who/), "busy teachers");
    fireEvent.blur(box(/^I help who/)); await flush();
    expect(screen.getByRole("alert").textContent).toContain("Could not save");
    expect(box(/^I help who/).value).toBe("busy teachers");
    fireEvent.click(screen.getByRole("button", { name: "Try saving again" })); await flush();
    expect(onSave).toHaveBeenCalledTimes(2);
    expect((onSave.mock.calls[1][0] as { parts: Record<string, string> }).parts.who).toBe("busy teachers");
    expect(screen.queryByRole("alert")).toBeNull();
  });

  it("a thrown save is treated as a failure and keeps the text", async () => {
    mount("promise", { onSave: vi.fn().mockRejectedValue(new Error("net")) });
    type(box(/^I help who/), "busy teachers");
    fireEvent.blur(box(/^I help who/)); await flush();
    expect(screen.getByRole("alert")).toBeTruthy();
    expect(box(/^I help who/).value).toBe("busy teachers");
  });
});

describe("the four rules that protect saved text", () => {
  const SAVED = "I teach people to say less, and mean it, in every room.";
  it("1: a saved sentence with no blanks opens in freeform, unchanged", () => {
    mount("promise", {}, { parts: {}, sentence: SAVED, mode: "builder", source: "member" });
    expect((screen.getByLabelText("Your own wording") as HTMLTextAreaElement).value).toBe(SAVED);
    expect(screen.queryByRole("combobox")).toBeNull();
  });

  it("switching views and leaving makes no save, and clearing all blanks keeps the saved wording", async () => {
    const { onSave } = mount("promise", {}, { parts: {}, sentence: SAVED, mode: "freeform", source: "polish" });
    fireEvent.click(screen.getByRole("button", { name: "Use the blanks" }));
    fireEvent.blur(box(/^I help who/)); await flush();
    expect(onSave).not.toHaveBeenCalled();

    type(box(/^I help who/), "teachers");
    type(box(/^I help who/), "");
    fireEvent.blur(box(/^I help who/)); await flush();
    expect(onSave).toHaveBeenCalledExactlyOnceWith({ parts: {}, sentence: SAVED, mode: "freeform", source: "polish" });
    fireEvent.click(screen.getByRole("button", { name: "Write it my own way" }));
    expect(box(/Your own wording/).value).toBe(SAVED);
  });

  it("keeps free text and the selected view when refreshed with its own builder save", async () => {
    const t = mount("promise", {}, { parts: {}, sentence: SAVED, mode: "freeform", source: "member" });
    fireEvent.click(screen.getByRole("button", { name: "Use the blanks" }));
    type(box(/^I help who/), "teachers");
    fireEvent.blur(box(/^I help who/)); await flush();
    t.rerender({ initial: { ...t.onSave.mock.calls[0][0] as Init, complete: false } });
    expect(box(/^I help who/).value).toBe("teachers");
    fireEvent.click(screen.getByRole("button", { name: "Write it my own way" }));
    expect(box(/Your own wording/).value).toBe(SAVED);
    fireEvent.blur(box(/Your own wording/)); await flush();
    expect(t.onSave).toHaveBeenCalledTimes(1);
  });

  it("opens a previously stored empty template as blanks", () => {
    mount("promise", {}, { parts: {}, sentence: "I help [who] [see or get] [what] so they [result].", mode: "freeform", source: "member" });
    expect(box(/^I help who/).value).toBe("");
  });

  it("2 and 3: freeform starts from the blanks, keeps what is typed there, and is restored after a trip to the blanks", async () => {
    const { onSave } = mount("promise", {}, { parts: FILLED, sentence: "", mode: "builder", source: "member" });
    fireEvent.click(screen.getByRole("button", { name: "Write it my own way" }));
    const free = screen.getByLabelText("Your own wording") as HTMLTextAreaElement;
    expect(free.value).toBe("I help busy teachers get their evenings back so they can teach with energy.");
    type(free, "My own way of saying it, with some extra words.");
    fireEvent.click(screen.getByRole("button", { name: "Use the blanks" }));
    expect(box(/^I help who/).value).toBe("busy teachers");
    fireEvent.click(screen.getByRole("button", { name: "Write it my own way" }));
    expect((screen.getByLabelText("Your own wording") as HTMLTextAreaElement).value).toBe("My own way of saying it, with some extra words.");
    fireEvent.blur(screen.getByLabelText("Your own wording")); await flush();
    // 4: both parts and sentence are saved, whichever mode is showing
    expect(onSave.mock.calls.at(-1)![0]).toEqual({ parts: FILLED, sentence: "My own way of saying it, with some extra words.", mode: "freeform", source: "member" });
  });

  it("3: a copy of the blanks is made again after the blanks change, but typed freeform text is never replaced", () => {
    mount("promise", {}, { parts: { who: "teachers" }, sentence: "", mode: "builder", source: "member" });
    fireEvent.click(screen.getByRole("button", { name: "Write it my own way" }));
    fireEvent.click(screen.getByRole("button", { name: "Use the blanks" }));
    type(box(/^I help who/), "nurses");
    fireEvent.click(screen.getByRole("button", { name: "Write it my own way" }));
    expect((screen.getByLabelText("Your own wording") as HTMLTextAreaElement).value).toContain("nurses");
  });
});

describe("party version", () => {
  it("is freeform only, with no toggle, a hint, and a live seconds estimate from the talk's pace", () => {
    mount("party", { wpm: 120 }, { parts: {}, sentence: "", mode: "builder", source: "member" });
    expect(screen.queryByRole("button", { name: /my own way|blanks/ })).toBeNull();
    expect(screen.getByText(/No jargon/)).toBeTruthy();
    type(screen.getByLabelText("Your own wording"), "one two three four five six seven eight nine ten eleven twelve");
    expect(screen.getByText(/About 6 seconds/)).toBeTruthy();
    expect(screen.getByText(/12 of 35 words/)).toBeTruthy();
  });
});

describe("suggest", () => {
  it("fills only empty blanks and asks before replacing what the member typed", async () => {
    const onSuggest = vi.fn(async () => ({ ok: true, parts: { who: "nurses", verb: "see", what: "the whole patient", result: "heal faster" } }));
    mount("promise", { onSuggest }, { parts: { who: "my own people" }, sentence: "", mode: "builder", source: "member" });
    fireEvent.click(screen.getByRole("button", { name: "Suggest wording" })); await flush();
    expect(box(/^I help who/).value).toBe("my own people");
    expect(box(/what/).value).toBe("the whole patient");
    expect((screen.getByRole("combobox", { name: /see or get/ }) as HTMLSelectElement).value).toBe("see");
    expect(screen.getByText("From OneBigTalk")).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: "Keep my words" }));
    expect(box(/^I help who/).value).toBe("my own people");
  });

  it("replaces typed blanks only after Replace my words", async () => {
    const onSuggest = vi.fn(async () => ({ ok: true, parts: { who: "nurses" } }));
    mount("promise", { onSuggest }, { parts: { who: "my own people" }, sentence: "", mode: "builder", source: "member" });
    fireEvent.click(screen.getByRole("button", { name: "Suggest wording" })); await flush();
    expect(box(/^I help who/).value).toBe("my own people");
    fireEvent.click(screen.getByRole("button", { name: "Replace my words" }));
    expect(box(/^I help who/).value).toBe("nurses");
  });

  it("an answer that arrives after the member typed in an empty blank does not overwrite it", async () => {
    let release!: (v: unknown) => void;
    const onSuggest = vi.fn(() => new Promise((r) => { release = r; }));
    mount("promise", { onSuggest });
    fireEvent.click(screen.getByRole("button", { name: "Suggest wording" }));
    type(box(/what/), "typed while waiting");
    release({ ok: true, parts: { what: "suggested", who: "nurses" } }); await flush();
    expect(box(/what/).value).toBe("typed while waiting");
    expect(box(/^I help who/).value).toBe("nurses");
  });

  it("shows a failed suggestion as an error and changes nothing", async () => {
    mount("promise", { onSuggest: async () => ({ ok: false, message: "Could not suggest just now." }) });
    fireEvent.click(screen.getByRole("button", { name: "Suggest wording" })); await flush();
    expect(screen.getByRole("alert").textContent).toContain("Could not suggest");
  });
});

describe("a parent that re-renders with a new initial", () => {
  const server = (sentence: string, parts: Record<string, string> = {}): Init => ({ parts, sentence, mode: "freeform", source: "member" });
  it("takes the new text after a restore when nothing is unsaved", () => {
    const t = mount("party", {}, server("The first saved version of it."));
    t.rerender({ initial: server("A restored older version of it.") });
    expect((screen.getByLabelText("Your own wording") as HTMLTextAreaElement).value).toBe("A restored older version of it.");
  });

  it("keeps newer typing that is not saved yet", () => {
    const t = mount("party", {}, server("The first saved version of it."));
    type(screen.getByLabelText("Your own wording"), "The first saved version of it, and more I just typed");
    t.rerender({ initial: server("A refreshed copy from the server.") });
    expect((screen.getByLabelText("Your own wording") as HTMLTextAreaElement).value).toBe("The first saved version of it, and more I just typed");
  });

  it("keeps typing made after a save went out, when the refresh of the earlier text arrives", async () => {
    const t = mount("promise", {}, { parts: {}, sentence: "", mode: "builder", source: "member" });
    type(box(/^I help who/), "busy");
    fireEvent.blur(box(/^I help who/)); await flush();
    type(box(/^I help who/), "busy teachers");
    t.rerender({ initial: { parts: { who: "busy" }, sentence: "I help busy [see or get] [what] so they [result].", mode: "builder", source: "member" } });
    expect(box(/^I help who/).value).toBe("busy teachers");
  });
});

describe("layout and the tools slot", () => {
  it("rows wrap, controls are 44px, and nothing has a fixed pixel width", () => {
    const { container } = render(h(SentenceBuilder, { template: TEMPLATES.promise, initial: EMPTY, freeformLabel: "x", onSave: ok, onSuggest: async () => ({ ok: true }) } as never));
    expect(container.querySelector(".flex-wrap")).toBeTruthy();
    for (const el of container.querySelectorAll("input, select")) expect(el.className).toContain("min-h-11");
    for (const b of container.querySelectorAll("button")) expect(b.className).toMatch(/min-h-12/);
    expect(container.innerHTML).not.toMatch(/\sw-\[\d+px\]/);
  });

  it("shows the field tools when asked", () => {
    mount("promise", { tools: { talkId: "t1", fieldKey: "sentence.promise" } });
    expect(screen.getByRole("button", { name: /^Fix grammar/ })).toBeTruthy();
  });
  it("polishes only a sentence with every blank filled", () => {
    const over = { tools: { talkId: "t1", fieldKey: "sentence.promise" } };
    mount("promise", over, { ...EMPTY, parts: { who: "busy teachers in small towns", verb: "get" } });
    const fix = () => screen.getByRole("button", { name: /^Fix grammar/ }) as HTMLButtonElement;
    expect(fix().disabled).toBe(true);
    cleanup();
    mount("promise", over, { ...EMPTY, parts: FILLED });
    expect(fix().disabled).toBe(false);
  });
  it("shows that typed or suggested words are not saved yet, and the browser asks before leaving", async () => {
    mount("promise", { onSuggest: async () => ({ ok: true, parts: { who: "busy teachers" } }) });
    const leaving = () => { const e = new Event("beforeunload", { cancelable: true }); window.dispatchEvent(e); return e.defaultPrevented; };
    expect(screen.queryByText("Not saved yet")).toBeNull();
    expect(leaving()).toBe(false);
    fireEvent.click(screen.getByRole("button", { name: /Suggest wording/ }));
    await flush();
    expect(screen.getByText("Not saved yet")).toBeTruthy();
    expect(leaving()).toBe(true);
  });
});

// The polish buttons sit inside the builder, so pressing one is not "leaving" it and nothing has been saved yet.
describe("a polish or an earlier version over unsaved words", () => {
  const OLD = "The first saved version of it.", MINE = "My own newer words, not saved yet", POLISHED = "My own newer words, polished";
  const area = () => screen.getByLabelText("Your own wording") as HTMLTextAreaElement;
  const start = (over: Record<string, unknown> = {}) => mount("party", { tools: { talkId: "t1", fieldKey: "sentence.party" }, ...over }, { parts: {}, sentence: OLD, mode: "freeform", source: "member" });
  const sent = (f: { mock: { calls: unknown[][] } }) => f.mock.calls.map((c) => { const v = c[0] as Init; return `${v.sentence}|${v.source}`; });
  const press = async (name: RegExp) => { fireEvent.click(screen.getByRole("button", { name })); await flush(); };
  beforeEach(() => {
    vi.mocked(polishField).mockResolvedValue({ ok: true, data: { suggestion: POLISHED, changed: true, notes: [], generation: "g1", notice: null } });
    vi.mocked(listVersions).mockResolvedValue({ ok: true, data: [{ id: "v1", field_key: "sentence.party", value: "An earlier version", source: "system", created_at: "2026-12-01T10:00:00Z" }] });
    vi.mocked(restoreVersion).mockResolvedValue({ ok: true, data: { value: "An earlier version", source: "system" } });
  });

  it("saves the member's words first, then the polish", async () => {
    const t = start();
    type(area(), MINE);
    await press(/^Fix grammar/); await press(/^Use this/);
    expect(sent(t.onSave)).toEqual([`${MINE}|member`, `${POLISHED}|polish`]);
    expect(area().value).toBe(POLISHED);
  });
  it("saves the member's words first, then the version put back", async () => {
    const t = start();
    type(area(), MINE);
    await press(/^Previous versions/); await press(/^Put this back/);
    expect(sent(t.onSave)).toEqual([`${MINE}|member`, "An earlier version|system"]);
    expect(area().value).toBe("An earlier version");
  });
  it("with nothing unsaved there is one save", async () => {
    const t = start();
    await press(/^Fix grammar/); await press(/^Use this/);
    expect(sent(t.onSave)).toEqual([`${POLISHED}|polish`]);
  });
  it("words typed while an earlier save is still running are saved too, before the polish", async () => {
    let release: (v: { ok: boolean }) => void = () => {};
    const onSave = vi.fn(ok).mockImplementationOnce(() => new Promise((r) => { release = r; }));
    start({ onSave });
    type(area(), "First words of my own, long enough"); fireEvent.blur(area()); await flush();
    type(area(), MINE);
    await press(/^Fix grammar/); await press(/^Use this/);
    expect(onSave).toHaveBeenCalledTimes(1);
    expect(area().value).toBe(MINE);
    await act(async () => { release({ ok: true }); }); await flush();
    expect(sent(onSave)).toEqual(["First words of my own, long enough|member", `${MINE}|member`, `${POLISHED}|polish`]);
    expect(area().value).toBe(POLISHED);
  });
  it("replaces nothing when the member's words cannot be saved, and keeps the suggestion to try again", async () => {
    const onSave = vi.fn(ok).mockResolvedValueOnce({ ok: false, message: "Could not save" });
    start({ onSave });
    type(area(), MINE);
    await press(/^Fix grammar/); await press(/^Use this/);
    expect(area().value).toBe(MINE);
    expect(screen.getByRole("alert").textContent).toContain("Could not save");
    await press(/^Use this/);
    expect(area().value).toBe(POLISHED);
    expect(sent(onSave)).toEqual([`${MINE}|member`, `${MINE}|member`, `${POLISHED}|polish`]);
  });
  it("a refresh carrying the member's own words does not undo the polish that follows them", async () => {
    const t = start();
    t.onSave.mockImplementationOnce(async (v) => { t.rerender({ initial: { parts: {}, sentence: (v as Init).sentence, mode: "freeform", source: "member" } }); return { ok: true }; });
    type(area(), MINE);
    await press(/^Fix grammar/); await press(/^Use this/);
    expect(area().value).toBe(POLISHED);
  });
});
