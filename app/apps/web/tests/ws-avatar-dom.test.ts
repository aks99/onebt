// @vitest-environment jsdom
import React from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { act, cleanup, fireEvent, render, screen } from "@testing-library/react";

const mocks = vi.hoisted(() => ({
  generateAvatar: vi.fn(), saveAvatarNotes: vi.fn(), resetAvatar: vi.fn(), screen: vi.fn(),
}));
vi.mock("@/app/(app)/find/avatar/actions", () => ({ generateAvatar: mocks.generateAvatar, saveAvatarNotes: mocks.saveAvatarNotes, resetAvatar: mocks.resetAvatar }));
vi.mock("@/lib/workspace/field-actions", () => ({ polishField: vi.fn(), listVersions: vi.fn(), restoreVersion: vi.fn() }));
vi.mock("@/lib/workspace/access", () => ({ openWorkspaceScreen: (...a: unknown[]) => mocks.screen(...a) }));

import { AvatarView, AVATAR_STANDING_LINE } from "@/components/avatar/AvatarView";
import AvatarPage from "@/app/(app)/find/avatar/page";

const h = React.createElement;
const flush = () => act(async () => { for (let i = 0; i < 8; i++) await Promise.resolve(); });
beforeEach(() => {
  vi.resetAllMocks(); vi.stubGlobal("React", React);
  vi.stubGlobal("fetch", vi.fn(async () => new Response(JSON.stringify({ founding_seats_remaining: null, paused: false }))));
  Object.assign(navigator, { clipboard: { writeText: vi.fn(async () => undefined) } });
});
afterEach(() => { cleanup(); vi.unstubAllGlobals(); document.body.innerHTML = ""; });

const PROFILE = {
  organizer: { looks_for: ["A clear idea"], rejects: [{ reason: "Too broad", tied_to: "your belief line" }] },
  audience: { who: "Local people.", cares_about: ["Hope"] },
  myths: [{ myth: "Myth one", how_the_talk_answers: "By story" }],
  pitch_angles: ["Angle one", "Angle two", "Angle three"], needs_from_speaker: ["A proof story"],
};
const view = (o: Record<string, unknown> = {}) => render(h(AvatarView, { talkId: "t1", profile: null, notes: "", hasLockedIdea: true, stale: false, edited: false, ...o } as never));

describe("empty state", () => {
  it("offers the button, the note and the standing line, and writes when pressed", async () => {
    mocks.generateAvatar.mockResolvedValue({ ok: true, data: { notice: null } });
    view();
    expect(screen.getByRole("heading", { level: 1 }).textContent).toBe("Organizer and audience");
    expect(screen.getByText(AVATAR_STANDING_LINE)).toBeTruthy();
    expect(document.querySelector("[data-ai-note]")).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: "Write my organizer profile" })); await flush();
    expect(mocks.generateAvatar).toHaveBeenCalledWith("t1");
  });
  it("keeps the first draft's guidelines warning when the saved profile replaces the empty view", async () => {
    const notice = "The content guidelines check could not run on this draft.";
    let finish!: (result: unknown) => void;
    mocks.generateAvatar.mockImplementation(() => new Promise((resolve) => { finish = resolve; }));
    const t = view();
    fireEvent.click(screen.getByRole("button", { name: "Write my organizer profile" }));
    t.rerender(h(AvatarView, { talkId: "t1", profile: PROFILE, notes: "", hasLockedIdea: true, stale: false, edited: false }));
    await act(async () => { finish({ ok: true, data: { notice } }); });
    expect(screen.getByText(notice)).toBeTruthy();
    expect(screen.getByRole("button", { name: "Write it again" })).toBeTruthy();
  });
  it("sends a member with no locked idea to the Idea Lab and shows no button", () => {
    view({ hasLockedIdea: false });
    expect(screen.queryByRole("button", { name: "Write my organizer profile" })).toBeNull();
    expect(screen.getByRole("link", { name: /Idea Lab/ }).getAttribute("href")).toBe("/find/idea-lab");
  });
  it("shows a refusal as it is, once", async () => {
    mocks.generateAvatar.mockResolvedValue({ ok: false, code: "PREVIEW_READ_ONLY", message: "This is a preview with sample data." });
    view();
    fireEvent.click(screen.getByRole("button", { name: "Write my organizer profile" })); await flush();
    expect(screen.getByText("This is a preview with sample data.")).toBeTruthy();
  });
});

describe("saved profile", () => {
  it("shows the four blocks, the first open and the rest closed, each with a pill", () => {
    view({ profile: PROFILE });
    for (const t of ["What curators look for", "What makes them set an application aside", "Common myths about your topic and how your talk answers them", "Who is in the room"])
      expect(screen.getByText(`From OneBigTalk: ${t}`)).toBeTruthy();
    const details = [...document.querySelectorAll("details")];
    expect(details.map((d) => d.open)).toEqual([true, false, false, false]);
    expect(document.querySelectorAll("[data-provenance=system]")).toHaveLength(4);
  });
  it("shows the exact standing line, the footer links and the missing list", () => {
    view({ profile: PROFILE });
    expect(screen.getByText("This is general guidance about volunteer curators. It is not about one named organizer, and nothing here promises acceptance.")).toBeTruthy();
    expect(screen.getByText("What is missing")).toBeTruthy();
    expect(screen.getByText("A proof story")).toBeTruthy();
    expect(screen.getByRole("link", { name: /Event Finder/ }).getAttribute("href")).toBe("/find/events");
    expect(screen.getByRole("link", { name: /Pitch Pack/ }).getAttribute("href")).toBe("/find/pitch");
  });
  it("has one Copy button for each of the three pitch angles", async () => {
    view({ profile: PROFILE });
    const copies = screen.getAllByRole("button", { name: "Copy" });
    expect(copies).toHaveLength(3);
    fireEvent.click(copies[1]); await flush();
    expect((navigator.clipboard.writeText as any)).toHaveBeenCalledWith("Angle two");
  });
  it("leaves out the missing list when there is nothing missing, and the put-back button when unedited", () => {
    view({ profile: { ...PROFILE, needs_from_speaker: [] } });
    expect(screen.queryByText("What is missing")).toBeNull();
    expect(screen.queryByRole("button", { name: /Put back/ })).toBeNull();
  });
  it("offers the system version when the profile was changed", async () => {
    mocks.resetAvatar.mockResolvedValue({ ok: true });
    view({ profile: PROFILE, edited: true });
    fireEvent.click(screen.getByRole("button", { name: "Put back our system's version" })); await flush();
    expect(mocks.resetAvatar).toHaveBeenCalledWith("t1");
  });
});

describe("notes", () => {
  it("saves on blur with the member as the source, and says so", async () => {
    mocks.saveAvatarNotes.mockResolvedValue({ ok: true });
    view({ profile: PROFILE, notes: "old" });
    expect(screen.getByText("What will you carry into your pitch?")).toBeTruthy();
    const box = screen.getByLabelText("Your notes on the organizer and audience") as HTMLTextAreaElement;
    expect(box.value).toBe("old");
    fireEvent.change(box, { target: { value: "new words" } });
    expect(mocks.saveAvatarNotes).not.toHaveBeenCalled();
    fireEvent.blur(box); await flush();
    expect(mocks.saveAvatarNotes).toHaveBeenCalledWith("t1", "new words", "member");
    expect(document.querySelector("[data-save-status=saved]")).toBeTruthy();
  });
  it("keeps the typed text and says it was not saved when the save fails", async () => {
    mocks.saveAvatarNotes.mockResolvedValue({ ok: false, code: "SAVE_FAILED", message: "Your notes were not saved. Your text is still on the page. Try again." });
    view({ profile: PROFILE });
    const box = screen.getByLabelText("Your notes on the organizer and audience") as HTMLTextAreaElement;
    fireEvent.change(box, { target: { value: "keep me" } });
    fireEvent.blur(box); await flush();
    expect(box.value).toBe("keep me");
    expect(screen.getByText(/Your notes were not saved/)).toBeTruthy();
  });
  it("offers the polish tools for the notes box", () => {
    view({ profile: PROFILE, notes: "some notes that are long enough to polish" });
    expect(screen.getByRole("button", { name: /Fix grammar/ })).toBeTruthy();
  });
});

describe("stale profile", () => {
  it("offers one way to write it again even when the idea is the same, with no stale note", () => {
    view({ profile: PROFILE });
    expect(screen.getAllByRole("button", { name: "Write it again" })).toHaveLength(1);
    expect(screen.queryByText(/You changed your locked idea/)).toBeNull();
  });
  it("says the idea changed and asks before writing again, saying notes are kept", async () => {
    mocks.generateAvatar.mockResolvedValue({ ok: true, data: { notice: null } });
    view({ profile: PROFILE, stale: true, notes: "mine" });
    expect(screen.getByText(/You changed your locked idea/)).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: "Write it again" }));
    expect(mocks.generateAvatar).not.toHaveBeenCalled();
    expect(screen.getByText(/Your notes are kept/, { selector: "[role=status]" })).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: "Yes, write it again" })); await flush();
    expect(mocks.generateAvatar).toHaveBeenCalledTimes(1);
  });
  it("shows no stale note for a current profile", () => {
    view({ profile: PROFILE });
    expect(screen.queryByText(/You changed your locked idea/)).toBeNull();
  });
});

describe("page", () => {
  const sbFor = (row: { data: unknown; error: unknown }, idea: { data: unknown; error: unknown } = { data: { id: "i1", revision: 1 }, error: null }) => ({
    from: (t: string) => { const r = t === "ideas" ? idea : row; const q: any = { select: () => q, eq: () => q, maybeSingle: () => Promise.resolve(r) }; return q; },
  });
  it("shows a free member the plans link, their own saved notes and no generate button", async () => {
    mocks.screen.mockResolvedValue({ user: { id: "u1" }, talk: { id: "t1" }, sb: sbFor({ data: { notes: "my saved notes" }, error: null }), access: false, plan: null });
    render(await AvatarPage());
    expect(screen.getByRole("link", { name: "See the plans" }).getAttribute("href")).toBe("/pricing");
    expect(screen.getByText("my saved notes")).toBeTruthy();
    expect(screen.queryByRole("button", { name: "Write my organizer profile" })).toBeNull();
  });
  it("does not show the empty state with a paid button when the read failed", async () => {
    mocks.screen.mockResolvedValue({ user: { id: "u1" }, talk: { id: "t1" }, sb: sbFor({ data: null, error: { message: "x" } }), access: true, plan: null });
    render(await AvatarPage());
    expect(screen.queryByRole("button", { name: "Write my organizer profile" })).toBeNull();
    expect(screen.getByText(/could not be loaded/)).toBeTruthy();
  });
  it("shows the empty state for a member with no row, and the saved screen when there is one", async () => {
    mocks.screen.mockResolvedValue({ user: { id: "u1" }, talk: { id: "t1" }, sb: sbFor({ data: null, error: null }), access: true, plan: null });
    render(await AvatarPage());
    expect(screen.getByRole("button", { name: "Write my organizer profile" })).toBeTruthy();
    cleanup();
    mocks.screen.mockResolvedValue({ user: { id: "u1" }, talk: { id: "t1" }, access: true, plan: null,
      sb: sbFor({ data: { profile: PROFILE, system_profile: PROFILE, notes: "", idea_id: "i1", idea_revision: 1 }, error: null }, { data: { id: "i1", revision: 2 }, error: null }) });
    render(await AvatarPage());
    expect(screen.getByText("From OneBigTalk: What curators look for")).toBeTruthy();
    expect(screen.getByRole("button", { name: "Write it again" })).toBeTruthy();
  });
});
