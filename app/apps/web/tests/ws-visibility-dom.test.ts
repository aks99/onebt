// @vitest-environment jsdom
import React from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { act, cleanup, fireEvent, render, screen, within } from "@testing-library/react";
import { VisibilityView } from "@/components/visibility/VisibilityView";
import { PILLAR_KEYS, SELF_AUDIT, evaluatePages, scoreVisibility, toSnapshot, type Snapshot } from "@/lib/workspace/visibility";

const mocks = vi.hoisted(() => ({ saveVisibilityLinks: vi.fn(), saveSelfAudit: vi.fn(), runVisibilityChecks: vi.fn(), reviewVisibility: vi.fn() }));
vi.mock("@/app/(app)/journey/visibility/actions", () => mocks);

const page = vi.hoisted(() => ({
  access: true, row: null as any, readOk: true, ctx: { ok: true, ctx: { name: "Amara Okafor", ideaSentence: "Teams that rest deliver better work" } } as any,
}));
vi.mock("@/lib/workspace/access", () => ({
  openWorkspaceScreen: async () => ({ user: { id: "u1" }, talk: { id: "t1" }, sb: {}, access: page.access, plan: page.access ? null : { paused: false, pausedUntil: null } }),
}));
vi.mock("@/lib/workspace/visibilityCheck", () => ({
  readVisibilityRow: async () => (page.readOk ? { ok: true, row: page.row } : { ok: false }),
  readSuggestions: async () => ({ contactWebsite: "amara.example", packLinks: "https://youtu.be/abc" }),
  readContext: async () => page.ctx,
}));

const h = React.createElement;
const flush = () => act(async () => { for (let i = 0; i < 8; i++) await Promise.resolve(); });
beforeEach(() => {
  vi.resetAllMocks(); vi.stubGlobal("React", React);
  vi.stubGlobal("fetch", vi.fn(async () => new Response(JSON.stringify({ founding_seats_remaining: null, paused: false }))));
  page.access = true; page.row = null; page.readOk = true;
});
afterEach(() => { cleanup(); vi.unstubAllGlobals(); document.body.innerHTML = ""; });

const empty = (): Snapshot => toSnapshot(null);
const LINKS = { website: "https://amara.example/", pages: [], talk: "https://youtu.be/abc" };
function checked(): Snapshot {
  const automated = evaluatePages({
    name: "Amara Okafor", ideaSentence: "Teams that rest deliver better work",
    pages: [{ ok: true, finalUrl: "https://amara.example/", title: "Amara Okafor | Rest for teams", description: "Teams deliver better work", ogTitle: "", ogDescription: "", h1: "", linkTexts: ["Speaking", "Contact"] }],
    talk: { ok: true, host: "youtu.be", title: "Rest", author: "Amara Okafor" }, workspace: { priorStage: true, bioSaved: false },
  });
  const s = scoreVisibility(automated, {});
  return { ...empty(), links: LINKS, automated, pillars: s.pillars, score: s.score, checkedAt: "2026-12-25T10:30:00Z", history: [{ at: "2026-12-24T09:00:00Z", score: 30 }, { at: "2026-12-25T10:30:00Z", score: s.score }], updatedAt: "v1" };
}
const view = (over: Partial<{ snapshot: Snapshot; suggestions: any; hasName: boolean; hasIdea: boolean }> = {}) =>
  render(h(VisibilityView, { talkId: "t1", snapshot: empty(), suggestions: null, hasName: true, hasIdea: true, ...over } as never));
const press = (name: string | RegExp) => fireEvent.click(screen.getByRole("button", { name }));
const group = (q: string) => screen.getByRole("group", { name: q });

describe("the screen", () => {
  it("has one h1, the framing line and the three labelled link boxes", () => {
    view();
    expect(screen.getAllByRole("heading", { level: 1 }).map((x) => x.textContent)).toEqual(["Visibility Score"]);
    expect(screen.getByText("Curators are looking you up before they invite you. What do they find?")).toBeTruthy();
    for (const l of ["Your website", "More pages on your website", "A talk or speaking clip"]) expect(screen.getByLabelText(l)).toBeTruthy();
    expect(screen.getByRole("button", { name: "Save links" })).toBeTruthy();
    expect(screen.getByRole("button", { name: "Check my pages" })).toBeTruthy();
    expect(screen.getByRole("button", { name: "Tell me what a curator would see" })).toBeTruthy();
    expect(document.querySelector("[data-ai-note]")).toBeTruthy();
  });
  it("says what it reads, that LinkedIn is never opened, and to search in a private window", () => {
    view();
    expect(screen.getByText(/reads only the links you save here/)).toBeTruthy();
    expect(screen.getByText(/never opens LinkedIn/)).toBeTruthy();
    expect(screen.getByText(/private window/)).toBeTruthy();
    expect(document.body.textContent).not.toMatch(/\bAI\b/);
  });
  it("shows no score before there is one, and the four pillars with both groups", () => {
    view();
    expect(screen.getByText(/No score yet/)).toBeTruthy();
    expect(screen.getAllByRole("heading", { level: 3, name: "Checked by our system" })).toHaveLength(4);
    expect(screen.getAllByRole("heading", { level: 3, name: "Your own check" })).toHaveLength(4);
    expect(screen.getAllByText("Not answered")).toHaveLength(SELF_AUDIT.length);
    expect(screen.getAllByText("Add a link to check this").length).toBeGreaterThan(0);
  });
  it("shows the score as 'N out of 100', each pillar out of 25, and the last check time", () => {
    const snap = checked();
    view({ snapshot: snap });
    expect(screen.getByText(`${snap.score} out of 100`, { selector: "[data-score]" })).toBeTruthy();
    expect(screen.getAllByText(/out of 25$/)).toHaveLength(PILLAR_KEYS.length);
    expect(screen.getByRole("button", { name: "Check again" })).toBeTruthy();
    expect(screen.getByText(/Last checked Dec 25, 2026, 10:30 UTC/)).toBeTruthy();
    expect(screen.getByText(/Found a link called "Speaking"/)).toBeTruthy();
    expect(document.querySelectorAll("[data-check]")).toHaveLength(10);
  });
  it("has a Yes, Partly and No radio of its own in every question group", () => {
    view();
    for (const q of SELF_AUDIT) {
      const g = within(group(q.question));
      expect(g.getAllByRole("radio").map((r) => (r as HTMLInputElement).parentElement!.textContent)).toEqual(["Yes", "Partly", "No"]);
    }
    expect(document.querySelector("fieldset legend")).toBeTruthy();
  });
  it("ends with the way back and the next step", () => {
    view();
    const nav = screen.getByRole("navigation", { name: "Next step" });
    expect(within(nav).getByRole("link", { name: /Your journey/ }).getAttribute("href")).toBe("/journey");
    expect(within(nav).getByRole("link", { name: /30-Day Stage Plan/ }).getAttribute("href")).toBe("/journey/plan");
  });
});

describe("links", () => {
  it("prefills from suggestions and saves nothing until Save links is pressed", () => {
    view({ suggestions: LINKS });
    expect((screen.getByLabelText("Your website") as HTMLInputElement).value).toBe("https://amara.example/");
    expect((screen.getByLabelText("A talk or speaking clip") as HTMLInputElement).value).toBe("https://youtu.be/abc");
    expect(screen.getByText(/Nothing is saved until you press Save links/)).toBeTruthy();
    expect(mocks.saveVisibilityLinks).not.toHaveBeenCalled();
  });
  it("sends the typed links, one page per line, and shows the saved links", async () => {
    mocks.saveVisibilityLinks.mockResolvedValue({ ok: true, data: { snapshot: { ...empty(), links: { website: "https://amara.example/", pages: ["https://amara.example/about"], talk: "" }, updatedAt: "v1" } } });
    view();
    fireEvent.change(screen.getByLabelText("Your website"), { target: { value: "amara.example" } });
    fireEvent.change(screen.getByLabelText("More pages on your website"), { target: { value: "https://amara.example/about\n\n" } });
    press("Save links"); await flush();
    expect(mocks.saveVisibilityLinks).toHaveBeenCalledWith("t1", { website: "amara.example", pages: ["https://amara.example/about"], talk: "" });
    expect(screen.getByText("✓ Links saved")).toBeTruthy();
    expect((screen.getByLabelText("Your website") as HTMLInputElement).value).toBe("https://amara.example/");
  });
  it("shows the server's message for a refused link and keeps what was typed", async () => {
    mocks.saveVisibilityLinks.mockResolvedValue({ ok: false, code: "BAD_LINKS", message: "Your website: use the https address. Change http:// to https:// and try again." });
    view();
    fireEvent.change(screen.getByLabelText("Your website"), { target: { value: "http://amara.example" } });
    press("Save links"); await flush();
    expect(screen.getByRole("alert").textContent).toContain("use the https address");
    expect((screen.getByLabelText("Your website") as HTMLInputElement).value).toBe("http://amara.example");
  });
  it("does not allow a check until the links are saved", () => {
    view();
    expect((screen.getByRole("button", { name: "Check my pages" }) as HTMLButtonElement).disabled).toBe(true);
    expect(screen.getByText("Save a link first.")).toBeTruthy();
    cleanup();
    view({ snapshot: { ...empty(), links: LINKS } });
    expect((screen.getByRole("button", { name: "Check my pages" }) as HTMLButtonElement).disabled).toBe(false);
    fireEvent.change(screen.getByLabelText("Your website"), { target: { value: "other.example" } });
    expect((screen.getByRole("button", { name: "Check my pages" }) as HTMLButtonElement).disabled).toBe(true);
    expect(screen.getByText(/Save your links first/)).toBeTruthy();
  });
});

describe("checking", () => {
  it("runs one check on a double press and shows the result", async () => {
    let done!: (v: unknown) => void;
    mocks.runVisibilityChecks.mockReturnValue(new Promise((r) => { done = r; }));
    view({ snapshot: { ...empty(), links: LINKS } });
    const b = screen.getByRole("button", { name: "Check my pages" });
    fireEvent.click(b); fireEvent.click(b);
    expect(mocks.runVisibilityChecks).toHaveBeenCalledTimes(1);
    await act(async () => { done({ ok: true, data: { snapshot: checked() } }); });
    await flush();
    expect(screen.getByRole("button", { name: "Check again" })).toBeTruthy();
    expect(document.querySelector("[data-score]")!.textContent).toMatch(/out of 100$/);
  });
  it("shows the refusal as it is", async () => {
    mocks.runVisibilityChecks.mockResolvedValue({ ok: false, code: "PREVIEW_READ_ONLY", message: "This is a preview with sample data, so nothing is generated here. Log in to use this." });
    view({ snapshot: { ...empty(), links: LINKS } });
    press("Check my pages"); await flush();
    expect(screen.getByRole("alert").textContent).toContain("This is a preview with sample data");
    mocks.runVisibilityChecks.mockResolvedValue({ ok: false, code: "RATE_LIMITED", message: "You have used this a lot today. It opens again tomorrow." });
    press("Check my pages"); await flush();
    expect(screen.getByRole("alert").textContent).toContain("It opens again tomorrow.");
  });
});

describe("the self-audit", () => {
  const Q = SELF_AUDIT[0];
  it("saves an answer as it is made and moves the score", async () => {
    mocks.saveSelfAudit.mockResolvedValue({ ok: true, data: { snapshot: { ...empty(), selfAudit: { [Q.id]: "yes" }, score: 5, pillars: scoreVisibility({}, { [Q.id]: "yes" }).pillars } } });
    view();
    fireEvent.click(within(group(Q.question)).getByLabelText("Yes")); await flush();
    expect(mocks.saveSelfAudit).toHaveBeenCalledWith("t1", { [Q.id]: "yes" });
    expect((within(group(Q.question)).getByLabelText("Yes") as HTMLInputElement).checked).toBe(true);
    expect(screen.getByText("5 out of 100", { selector: "[data-score]" })).toBeTruthy();
    expect(within(group(Q.question)).getByText("✓ Saved")).toBeTruthy();
  });
  it("keeps the choice on screen as not saved when the save fails, and can try again", async () => {
    mocks.saveSelfAudit.mockResolvedValueOnce({ ok: false, code: "TRY_AGAIN", message: "x" });
    view();
    fireEvent.click(within(group(Q.question)).getByLabelText("Partly")); await flush();
    const g = within(group(Q.question));
    expect((g.getByLabelText("Partly") as HTMLInputElement).checked).toBe(true);
    expect(g.getByText(/Not saved\. Your answer is kept here/)).toBeTruthy();
    mocks.saveSelfAudit.mockResolvedValueOnce({ ok: true, data: { snapshot: { ...empty(), selfAudit: { [Q.id]: "partly" }, score: 2, pillars: scoreVisibility({}, { [Q.id]: "partly" }).pillars } } });
    fireEvent.click(g.getByRole("button", { name: "Try saving again" })); await flush();
    expect(mocks.saveSelfAudit).toHaveBeenLastCalledWith("t1", { [Q.id]: "partly" });
    expect(within(group(Q.question)).getByText("✓ Saved")).toBeTruthy();
  });
  it("has 44px targets on the radio labels", () => {
    view();
    for (const r of within(group(Q.question)).getAllByRole("radio")) expect(r.parentElement!.className).toContain("min-h-11");
  });
});

describe("what a curator would see", () => {
  const review = { headline: "A curator finds a clear site.", pillars: [{ key: "search", finding: "Your name is in the title." }], fixes: [{ pillar: "proof", text: "Add a press page." }, { pillar: "search", text: "Add a description." }, { pillar: "footprint", text: "Link your talk." }], at: "2026-12-25T11:00:00Z", basedOn: { mark: "m", checkedAt: null, answered: 0 } };
  it("cannot be asked for before a check or 6 answers", () => {
    view();
    expect((screen.getByRole("button", { name: "Tell me what a curator would see" }) as HTMLButtonElement).disabled).toBe(true);
  });
  it("shows the review in a disclosure as plain text, three fixes, and leaves the score alone", async () => {
    const snap = checked();
    mocks.reviewVisibility.mockResolvedValue({ ok: true, data: { snapshot: { ...snap, score: 99, review }, notice: null } });
    view({ snapshot: snap });
    press("Tell me what a curator would see"); await flush();
    expect(screen.getByText("From OneBigTalk: What a curator would see")).toBeTruthy();
    expect(screen.getByText("A curator finds a clear site.")).toBeTruthy();
    expect(screen.getAllByRole("listitem").filter((li) => /Add a press page|Add a description|Link your talk/.test(li.textContent ?? ""))).toHaveLength(3);
    expect(document.querySelector("[data-score]")!.textContent).toBe(`${snap.score} out of 100`);
  });
  it("shows page text from a review as text, never as markup", async () => {
    const snap = checked();
    mocks.reviewVisibility.mockResolvedValue({ ok: true, data: { snapshot: { ...snap, review: { ...review, headline: "<img src=x onerror=alert(1)>" } }, notice: null } });
    view({ snapshot: snap });
    press("Tell me what a curator would see"); await flush();
    expect(document.querySelector("img")).toBeNull();
    expect(screen.getByText("<img src=x onerror=alert(1)>")).toBeTruthy();
  });
  it("shows a refusal from the review", async () => {
    mocks.reviewVisibility.mockResolvedValue({ ok: false, code: "RATE_LIMITED", message: "You have used this a lot today. It opens again tomorrow." });
    view({ snapshot: checked() });
    press("Tell me what a curator would see"); await flush();
    expect(screen.getByRole("alert").textContent).toContain("opens again tomorrow");
  });
});

describe("history", () => {
  it("lists earlier checks newest first", () => {
    view({ snapshot: checked() });
    const list = screen.getByRole("heading", { name: "Earlier checks" }).parentElement!.querySelectorAll("li");
    expect(list[0].textContent).toContain("Dec 25, 2026");
    expect(list[1].textContent).toContain("Dec 24, 2026, 09:00 UTC: 30 out of 100");
  });
});

describe("the page", () => {
  async function open() {
    const { default: Page } = await import("@/app/(app)/journey/visibility/page");
    render(await Page());
  }
  it("declares the node runtime, 60 seconds and a dynamic page", async () => {
    const mod = await import("@/app/(app)/journey/visibility/page");
    expect([mod.runtime, mod.maxDuration, mod.dynamic]).toEqual(["nodejs", 60, "force-dynamic"]);
  });
  it("shows a free member the way to the plans and no form", async () => {
    page.access = false;
    await open();
    expect(screen.getByRole("link", { name: "See the plans" }).getAttribute("href")).toBe("/pricing");
    expect(screen.queryByRole("button", { name: "Save links" })).toBeNull();
    expect(screen.queryByRole("button", { name: "Check my pages" })).toBeNull();
  });
  it("shows a free member's earlier score read only", async () => {
    page.access = false; page.row = { ...checked(), self_audit: {}, automated: checked().automated, links: LINKS, checked_at: "2026-12-25T10:30:00Z", score: 40, history: [] };
    await open();
    expect(document.querySelector("[data-visibility-readonly]")!.textContent).toMatch(/\d+ out of 100/);
    expect(screen.queryByRole("radio")).toBeNull();
  });
  it("shows a failed read as an error, never as an empty form", async () => {
    page.readOk = false;
    await open();
    expect(screen.getByRole("alert").textContent).toContain("could not load your Visibility Score");
    expect(screen.queryByLabelText("Your website")).toBeNull();
    expect(screen.queryByRole("button", { name: "Save links" })).toBeNull();
  });
  it("prefills the form from the one-sheet and the Pitch Pack for a member with nothing saved", async () => {
    await open();
    expect((screen.getByLabelText("Your website") as HTMLInputElement).value).toBe("https://amara.example/");
    expect((screen.getByLabelText("A talk or speaking clip") as HTMLInputElement).value).toBe("https://youtu.be/abc");
  });
});
