// @vitest-environment jsdom
import React from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { act, cleanup, fireEvent, render, screen } from "@testing-library/react";
import { Launch, type LaunchProps } from "@/components/amplify/Launch";

// Moving a published talk back clears what the link set up, so it asks first and names what changes.

const mocks = vi.hoisted(() => ({ refresh: vi.fn(), setPublication: vi.fn() }));
vi.mock("next/link", async () => (await import("./helpers/tour-mocks")).createNextLinkMock());
vi.mock("next/navigation", () => ({ useRouter: () => ({ refresh: mocks.refresh, push: vi.fn(), replace: vi.fn() }) }));
vi.mock("@/app/(app)/amplify/actions", () => ({
  setPublication: mocks.setPublication, saveUploadPack: vi.fn(), generateUploadPack: vi.fn(), saveCopyKit: vi.fn(), generateCopyKit: vi.fn(),
  datePlanFromLaunch: vi.fn(), generatePlan: vi.fn(), savePlanText: vi.fn(), setItemDoneById: vi.fn(), updateBio: vi.fn(), useStandardPlan: vi.fn(),
}));

const h = React.createElement;
const flush = () => act(async () => { for (let i = 0; i < 8; i++) await Promise.resolve(); });
beforeEach(() => {
  vi.resetAllMocks(); vi.stubGlobal("React", React);
  vi.stubGlobal("fetch", vi.fn(async () => new Response(JSON.stringify({ founding_seats_remaining: null }))));
});
afterEach(() => { cleanup(); vi.unstubAllGlobals(); document.body.innerHTML = ""; });

const URL = "https://youtu.be/aaaaaaAAAA1";
const props = (publication: LaunchProps["publication"]): LaunchProps => ({
  talkId: "t1", publication, publishedUrl: publication === "published" ? URL : null, publishedAt: publication === "published" ? "2027-01-02T10:00:00Z" : null,
  eventName: "TEDxPune", eventDate: null, year: 2027, organizerTimeline: null, windowStart: null, windowEnd: null, plan: [], kit: {},
  displayName: "Amara", hasMemberAccess: true, ideaLocked: true, publishedTalks: 1, todayIso: "2027-01-05", pack: {},
});
const radio = (name: string) => screen.getByRole("radio", { name: new RegExp(name) });
const save = () => fireEvent.click(screen.getByRole("button", { name: "Save publication" }));

describe("moving a published talk back", () => {
  it("asks first, names what is cleared, and saves only after the member agrees", async () => {
    mocks.setPublication.mockResolvedValue({ ok: true, data: { published: false } });
    render(h(Launch, props("published")));
    fireEvent.click(radio("In TED's review"));
    save();
    expect(mocks.setPublication).not.toHaveBeenCalled();
    const q = screen.getByRole("group", { name: "Confirm" });
    expect(q.textContent).toContain("back from Published to In TED's review");
    expect(q.textContent).toContain("clears the date the link was logged");
    fireEvent.click(screen.getByRole("button", { name: "Yes, move it back" }));
    await flush();
    expect(mocks.setPublication).toHaveBeenCalledTimes(1);
    expect(mocks.setPublication.mock.calls[0][1]).toMatchObject({ state: "in_review" });
    expect(screen.queryByRole("group", { name: "Confirm" })).toBeNull();
  });

  it("No keeps the talk as it was and sends nothing", () => {
    render(h(Launch, props("published")));
    fireEvent.click(radio("Delivered"));
    save();
    fireEvent.click(screen.getByRole("button", { name: "No, keep it published" }));
    expect(mocks.setPublication).not.toHaveBeenCalled();
    expect(screen.queryByRole("group", { name: "Confirm" })).toBeNull();
  });

  it("moving forward, or saving other details while published, does not ask", async () => {
    mocks.setPublication.mockResolvedValue({ ok: true, data: { published: false } });
    render(h(Launch, props("delivered")));
    fireEvent.click(radio("Awaiting the organizer"));
    save();
    await flush();
    expect(screen.queryByRole("group", { name: "Confirm" })).toBeNull();
    expect(mocks.setPublication).toHaveBeenCalledTimes(1);
  });
});
