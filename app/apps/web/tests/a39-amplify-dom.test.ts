// @vitest-environment jsdom
import React from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { act, cleanup, fireEvent, render, screen } from "@testing-library/react";
import { Launch, type LaunchProps } from "@/components/amplify/Launch";

// A39 on the Launch screen: A2-L3 (tags keep what is typed), A2-M23 (a blocked tag is named and not saved),
// A2-M22 (the free bio rewrite is used), A2-M19 (an old link does not stay in unsaved edits).

const mocks = vi.hoisted(() => ({ refresh: vi.fn(), saveUploadPack: vi.fn(), updateBio: vi.fn(), setPublication: vi.fn(), saveCopyKit: vi.fn() }));
vi.mock("next/link", async () => (await import("./helpers/tour-mocks")).createNextLinkMock());
vi.mock("next/navigation", () => ({ useRouter: () => ({ refresh: mocks.refresh, push: vi.fn(), replace: vi.fn() }) }));
vi.mock("@/app/(app)/amplify/actions", () => ({
  setPublication: mocks.setPublication, saveUploadPack: mocks.saveUploadPack, generateUploadPack: vi.fn(), saveCopyKit: mocks.saveCopyKit, generateCopyKit: vi.fn(),
  datePlanFromLaunch: vi.fn(), generatePlan: vi.fn(), savePlanText: vi.fn(), setItemDoneById: vi.fn(), updateBio: mocks.updateBio, useStandardPlan: vi.fn(),
}));

const h = React.createElement;
const flush = () => act(async () => { for (let i = 0; i < 8; i++) await Promise.resolve(); });
beforeEach(() => {
  vi.resetAllMocks(); vi.stubGlobal("React", React);
  vi.stubGlobal("fetch", vi.fn(async () => new Response(JSON.stringify({ founding_seats_remaining: null }))));
});
afterEach(() => { cleanup(); vi.unstubAllGlobals(); document.body.innerHTML = ""; });

const OLD = "https://youtu.be/aaaaaaAAAA1", NEW = "https://www.youtube.com/watch?v=bbbbbbBBBB2";
const launch: LaunchProps = {
  talkId: "t1", publication: "delivered", publishedUrl: null, publishedAt: null, eventName: "TEDxPune", eventDate: null, year: 2027,
  organizerTimeline: null, windowStart: null, windowEnd: null, plan: [], kit: {}, displayName: "Amara", hasMemberAccess: true, ideaLocked: true,
  publishedTalks: 0, todayIso: "2027-01-05",
  pack: { titles: ["The stop rule"], description: "First description.", bio: "Amara is a nurse.", tags: ["safety"] },
};
const tags = () => screen.getByLabelText(/^Five tags/) as HTMLInputElement;

describe("A2-L3 the tags field", () => {
  it("keeps a trailing comma and space while typing, and is written back from the list on blur", () => {
    render(h(Launch, launch));
    fireEvent.change(tags(), { target: { value: "safety, " } });
    expect(tags().value).toBe("safety, ");
    fireEvent.change(tags(), { target: { value: "safety, rules," } });
    expect(tags().value).toBe("safety, rules,");
    expect(screen.getByRole("button", { name: "Save edits" })).toBeTruthy();   // still counted as an unsaved edit
    fireEvent.blur(tags());
    expect(tags().value).toBe("safety, rules");
  });

  it("saves the parsed list, and a new pack from the server replaces the text when nothing is unsaved", async () => {
    mocks.saveUploadPack.mockResolvedValue({ ok: true });
    const { rerender } = render(h(Launch, launch));
    fireEvent.change(tags(), { target: { value: "safety, rules," } });
    fireEvent.click(screen.getByRole("button", { name: "Save edits" }));
    await flush();
    expect(mocks.saveUploadPack.mock.calls[0][1].tags).toEqual(["safety", "rules"]);
    rerender(h(Launch, { ...launch, pack: { ...launch.pack, tags: ["safety", "rules"] } }));
    expect(tags().value).toBe("safety, rules");
    rerender(h(Launch, { ...launch, pack: { ...launch.pack, tags: ["a", "b", "c"] } }));
    expect(tags().value).toBe("a, b, c");
  });
});

describe("A2-M23 a blocked tag", () => {
  const banned = ["TED", "speaker"].join(" ");
  it("is named beside the tags field and the save is not offered", () => {
    render(h(Launch, launch));
    fireEvent.change(tags(), { target: { value: `safety, ${banned}` } });
    expect(screen.getByText(new RegExp(`in the tag "${banned}"`))).toBeTruthy();
    expect((screen.getByRole("button", { name: "Save edits" }) as HTMLButtonElement).disabled).toBe(true);
    fireEvent.change(tags(), { target: { value: "safety" } });
    expect((screen.getByRole("button", { name: "Save edits" }) as HTMLButtonElement).disabled).toBe(false);
  });
});

describe("A2-M22 the free bio rewrite", () => {
  const free = { ...launch, hasMemberAccess: false };
  const bioButton = () => screen.getByRole("button", { name: /Rewrite my bio with our system/ }) as HTMLButtonElement;

  it("is disabled with a line that says so when a rewrite is already stored, and the bio stays readable", () => {
    render(h(Launch, { ...free, kit: { bio_updates: { linkedin_about: "Written before.", website_bio: "", signature_line: "" } } }));
    fireEvent.change(screen.getByLabelText(/LinkedIn About \(current\)/), { target: { value: "Mine." } });
    expect(bioButton().disabled).toBe(true);
    expect(screen.getByText(/used the one free bio rewrite/)).toBeTruthy();
    expect(screen.getByText("Written before.")).toBeTruthy();
  });

  it("keeps the saved bio readable and offers a paused member a dated resume link", () => {
    render(h(Launch, {
      ...free,
      planState: { paid: true, paused: true, pausedUntil: "2027-07-20T12:00:00Z" },
      kit: { bio_updates: { linkedin_about: "Written before.", website_bio: "", signature_line: "" } },
    }));
    expect(bioButton().disabled).toBe(true);
    expect(screen.getByText(/Your plan is paused until July 20, 2027/)).toBeTruthy();
    expect(screen.getByRole("link", { name: "Resume your plan" }).getAttribute("href")).toBe("/me/plan");
    expect(screen.queryByText(/free bio rewrite/)).toBeNull();
    expect(screen.getByText("Written before.")).toBeTruthy();
  });

  it("G-6: waits for a reload when the plan could not be read, and never when the member has access", () => {
    const { unmount } = render(h(Launch, { ...free, planState: null }));
    fireEvent.change(screen.getByLabelText(/LinkedIn About \(current\)/), { target: { value: "Mine." } });
    expect(bioButton().disabled).toBe(true);
    expect(screen.getByText(/could not check your plan just now.*Reload the page/)).toBeTruthy();
    expect(screen.queryByText(/free plan: one use|free bio rewrite/)).toBeNull();
    unmount();
    render(h(Launch, { ...launch, planState: null }));
    fireEvent.change(screen.getByLabelText(/LinkedIn About \(current\)/), { target: { value: "Mine." } });
    expect(bioButton().disabled).toBe(false);
    expect(screen.queryByText(/could not check your plan/)).toBeNull();
  });

  it("is used up by the answer of this session, and by SPARK_BIO_LIMIT", async () => {
    mocks.updateBio.mockResolvedValueOnce({ ok: false, code: "SPARK_BIO_LIMIT", message: "The free plan includes one bio rewrite, and you have used it." });
    render(h(Launch, free));
    fireEvent.change(screen.getByLabelText(/LinkedIn About \(current\)/), { target: { value: "Mine." } });
    expect(bioButton().disabled).toBe(false);
    fireEvent.click(bioButton());
    await flush();
    expect(bioButton().disabled).toBe(true);
  });

  it("a member can rewrite as often as needed", () => {
    render(h(Launch, { ...launch, kit: { bio_updates: { linkedin_about: "Written before.", website_bio: "", signature_line: "" } } }));
    fireEvent.change(screen.getByLabelText(/LinkedIn About \(current\)/), { target: { value: "Mine." } });
    expect(bioButton().disabled).toBe(false);
  });
});

describe("A2-M19 unsaved edits and a corrected link", () => {
  it("the edits get the new link in place of the old one when the server's copy arrives", () => {
    const base = { ...launch, publication: "published" as const, publishedUrl: OLD, kit: { applied_url: OLD, linkedin_post: `Post ${OLD}`, email_signature_line: `Sig ${OLD}` } };
    const { rerender } = render(h(Launch, base));
    const post = () => screen.getByLabelText("LinkedIn post") as HTMLTextAreaElement;
    fireEvent.change(post(), { target: { value: `My own edit ${OLD}` } });
    rerender(h(Launch, { ...base, publishedUrl: NEW, kit: { applied_url: NEW, linkedin_post: `Post ${NEW}`, email_signature_line: `Sig ${NEW}` } }));
    expect(post().value).toContain("My own edit");
    expect(post().value).toContain(NEW);
    expect(post().value).not.toContain(OLD);
  });
});
