// @vitest-environment jsdom
import React from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { act, cleanup, fireEvent, render, screen } from "@testing-library/react";

const m = vi.hoisted(() => ({
  saveSentence: vi.fn(), suggestSentence: vi.fn(), updateIdeaField: vi.fn(), updatePackField: vi.fn(),
  screen: { access: true, plan: null as unknown, rows: [] as unknown[], error: null as unknown },
}));
vi.mock("next/link", async () => (await import("./helpers/tour-mocks")).createNextLinkMock());
vi.mock("@/app/(app)/find/promise/actions", () => ({ saveSentence: m.saveSentence, suggestSentence: m.suggestSentence }));
vi.mock("@/app/(app)/find/idea-lab/actions", () => ({ updateIdeaField: m.updateIdeaField }));
vi.mock("@/app/(app)/find/pitch/actions", () => ({ updatePackField: m.updatePackField }));
vi.mock("@/lib/workspace/field-actions", () => ({ polishField: vi.fn(), listVersions: vi.fn(async () => ({ ok: true, data: [] })), restoreVersion: vi.fn() }));
vi.mock("@/lib/workspace/access", () => ({
  openWorkspaceScreen: async () => ({
    user: { id: "u1" }, talk: { id: "t1", target_wpm: 150 }, access: m.screen.access, plan: m.screen.plan,
    sb: { from: () => ({ select: () => ({ eq: () => ({ limit: async () => ({ data: m.screen.rows, error: m.screen.error }) }) }) }) },
  }),
}));

import PromisePage from "@/app/(app)/find/promise/page";
import { BioBuilderCard, HookBuilderCard } from "@/components/promise/BuilderCards";

const h = React.createElement;
const flush = () => act(async () => { for (let i = 0; i < 10; i++) await Promise.resolve(); });
beforeEach(() => {
  vi.resetAllMocks(); vi.stubGlobal("React", React);
  m.screen.access = true; m.screen.plan = null; m.screen.rows = []; m.screen.error = null;
  m.saveSentence.mockResolvedValue({ ok: true });
});
afterEach(() => { cleanup(); vi.unstubAllGlobals(); document.body.innerHTML = ""; });

const row = (key: string, sentence: string, over: Record<string, unknown> = {}) => ({ talk_id: "t1", key, parts: {}, sentence, mode: "freeform", source: "member", complete: true, updated_at: "x", ...over });
async function openPage() { render(await PromisePage()); }

describe("Speaker Promise screen", () => {
  it("shows one h1 and the three cards in order with their labels, then where this goes and the footer", async () => {
    await openPage();
    expect(screen.getAllByRole("heading", { level: 1 }).map((x) => x.textContent)).toEqual(["Speaker Promise"]);
    const titles = screen.getAllByRole("heading", { level: 2 }).map((x) => x.textContent);
    expect(titles).toEqual(["Speaker Promise", "Divergent Talk Line", "Say it at a party in 10 seconds", "Where this goes"]);
    expect(screen.getByRole("link", { name: "Pitch Pack drafts" }).getAttribute("href")).toBe("/find/pitch");
    expect(screen.getByRole("link", { name: "Organizer and audience profile" }).getAttribute("href")).toBe("/find/avatar");
    expect(screen.getByRole("link", { name: "Your Readiness Scorecard" }).getAttribute("href")).toBe("/journey/scorecard");
    expect(screen.getByRole("link", { name: "← Back: Idea Lab" }).getAttribute("href")).toBe("/find/idea-lab");
    expect(screen.getByRole("link", { name: "Next: Event Finder" }).getAttribute("href")).toBe("/find/events");
    expect(screen.getAllByRole("button", { name: "Suggest wording" })).toHaveLength(2);   // not on the party card
  });
  it("shows what is saved and says in words how many of the three are finished", async () => {
    m.screen.rows = [row("party", "I help teachers get their evenings back.")];
    await openPage();
    expect((screen.getByRole("textbox", { name: "Your answer, in your own words" }) as HTMLTextAreaElement).value).toBe("I help teachers get their evenings back.");
    expect(screen.getByText("One of the three is finished.")).toBeTruthy();
  });
  it("a failed read of saved sentences is an error, never an empty builder", async () => {
    m.screen.error = { message: "down" };
    await expect(PromisePage()).rejects.toThrow("could not be read");
  });
  it("a free member sees the plans link and no builder, and can read what they saved", async () => {
    m.screen.access = false;
    m.screen.rows = [row("promise", "I help teachers get their evenings back.")];
    await openPage();
    expect(screen.getByRole("link", { name: "See the plans" }).getAttribute("href")).toBe("/pricing");
    expect(screen.getByText("I help teachers get their evenings back.")).toBeTruthy();
    expect(screen.queryByRole("button", { name: "Suggest wording" })).toBeNull();
    expect(screen.queryByRole("textbox")).toBeNull();
  });
});

const SAVED_HOOK = { parts: { assumed: "rest is laziness", claim: "the engine of good work" }, sentence: "What if rest is laziness is really the engine of good work?", mode: "builder" as const, source: "member" as const };
const sixteen = "one two three four five six seven eight nine ten eleven twelve thirteen fourteen fifteen sixteen";

describe("Hook builder card", () => {
  it("Use this sentence is disabled over 15 words and says so", () => {
    render(h(HookBuilderCard, { talkId: "t1", ideaId: "i1", saved: { parts: {}, sentence: sixteen, mode: "freeform", source: "member" }, current: "" }));
    expect((screen.getByRole("button", { name: "Use this sentence" }) as HTMLButtonElement).disabled).toBe(true);
    expect(screen.getByText(/15 words or fewer/)).toBeTruthy();
  });
  it("uses the saved sentence as the idea sentence, marked as the member's own", async () => {
    m.updateIdeaField.mockResolvedValue({ ok: true });
    const onUsed = vi.fn();
    render(h(HookBuilderCard, { talkId: "t1", ideaId: "i1", saved: SAVED_HOOK, current: "", onUsed }));
    fireEvent.click(screen.getByRole("button", { name: "Use this sentence" })); await flush();
    expect(m.updateIdeaField).toHaveBeenCalledWith("i1", "throughline", SAVED_HOOK.sentence, "user");
    expect(onUsed).toHaveBeenCalledWith(SAVED_HOOK.sentence);
    expect(screen.getAllByRole("status").some((s) => /Used/.test(s.textContent ?? ""))).toBe(true);
  });
  it("passes llm when the saved sentence came from our system, and asks before replacing a different one", async () => {
    m.updateIdeaField.mockResolvedValue({ ok: true });
    render(h(HookBuilderCard, { talkId: "t1", ideaId: "i1", saved: { ...SAVED_HOOK, source: "system" }, current: "Rest wins" }));
    fireEvent.click(screen.getByRole("button", { name: "Use this sentence" })); await flush();
    expect(m.updateIdeaField).not.toHaveBeenCalled();
    fireEvent.click(screen.getByRole("button", { name: "Replace it" })); await flush();
    expect(m.updateIdeaField).toHaveBeenCalledWith("i1", "throughline", SAVED_HOOK.sentence, "llm");
  });
  it("is disabled while a change is not saved yet, and a failed save keeps it disabled", async () => {
    m.saveSentence.mockResolvedValue({ ok: false, code: "SAVE_FAILED", message: "Not saved." });
    render(h(HookBuilderCard, { talkId: "t1", ideaId: "i1", saved: SAVED_HOOK, current: "" }));
    fireEvent.change(screen.getByRole("textbox", { name: /^What if the thing everyone assumes/ }), { target: { value: "work is play" } });
    expect((screen.getByRole("button", { name: "Use this sentence" }) as HTMLButtonElement).disabled).toBe(true);
    fireEvent.blur(screen.getByRole("textbox", { name: /^What if the thing everyone assumes/ })); await flush();
    expect((screen.getByRole("button", { name: "Use this sentence" }) as HTMLButtonElement).disabled).toBe(true);
    expect(m.updateIdeaField).not.toHaveBeenCalled();
  });
});

const SAVED_BIO = { parts: {}, sentence: "Maya Cole is a teacher who builds calm classrooms. She won a state award. She lives in Leeds.", mode: "freeform" as const, source: "member" as const };

describe("Bio builder card", () => {
  it("asks before replacing a bio that already has text, then uses the saved one", async () => {
    m.updatePackField.mockResolvedValue({ ok: true });
    render(h(BioBuilderCard, { talkId: "t1", packId: "p1", currentBio: "My old bio", saved: SAVED_BIO }));
    fireEvent.click(screen.getByRole("button", { name: "Use as my 150-word bio" }));
    expect(m.updatePackField).not.toHaveBeenCalled();
    fireEvent.click(screen.getByRole("button", { name: "Keep mine" }));
    expect(m.updatePackField).not.toHaveBeenCalled();
    fireEvent.click(screen.getByRole("button", { name: "Use as my 150-word bio" }));
    fireEvent.click(screen.getByRole("button", { name: "Replace it" })); await flush();
    expect(m.updatePackField).toHaveBeenCalledWith("p1", "bio_150", SAVED_BIO.sentence, "member");
  });
  it("uses an empty bio box without asking", async () => {
    m.updatePackField.mockResolvedValue({ ok: true });
    render(h(BioBuilderCard, { talkId: "t1", packId: "p1", currentBio: "  ", saved: SAVED_BIO }));
    fireEvent.click(screen.getByRole("button", { name: "Use as my 150-word bio" })); await flush();
    expect(m.updatePackField).toHaveBeenCalledTimes(1);
  });
  it("with no Pitch Pack says one is needed first, with a link", () => {
    render(h(BioBuilderCard, { talkId: "t1", packId: null, currentBio: "", saved: SAVED_BIO }));
    expect(screen.queryByRole("button", { name: "Use as my 150-word bio" })).toBeNull();
    expect(screen.getByRole("link", { name: "Make your Pitch Pack" }).getAttribute("href")).toBe("/find/pitch");
  });
});
