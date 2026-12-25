// @vitest-environment jsdom
import React from "react";
import { execFileSync } from "node:child_process";
import { existsSync, readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { act, cleanup, fireEvent, render, screen } from "@testing-library/react";

// Owner decision, December 2026: the product never calls itself AI to anyone who uses it. It says "our system".

const mocks = vi.hoisted(() => ({ resetPackField: vi.fn() }));
vi.mock("next/link", async () => (await import("./helpers/tour-mocks")).createNextLinkMock());
vi.mock("next/navigation", () => ({ useRouter: () => ({ refresh: vi.fn(), push: vi.fn(), replace: vi.fn() }) }));
vi.mock("@/app/(app)/find/pitch/actions", () => ({ resetPackField: mocks.resetPackField }));

import { AIDraftBlock } from "@onebigtalk/ui";
import { PitchStudio, type PackRow } from "@/components/pipeline/PitchStudio";
import { LEGAL_DOCS, LEGAL_LINKS } from "@/lib/legal/content";
import { authorship, authorshipNote } from "@/lib/pipeline/rules";
import nextConfig from "@/next.config";

const h = React.createElement;
const root = join(dirname(fileURLToPath(import.meta.url)), "..");
const lint = join(root, "../../tools/copy-lint");
interface Rule { aiProblem(code: string): string | null; visibleCode(line: string, state?: { inBlock: boolean }): string }
const { aiProblem, visibleCode } = (await import(/* @vite-ignore */ pathToFileURL(join(lint, "ai-rule.mjs")).href)) as Rule;

beforeEach(() => { vi.stubGlobal("React", React); mocks.resetPackField.mockReset().mockResolvedValue({ ok: true }); });
afterEach(() => { cleanup(); vi.unstubAllGlobals(); });

describe("the copy lint rule", () => {
  it.each(["Draft my outline with AI", "A.I. tools", "artificial intelligence", "Artificial Intelligence", "an AI-written draft", "our LLM", "a chatbot",
    "ChatGPT", "GPT", "Claude", "OpenAI", "AIs", "machine-written", "machine written", "ai-powered", "ai-written", "ai-generated", "ai-assisted", "ai-draft", "ai generated"])("flags %s", (s) => { expect(aiProblem(s)).toBeTruthy(); });
  it.each(["AI_PROHIBITED_BY_ORGANIZER", "ai_originals", "aiNote()", "<AIDraftBlock>", "AiActionNote", "AIDraft", "said", "maintain", "available", "ai_draft", "ai_assisted", "Thai-written"])("does not flag %s", (s) => { expect(aiProblem(s)).toBeNull(); });
  it("looks past comments, on one line or several, but not past an address", () => {
    expect(visibleCode("// The AI drafts; the speaker owns.")).toBe("");
    expect(visibleCode("{/* AI */}")).toBe("");
    expect(visibleCode('"see https://example.org"')).toBe('"see https://example.org"');
    const state = { inBlock: false };
    expect(["a /* AI", "AI", "AI */ b"].map((l) => visibleCode(l, state))).toEqual(["a ", "", " b"]);
  });
  it("a /* inside a string does not open a comment and silence the lines after it", () => {
    for (const line of ['"/find/idea-lab/*": { screen: "Your idea" },', "'/find/idea-lab/*': { screen: 'Your idea' },", "const p = `/${a}/*`;"]) {
      const state = { inBlock: false };
      expect(visibleCode(line, state)).toBe(line);
      expect(state.inBlock).toBe(false);
      expect(aiProblem(visibleCode('"Draft with AI"', state))).toBe("AI");
    }
    expect(visibleCode('"/a/*": "Draft with AI", "/b*/": 1')).toContain("Draft with AI");
  });
  it("nor does one inside a line comment, while a real comment with a quote or an apostrophe in it still opens", () => {
    const state = { inBlock: false };
    expect(visibleCode("go(); // matches /find/* routes", state)).toBe("go(); ");
    expect(state.inBlock).toBe(false);
    for (const line of ['a /* the "first', "a /* don't", "a /*/"]) {
      const open = { inBlock: false };
      expect(visibleCode(line, open)).toBe("a ");
      expect(open.inBlock).toBe(true);
    }
  });
  it("finds nothing in the whole tree", () => {
    expect(execFileSync("node", [join(lint, "check.mjs")], { encoding: "utf8" })).toContain("copy lint: clean");
  });
});

describe("what people see", () => {
  it("a draft is labelled as our system's", () => {
    render(h(AIDraftBlock, { label: "ai_draft", title: "Bio", children: "text" }));
    expect(screen.getByRole("region", { name: "Bio, Our system's draft" })).toBeTruthy();
    cleanup();
    render(h(AIDraftBlock, { label: "ai_assisted", children: "text" }));
    expect(screen.getByText("Our system's draft, edited")).toBeTruthy();
  });
  it("the Pitch Pack control reads From OneBigTalk and puts the stored draft back", async () => {
    const pack: PackRow = { id: "p1", version: 1, stale: false, created_at: "2026-11-01T12:00:00Z", pitch_kit: null, field_sources: { one_sentence: "user" }, ai_fields: { one_sentence: "First draft" } as any, fields: { one_sentence: "My own words" } };
    render(h(PitchStudio, { pack, hasLockedIdea: true, hasSample: true, packsLeft: null }));
    const button = screen.getByRole("button", { name: /^From OneBigTalk/ });
    expect(button.firstChild!.textContent).toBe("From OneBigTalk");
    expect(screen.queryByText(/Reset to/)).toBeNull();
    await act(async () => { fireEvent.click(button); });
    expect(mocks.resetPackField).toHaveBeenCalledExactlyOnceWith("p1", "one_sentence");
  });
  it("the disclosure page moved and its old address forwards", async () => {
    expect(await nextConfig.redirects!()).toContainEqual({ source: "/ai-disclosure", destination: "/how-our-system-works", permanent: true });
    expect(existsSync(join(root, "app/how-our-system-works/page.tsx"))).toBe(true);
    expect(existsSync(join(root, "app/ai-disclosure/page.tsx"))).toBe(false);
    expect(readFileSync(join(root, "app/how-our-system-works/page.tsx"), "utf8")).toContain("How our system works |");
    expect(LEGAL_LINKS.at(-1)).toEqual({ href: "/how-our-system-works", label: "How our system works" });
  });
  it("no legal page or link says AI", () => {
    const all = [...LEGAL_LINKS.map((l) => l.label), ...LEGAL_DOCS.flatMap((d) => [d.title, d.summary, ...d.sections.flatMap((s) => [s.heading, ...s.paragraphs])])];
    for (const s of all) expect(s).not.toMatch(/\bAI\b/);
  });
  it("the authorship note handed to organizers follows the same wording", () => {
    expect(authorshipNote(authorship({ bio: "x" }, { bio: "user" }, {}), "One Big Talk")).not.toMatch(/\bAI\b/);
  });
});
