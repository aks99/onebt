// @vitest-environment jsdom
import React from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { act, cleanup, fireEvent, render, screen, within } from "@testing-library/react";
import { WhatsNewInbox } from "@/components/whats-new/WhatsNewInbox";
import { StoryBank } from "@/components/write/StoryBank";
import type { StoryCard } from "@/lib/phase2b-client";

const mocks = vi.hoisted(() => ({
  addUpdate: vi.fn(), editUpdate: vi.fn(), archiveUpdate: vi.fn(), turnIntoStory: vi.fn(), saveDraftToBank: vi.fn(),
  saveCoreStory: vi.fn(), draftStoryFromNotes: vi.fn(), post: vi.fn(),
}));
vi.mock("next/link", async () => (await import("./helpers/tour-mocks")).createNextLinkMock());
vi.mock("@/app/(app)/journey/whats-new/actions", () => ({ addUpdate: mocks.addUpdate, editUpdate: mocks.editUpdate, archiveUpdate: mocks.archiveUpdate, turnIntoStory: mocks.turnIntoStory, saveDraftToBank: mocks.saveDraftToBank }));
vi.mock("@/app/(app)/write/stories/actions", () => ({ saveCoreStory: mocks.saveCoreStory, draftStoryFromNotes: mocks.draftStoryFromNotes }));
vi.mock("@/lib/phase2b-client", async (load) => ({ ...await load<typeof import("@/lib/phase2b-client")>(), postPhase2b: mocks.post }));

const h = React.createElement;
const flush = () => act(async () => { for (let i = 0; i < 8; i++) await Promise.resolve(); });
const fetchSpy = vi.fn();
beforeEach(() => { vi.resetAllMocks(); fetchSpy.mockReset(); vi.stubGlobal("React", React); vi.stubGlobal("fetch", fetchSpy); });
afterEach(() => { cleanup(); vi.unstubAllGlobals(); document.body.innerHTML = ""; });
const press = (name: string | RegExp) => fireEvent.click(screen.getByRole("button", { name }));
const type = (label: string | RegExp, value: string) => fireEvent.change(screen.getByLabelText(label), { target: { value } });

const item = (o: Record<string, unknown> = {}) => ({ id: "w1", talk_id: "t1", kind: "win", body: "Won a regional award.", link: null, happened_on: null, status: "new", draft: null, story_id: null, created_at: "2026-12-01T10:00:00Z", ...o });
const draftCard = { title: "The award", moment: "They called my name.", turning_point: "I stood up.", takeaway: "Say yes.", placement: "close", story_type: "proof", themes: [], origin: "whats_new", prompt_key: "custom", raw_notes: "Won a regional award." };
const inbox = (items: unknown[], over: Record<string, unknown> = {}) => render(h(WhatsNewInbox, { talkId: "t1", initial: items as never, themes: ["award", "patience"], stories: true, ...over }));

describe("What's new inbox", () => {
  it("shows the form with its labels and adds an update at the top, clearing the form", async () => {
    mocks.addUpdate.mockResolvedValue({ ok: true, data: item({ id: "w2", body: "Spoke at a school." }) });
    inbox([item()]);
    expect(screen.getByLabelText("What happened?")).toBeTruthy();
    for (const l of ["Kind", "Date (optional)", "Link (optional)"]) expect(screen.getByLabelText(l)).toBeTruthy();
    type("What happened?", "Spoke at a school."); type("Link (optional)", "https://example.com/a");
    press("Add it"); await flush();
    expect(mocks.addUpdate).toHaveBeenCalledWith("t1", { kind: "update", body: "Spoke at a school.", happenedOn: null, link: "https://example.com/a" });
    const list = screen.getAllByRole("listitem");
    expect(within(list[0]).getByText("Spoke at a school.")).toBeTruthy();
    expect((screen.getByLabelText("What happened?") as HTMLTextAreaElement).value).toBe("");
    expect(fetchSpy).not.toHaveBeenCalled();
  });
  it("keeps what was typed and says why when the add is refused", async () => {
    mocks.addUpdate.mockResolvedValue({ ok: false, code: "BAD_LINK", message: "The link must start with http:// or https://." });
    inbox([]);
    type("What happened?", "Something happened."); press("Add it"); await flush();
    expect(screen.getByRole("alert").textContent).toContain("The link must start with");
    expect((screen.getByLabelText("What happened?") as HTMLTextAreaElement).value).toBe("Something happened.");
  });
  it("sends one request for a double press", async () => {
    let done!: (v: unknown) => void; mocks.addUpdate.mockReturnValue(new Promise((r) => { done = r; }));
    inbox([]); type("What happened?", "One thing."); const b = screen.getByRole("button", { name: "Add it" });
    fireEvent.click(b); fireEvent.click(b); await flush();
    expect(mocks.addUpdate).toHaveBeenCalledTimes(1);
    await act(async () => { done({ ok: false, code: "X", message: "no" }); });
  });
  it("an update whose story was deleted from the Story Bank can be saved again", () => {
    inbox([item({ id: "c", status: "saved", story_id: null, draft: { ...draftCard } })]);
    expect(screen.queryByText("In your Story Bank")).toBeNull();
    expect(screen.getByRole("button", { name: "Save to my Story Bank" })).toBeTruthy();
  });
  it("says so when the connection drops, and keeps the typed text", async () => {
    mocks.addUpdate.mockRejectedValueOnce(new Error("offline"));
    inbox([]);
    fireEvent.change(screen.getByLabelText("What happened?"), { target: { value: "We won" } });
    fireEvent.click(screen.getByRole("button", { name: "Add it" }));
    expect(await screen.findByRole("alert")).toBeTruthy();
    expect((screen.getByLabelText("What happened?") as HTMLTextAreaElement).value).toBe("We won");
  });
  it("lists newest first with a status word, and a link that is only a link", () => {
    inbox([item({ id: "a", body: "First", status: "new", link: "https://example.com/x" }), item({ id: "b", body: "Second", status: "drafted", draft: { ...draftCard } }), item({ id: "c", body: "Third", status: "saved", story_id: "s1" })]);
    const items = screen.getAllByRole("listitem").filter((li) => li.textContent?.match(/First|Second|Third/) && li.querySelector("p"));
    expect(items.map((li) => li.textContent).join("|")).toMatch(/New.*First.*Drafted.*Second.*In your Story Bank.*Third/);
    expect(screen.getByRole("link", { name: "https://example.com/x" }).getAttribute("href")).toBe("https://example.com/x");
    expect(fetchSpy).not.toHaveBeenCalled();
  });
  it("drafts with the exact button label and shows the card in a disclosure with both buttons", async () => {
    mocks.turnIntoStory.mockResolvedValue({ ok: true, data: { item: item({ status: "drafted", draft: draftCard }), card: draftCard, missing: ["Who stood beside you?"], notice: null } });
    inbox([item()]);
    press("Turn this into a talk story"); await flush();
    expect(mocks.turnIntoStory).toHaveBeenCalledWith("w1");
    expect(screen.getByText(/Questions to answer/)).toBeTruthy(); expect(screen.getByText("Who stood beside you?")).toBeTruthy();
    expect((screen.getByLabelText("Title") as HTMLInputElement).value).toBe("The award");
    expect(screen.getByRole("button", { name: "Save to my Story Bank" })).toBeTruthy();
    expect(screen.getByRole("button", { name: "Copy for a pitch" })).toBeTruthy();
    expect(screen.getByText(/From OneBigTalk: The award/)).toBeTruthy();
  });
  it("saves the edited card to the bank, then shows it as in the Story Bank", async () => {
    mocks.saveDraftToBank.mockResolvedValue({ ok: true, data: { storyId: "s1", already: false, item: item({ status: "saved", story_id: "s1", draft: draftCard }) } });
    inbox([item({ status: "drafted", draft: draftCard })]);
    type("Title", "My edited title"); press("Save to my Story Bank"); await flush();
    expect(mocks.saveDraftToBank).toHaveBeenCalledWith("w1", expect.objectContaining({ title: "My edited title", story_type: "proof" }));
    expect(screen.getAllByText("In your Story Bank").length).toBeGreaterThan(0);
    expect(screen.queryByRole("button", { name: "Save to my Story Bank" })).toBeNull();
  });
  it("keeps the card and the message when saving fails", async () => {
    mocks.saveDraftToBank.mockResolvedValue({ ok: false, code: "LINK_FAILED", message: "Your story is in the Story Bank, but we could not mark this update as saved." });
    inbox([item({ status: "drafted", draft: draftCard })]);
    press("Save to my Story Bank"); await flush();
    expect(screen.getByRole("alert").textContent).toContain("could not mark");
    expect(screen.getByRole("button", { name: "Save to my Story Bank" })).toBeTruthy();
  });
  it("never replaces an edited card with a new draft unless asked", async () => {
    mocks.turnIntoStory.mockResolvedValue({ ok: true, data: { item: item({ status: "drafted", draft: { ...draftCard, title: "Fresh" } }), card: { ...draftCard, title: "Fresh" }, missing: [], notice: null } });
    inbox([item({ status: "drafted", draft: draftCard })]);
    type("Title", "Typed by me");
    press("Draft it again"); await flush();
    expect((screen.getByLabelText("Title") as HTMLInputElement).value).toBe("Typed by me");
    press("Keep my text");
    expect((screen.getByLabelText("Title") as HTMLInputElement).value).toBe("Typed by me");
    press("Draft it again"); await flush(); press("Use the draft");
    expect((screen.getByLabelText("Title") as HTMLInputElement).value).toBe("Fresh");
  });
  it("archives only after the inline question", async () => {
    mocks.archiveUpdate.mockResolvedValue({ ok: true });
    inbox([item()]);
    press("Archive");
    expect(mocks.archiveUpdate).not.toHaveBeenCalled();
    press("Archive it"); await flush();
    expect(mocks.archiveUpdate).toHaveBeenCalledWith("w1");
    expect(screen.queryByText("Won a regional award.")).toBeNull();
  });
  it("hides the story buttons when the Story bank is off, but keeps copy", () => {
    inbox([item(), item({ id: "w3", status: "drafted", draft: draftCard })], { stories: false });
    expect(screen.queryByRole("button", { name: "Turn this into a talk story" })).toBeNull();
    expect(screen.queryByRole("button", { name: "Save to my Story Bank" })).toBeNull();
    expect(screen.getByRole("button", { name: "Copy for a pitch" })).toBeTruthy();
  });
});

describe("StoryBank with the core section", () => {
  const row = (o: Record<string, unknown>) => ({ prompt_key: "custom", raw_notes: "", title: "", moment: "", turning_point: "", takeaway: "", placement: "middle", ...o }) as StoryCard;
  const bank = (initial: StoryCard[], core?: unknown) => render(h(StoryBank, { talkId: "t1", initial, lockedIdea: "Slow customers", ...(core !== undefined ? { core: core as never } : {}) }));
  const member = { access: true, plan: null, themes: ["award", "patience"] };

  it("renders exactly what it did before when core is absent or null", () => {
    const a = bank([row({ id: "s1", title: "Old", moment: "m", story_type: "origin" })]); const without = a.container.innerHTML; a.unmount();
    const b = bank([row({ id: "s1", title: "Old", moment: "m", story_type: "origin" })], null);
    expect(b.container.innerHTML).toBe(without);
    expect(screen.queryByText("Your 7 core stories")).toBeNull();
  });
  it("counts the stories in words and ticks the written slots", () => {
    bank([row({ id: "s1", title: "Why I started", moment: "m", story_type: "origin" }), row({ id: "s2", title: "Proof one", moment: "m", story_type: "proof" }), row({ id: "s3", title: "Plain", moment: "m" })], member);
    expect(screen.getByRole("heading", { name: "Your 7 core stories" })).toBeTruthy();
    expect(screen.getByText("2 of 7 core stories")).toBeTruthy();
    expect(screen.getAllByText("Not written yet")).toHaveLength(5);
    expect(screen.getAllByText("Why I started").length).toBe(2);
  });
  it("opens a slot as a real disclosure with the prompt, labelled notes and the exact draft button", () => {
    bank([], member);
    const slot = screen.getByRole("button", { name: /Failure or lesson/ });
    expect(slot.getAttribute("aria-expanded")).toBe("false");
    fireEvent.click(slot);
    expect(slot.getAttribute("aria-expanded")).toBe("true");
    expect(screen.getByText("When did you get it wrong?")).toBeTruthy();
    expect(screen.getByLabelText("Your notes for Failure or lesson")).toBeTruthy();
    expect(screen.getByRole("button", { name: "Draft a story card with our system" })).toBeTruthy();
    expect(screen.getByRole("button", { name: "Save story" })).toBeTruthy();
  });
  it("drafts into the card, lists the missing questions and does not save until Save story", async () => {
    mocks.draftStoryFromNotes.mockResolvedValue({ ok: true, data: { card: { ...draftCard, story_type: "origin", themes: ["award"] }, missing: ["Where were you?"], generation: "g1", notice: null } });
    bank([], member);
    fireEvent.click(screen.getByRole("button", { name: /Origin/ }));
    type("Your notes for Origin", "It started when I was twelve and sold lemonade.");
    press("Draft a story card with our system"); await flush();
    expect(mocks.draftStoryFromNotes).toHaveBeenCalledWith("t1", { storyType: "origin", notes: "It started when I was twelve and sold lemonade.", replaces: undefined });
    expect((screen.getByLabelText("Title") as HTMLInputElement).value).toBe("The award");
    expect(screen.getByText("Where were you?")).toBeTruthy();
    expect(screen.getByRole("button", { name: /award/ }).getAttribute("aria-pressed")).toBe("true");
    expect(mocks.saveCoreStory).not.toHaveBeenCalled();
  });
  it("lets a member write the card by hand and the count updates after the save, in the list below too", async () => {
    mocks.saveCoreStory.mockImplementation(async (_t: string, c: any) => ({ ok: true, data: { ...c, id: "n1", created_at: "2026-12-25T10:00:00Z" } }));
    bank([], member);
    fireEvent.click(screen.getByRole("button", { name: /Vision/ }));
    type("Title", "A quieter world"); type("The moment", "Everyone had time.");
    press("Save story"); await flush();
    expect(mocks.saveCoreStory).toHaveBeenCalledWith("t1", expect.objectContaining({ title: "A quieter world", story_type: "vision", themes: [] }));
    expect(screen.getByText("1 of 7 core stories")).toBeTruthy();
    expect(screen.getAllByText("A quieter world").length).toBeGreaterThan(1);
  });
  it("shows a story saved in the list below in its slot, and empties the slot when it is deleted", async () => {
    mocks.post.mockResolvedValue({ ok: true, data: { id: "s1" } });
    bank([row({ id: "s1", title: "Why I started", moment: "m", story_type: "origin" })], member);
    expect(screen.getByText("1 of 7 core stories")).toBeTruthy();
    const list = screen.getAllByRole("listitem").find((li) => li.textContent?.includes("Edit") && li.textContent?.includes("Delete"))!;
    vi.stubGlobal("confirm", () => true);
    fireEvent.click(within(list).getByRole("button", { name: "Delete" })); await flush();
    expect(screen.getByText("0 of 7 core stories")).toBeTruthy();
    expect(screen.getAllByText("Not written yet")).toHaveLength(7);
  });
  it("asks before a new draft replaces text the member typed", async () => {
    mocks.draftStoryFromNotes.mockResolvedValue({ ok: true, data: { card: { ...draftCard, story_type: "origin" }, missing: [], generation: "g2", notice: null } });
    bank([], member);
    fireEvent.click(screen.getByRole("button", { name: /Origin/ }));
    type("Title", "My own title");
    type("Your notes for Origin", "Some notes that are long enough to draft from.");
    press("Draft a story card with our system"); await flush();
    expect((screen.getByLabelText("Title") as HTMLInputElement).value).toBe("My own title");
    press("Keep my text");
    expect((screen.getByLabelText("Title") as HTMLInputElement).value).toBe("My own title");
    press("Draft a story card with our system"); await flush(); press("Use the draft");
    expect((screen.getByLabelText("Title") as HTMLInputElement).value).toBe("The award");
  });
  it("shows the refusal message from a draft or a save as it is", async () => {
    mocks.draftStoryFromNotes.mockResolvedValue({ ok: false, code: "PREVIEW_READ_ONLY", message: "This is a preview with sample data, so nothing is generated here. Log in to use this." });
    bank([], member);
    fireEvent.click(screen.getByRole("button", { name: /Proof/ }));
    type("Your notes for Proof", "Notes that are long enough to ask for a draft.");
    press("Draft a story card with our system"); await flush();
    expect(screen.getByRole("alert").textContent).toContain("This is a preview with sample data");
  });
  it("shows a free member the plans link in place of the section, with the bank below intact", () => {
    bank([row({ id: "s1", title: "Kept story", moment: "m" })], { access: false, plan: null, themes: [] });
    expect(screen.getByRole("heading", { name: "Your 7 core stories" })).toBeTruthy();
    expect(screen.getByRole("link", { name: "See the plans" }).getAttribute("href")).toBe("/pricing");
    expect(screen.queryByText(/of 7 core stories/)).toBeNull();
    expect(screen.getByText("Kept story")).toBeTruthy();
    expect(screen.getByRole("button", { name: "Draft story cards with our system" })).toBeTruthy();
  });
});
