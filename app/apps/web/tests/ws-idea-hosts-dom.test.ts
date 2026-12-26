// @vitest-environment jsdom
import React from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { act, cleanup, fireEvent, render, screen, within } from "@testing-library/react";

type Row = Record<string, any>;
const m = vi.hoisted(() => ({
  updateIdeaField: vi.fn(), saveSentence: vi.fn(), refresh: vi.fn(), polishField: vi.fn(),
  tables: {} as Record<string, Row[]>, errors: {} as Record<string, string>, access: true as boolean, accessError: false,
}));
vi.mock("next/link", async () => (await import("./helpers/tour-mocks")).createNextLinkMock());
vi.mock("next/navigation", () => ({
  useRouter: () => ({ refresh: m.refresh, push: vi.fn(), replace: vi.fn() }),
  redirect: (u: string) => { throw new Error(`REDIRECT ${u}`); }, notFound: () => { throw new Error("NOT_FOUND"); },
}));
vi.mock("@/app/(app)/find/idea-lab/actions", () => ({
  updateIdeaField: m.updateIdeaField, expandIdea: vi.fn(), lockIdea: vi.fn(), refineThroughline: vi.fn(), rescoreIdea: vi.fn(), archiveIdea: vi.fn(), unlockIdea: vi.fn(),
}));
vi.mock("@/app/(app)/find/promise/actions", () => ({ saveSentence: m.saveSentence, suggestSentence: vi.fn() }));
vi.mock("@/app/(app)/find/pitch/actions", () => ({ updatePackField: vi.fn() }));
vi.mock("@/app/(app)/write/actions", () => ({ briefCompleteness: vi.fn(), saveBrief: vi.fn(), setStructure: vi.fn(), setTalkLength: vi.fn() }));
vi.mock("@/lib/workspace/field-actions", () => ({ polishField: m.polishField, listVersions: vi.fn(async () => ({ ok: true, data: [] })), restoreVersion: vi.fn() }));
vi.mock("@/lib/talks", () => ({ currentTalk: async () => ({ id: "t1", slot_minutes: 12, target_wpm: 150, measured_wpm: null }) }));
vi.mock("@/lib/supabase/server", () => {
  const from = (name: string) => {
    const filters: ((r: Row) => boolean)[] = []; let one = false; let max = Infinity;
    const q: any = {
      select: () => q, order: () => q,
      eq: (c: string, v: unknown) => { filters.push((r) => r[c] === v); return q; },
      neq: (c: string, v: unknown) => { filters.push((r) => r[c] !== v); return q; },
      in: () => q, limit: (n: number) => { max = n; return q; }, maybeSingle: () => { one = true; return q; },
      then: (a: any, b: any) => Promise.resolve(run()).then(a, b),
    };
    const run = () => {
      if (m.errors[name]) return { data: null, error: { message: m.errors[name] } };
      const rows = (m.tables[name] ?? []).filter((r) => filters.every((f) => f(r))).slice(0, max);
      return { data: one ? rows[0] ?? null : rows, error: null };
    };
    return q;
  };
  return {
    currentUser: async () => ({ id: "u1" }),
    supabaseServer: async () => ({ from, rpc: async () => (m.accessError ? { data: null, error: { message: "x" } } : { data: m.access, error: null }) }),
  };
});

import IdeaCardPage from "@/app/(app)/find/idea-lab/[ideaId]/page";
import BriefPage from "@/app/(app)/write/brief/page";
import { IdeaCardDetail, type IdeaDetail } from "@/components/idea-lab/IdeaCardDetail";

const h = React.createElement;
const flush = () => act(async () => { for (let i = 0; i < 10; i++) await Promise.resolve(); });
const HOOK = "What if rest is really the work?";
const IDEA: IdeaDetail = { id: "i1", talk_id: "t1", status: "candidate", source: "user", title_working: "Rest", throughline: "", belief_challenged: null, antagonist: null, evidence_notes: null, audience_action: null, why_this_speaker: null, talk_type: null, risk_notes: null, score: null };
const saved = (sentence = HOOK, source = "member") => ({ parts: {}, sentence, mode: "freeform" as const, source: source as "member" | "system" });
const detail = (over: Record<string, unknown> = {}, idea: Partial<IdeaDetail> = {}) =>
  render(h(IdeaCardDetail, { idea: { ...IDEA, ...idea }, expansion: null, canLock: true, scorecardsLeft: null, ...over } as never));

beforeEach(() => {
  vi.resetAllMocks(); vi.stubGlobal("React", React);
  vi.stubGlobal("fetch", vi.fn(async () => new Response(JSON.stringify({ founding_seats_remaining: null, paused: false }))));
  m.tables = {
    feature_flags: [{ key: "workspace_v2", enabled: true }],
    ideas: [{ ...IDEA, user_id: "u1" }],
    idea_expansions: [], talk_sentences: [], idea_briefs: [], outlines: [],
  };
  m.errors = {}; m.access = true; m.accessError = false;
  m.updateIdeaField.mockResolvedValue({ ok: true }); m.saveSentence.mockResolvedValue({ ok: true });
});
afterEach(() => { cleanup(); vi.unstubAllGlobals(); document.body.innerHTML = ""; });

describe("Idea Card hook host", () => {
  it("without the prop the card is as it was: no toggle, no tools, the old buttons present", () => {
    detail();
    expect(screen.queryByRole("button", { name: "Build it with blanks" })).toBeNull();
    expect(screen.queryByRole("button", { name: /^Fix grammar/ })).toBeNull();
    expect(screen.queryByRole("button", { name: /^Previous versions/ })).toBeNull();
    for (const name of ["Edit", "Score again", "Lock this idea"]) expect(screen.getAllByRole("button", { name }).length).toBeGreaterThan(0);
    expect(screen.getByText("Your idea in one sentence")).toBeTruthy();
  });

  it("shows the word count and keeps the typed sentence in the edit box after a limit refusal", async () => {
    m.updateIdeaField.mockResolvedValue({ ok: false, code: "TOO_LONG", message: "Shorten your idea sentence and save again." });
    detail();
    fireEvent.click(screen.getAllByRole("button", { name: "Edit" })[0]);
    const box = screen.getByRole("textbox", { name: "Your idea in one sentence" }) as HTMLTextAreaElement;
    const text = "word ".repeat(16).trim();
    fireEvent.change(box, { target: { value: text } });
    expect(screen.getByText("16 of 15 words")).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: "Save as my words" })); await flush();
    expect(screen.getByText("Shorten your idea sentence and save again.")).toBeTruthy();
    expect(box.value).toBe(text);
  });

  it("the toggle opens and closes the builder and says so in aria-expanded and aria-controls", () => {
    detail({ builder: { hook: saved() } });
    const t = screen.getByRole("button", { name: "Build it with blanks" });
    expect(t.getAttribute("aria-expanded")).toBe("false");
    expect(screen.queryByRole("button", { name: "Use this sentence" })).toBeNull();
    fireEvent.click(t);
    expect(t.getAttribute("aria-expanded")).toBe("true");
    const region = document.getElementById(t.getAttribute("aria-controls")!)!;
    expect(within(region).getByRole("button", { name: "Use this sentence" })).toBeTruthy();
    fireEvent.click(t);
    expect(t.getAttribute("aria-expanded")).toBe("false");
    expect(document.getElementById(t.getAttribute("aria-controls")!)).toBeNull();
  });

  it("the toggle is only in the one-sentence block", () => {
    detail({ builder: { hook: null } });
    expect(screen.getAllByRole("button", { name: "Build it with blanks" })).toHaveLength(1);
  });

  it("Use this sentence reaches updateIdeaField as the member's words, then refreshes", async () => {
    detail({ builder: { hook: saved() } });
    fireEvent.click(screen.getByRole("button", { name: "Build it with blanks" }));
    fireEvent.click(screen.getByRole("button", { name: "Use this sentence" })); await flush();
    expect(m.updateIdeaField).toHaveBeenCalledWith("i1", "throughline", HOOK, "user");
    expect(m.refresh).toHaveBeenCalled();
  });

  it("a sentence that came from our system goes in as a draft source", async () => {
    detail({ builder: { hook: saved(HOOK, "system") } });
    fireEvent.click(screen.getByRole("button", { name: "Build it with blanks" }));
    fireEvent.click(screen.getByRole("button", { name: "Use this sentence" })); await flush();
    expect(m.updateIdeaField).toHaveBeenCalledWith("i1", "throughline", HOOK, "llm");
  });

  it("an existing different sentence is not replaced without the second press", async () => {
    detail({ builder: { hook: saved() } }, { throughline: "My current sentence" });
    fireEvent.click(screen.getByRole("button", { name: "Build it with blanks" }));
    fireEvent.click(screen.getByRole("button", { name: "Use this sentence" })); await flush();
    expect(m.updateIdeaField).not.toHaveBeenCalled();
    fireEvent.click(screen.getByRole("button", { name: "Replace it" })); await flush();
    expect(m.updateIdeaField).toHaveBeenCalledTimes(1);
  });

  it("changing a scored sentence keeps the cleared-score notice", async () => {
    const score = { scores: [{ criterion: 1, level: 3, reason: "r" }], gate_passed: true, fixes: [] };
    detail({ builder: { hook: saved() } }, { throughline: "Old sentence", score: score as never });
    fireEvent.click(screen.getByRole("button", { name: "Build it with blanks" }));
    fireEvent.click(screen.getByRole("button", { name: "Use this sentence" })); await flush();
    fireEvent.click(screen.getByRole("button", { name: "Replace it" })); await flush();
    expect(screen.getAllByRole("status").map((x) => x.textContent).join(" ")).toContain("the score was cleared");
  });

  it("the tools show on a candidate and on the locked idea, under that idea's own key, and not when archived or while editing", () => {
    const first = detail({ builder: { hook: null } }, { status: "archived" });
    expect(screen.queryByRole("button", { name: /^Previous versions/ })).toBeNull();
    first.unmount();
    for (const status of ["candidate", "locked"] as const) {
      const one = detail({ builder: { hook: null } }, { status });
      expect(document.querySelector("[data-field-tools]")!.getAttribute("data-field-tools")).toBe("idea.throughline.i1");
      one.unmount();
    }
    detail({ builder: { hook: null } }, { throughline: "A sentence long enough to polish here" });
    expect(screen.getAllByRole("button", { name: /^Previous versions/ })).toHaveLength(1);
    // Past the first Edit button: the one for the sentence.
    fireEvent.click(screen.getAllByRole("button", { name: "Edit" })[0]);
    expect(screen.queryByRole("button", { name: /^Previous versions/ })).toBeNull();
    expect(screen.queryByRole("button", { name: "Build it with blanks" })).toBeNull();
  });
});

describe("G-2 a polish suggestion on the Idea Card", () => {
  const FIRST = "Rest is a part of the work we do.", BETTER = "Rest is the work.";
  const use = () => screen.queryByRole("button", { name: /^Use this, / });
  const suggest = async () => {
    m.polishField.mockResolvedValue({ ok: true, data: { suggestion: BETTER, changed: true, notes: [], notice: null, generation: "g1" } });
    detail({ builder: { hook: null } }, { throughline: FIRST });
    fireEvent.click(screen.getByRole("button", { name: /^Make it stronger/ })); await flush();
  };
  it.each([
    ["is refused", () => m.updateIdeaField.mockResolvedValueOnce({ ok: false, code: "CONFLICT", message: "Another tab just updated this. Please try saving again." }), /Another tab just updated this/],
    ["never gets an answer", () => m.updateIdeaField.mockRejectedValueOnce(new Error("network")), /./],
  ])("stays on screen when its save %s, and can be used again", async (_name, failSave, message) => {
    await suggest(); failSave();
    fireEvent.click(use()!); await flush();
    expect(screen.getByRole("alert").textContent).toMatch(message);
    expect(screen.getByText(BETTER)).toBeTruthy();
    expect(m.refresh).not.toHaveBeenCalled();
    // A new request still names the suggestion on screen, so it replaces it.
    fireEvent.click(screen.getByRole("button", { name: /^Make it stronger/ })); await flush();
    expect(m.polishField.mock.calls.at(-1)![0]).toMatchObject({ replaces: "g1" });
    fireEvent.click(use()!); await flush();
    expect(m.updateIdeaField).toHaveBeenLastCalledWith("i1", "throughline", BETTER, "llm");
    expect(use()).toBeNull(); expect(screen.queryByRole("alert")).toBeNull();
    expect(m.refresh).toHaveBeenCalledTimes(1);
  });
});

describe("Idea page", () => {
  const open = async () => { render(await IdeaCardPage({ params: Promise.resolve({ ideaId: "i1" }) })); };
  const toggle = () => screen.queryByRole("button", { name: "Build it with blanks" });

  it("a paying member with the switch on gets the builder with the saved sentence", async () => {
    m.tables.talk_sentences = [{ talk_id: "t1", key: "hook", ...saved() }];
    await open();
    fireEvent.click(toggle()!);
    expect((screen.getByLabelText("Your idea in one sentence, in your own words") as HTMLTextAreaElement).value).toBe(HOOK);
  });
  it("a free member gets no builder", async () => { m.access = false; await open(); expect(toggle()).toBeNull(); expect(screen.getByRole("heading", { level: 1 }).textContent).toBe("Rest"); });
  it("the switch off gives no builder", async () => { m.tables.feature_flags = []; await open(); expect(toggle()).toBeNull(); });
  it("a failed membership check gives no builder and does not break the page", async () => { m.accessError = true; await open(); expect(toggle()).toBeNull(); });
  it("a failed read of the sentences gives no builder, never an empty one", async () => { m.errors.talk_sentences = "down"; await open(); expect(toggle()).toBeNull(); expect(screen.getAllByRole("button", { name: "Edit" }).length).toBeGreaterThan(0); });
  it("a missing table behaves the same", async () => { m.errors.feature_flags = "relation does not exist"; await open(); expect(toggle()).toBeNull(); });
  it("a candidate has its version tools while another idea is locked", async () => {
    m.tables.ideas = [{ ...m.tables.ideas[0], status: "candidate" }, { id: "i2", talk_id: "t1", user_id: "u1", status: "locked" }];
    await open();
    expect(toggle()).toBeTruthy();
    expect(screen.getAllByRole("button", { name: /^Previous versions/ })).toHaveLength(1);
  });
});

describe("Brief page", () => {
  const open = async () => { render(await BriefPage()); };
  const summary = () => screen.queryByText("Start from one sentence: your thesis");
  const thesisBox = () => screen.getByLabelText("Your thesis, in your own words") as HTMLTextAreaElement;

  it("a paying member sees the thesis card in a folded section above the form, and the form keeps the only h1", async () => {
    await open();
    const s = summary()!;
    expect(s.closest("details")).toBeTruthy();
    expect(s.closest("details")!.hasAttribute("open")).toBe(false);
    expect(screen.getAllByRole("heading", { level: 1 }).map((x) => x.textContent)).toEqual(["Idea Brief"]);
    expect(screen.getByText("Your thesis", { selector: "h3" })).toBeTruthy();
    expect(s.compareDocumentPosition(screen.getByRole("heading", { level: 1, hidden: true }))).toBe(Node.DOCUMENT_POSITION_FOLLOWING);
  });
  it("shows the idea expansion's thesis as text to edit and saves nothing by itself", async () => {
    m.tables.ideas = [{ id: "i1", talk_id: "t1", user_id: "u1", status: "locked" }];
    m.tables.idea_expansions = [{ idea_id: "i1", thesis: "Rest is the work of a good talk.", created_at: "2026-12-01" }];
    await open(); await flush();
    expect(thesisBox().value).toBe("Rest is the work of a good talk.");
    expect(m.saveSentence).not.toHaveBeenCalled();
  });
  it("a saved thesis wins over the prefill", async () => {
    m.tables.ideas = [{ id: "i1", talk_id: "t1", user_id: "u1", status: "locked" }];
    m.tables.idea_expansions = [{ idea_id: "i1", thesis: "Prefill text", created_at: "2026-12-01" }];
    m.tables.talk_sentences = [{ talk_id: "t1", key: "thesis", parts: {}, sentence: "My saved thesis sentence here.", mode: "freeform", source: "member" }];
    await open();
    expect(thesisBox().value).toBe("My saved thesis sentence here.");
  });
  it("a free member and the switch off get the form exactly as before", async () => {
    m.access = false; await open();
    expect(summary()).toBeNull(); expect(screen.getAllByRole("heading", { level: 1 })).toHaveLength(1);
    cleanup(); m.access = true; m.tables.feature_flags = []; await open();
    expect(summary()).toBeNull(); expect(screen.getAllByRole("heading", { level: 1 })).toHaveLength(1);
  });
  it("a failed read of the sentences gives no builder", async () => { m.errors.talk_sentences = "down"; await open(); expect(summary()).toBeNull(); expect(screen.getAllByRole("heading", { level: 1 }).length).toBe(1); });
  it("a failed read of the expansion still gives the builder, with no prefill", async () => {
    m.tables.ideas = [{ id: "i1", talk_id: "t1", user_id: "u1", status: "locked" }];
    m.errors.idea_expansions = "down";
    await open();
    expect(summary()).toBeTruthy(); expect(screen.queryByLabelText("Your thesis, in your own words")).toBeNull(); expect(screen.getByLabelText(/Most people believe common belief/)).toBeTruthy();
  });
});
