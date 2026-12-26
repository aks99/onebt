// @vitest-environment jsdom
import React from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { act, cleanup, fireEvent, render, screen, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";

// The member says an application was sent with a checkbox, not a button that looks like it submits the organizer's form.
// Ticking asks first and saves nothing; only "Yes" saves; a refusal or "Not yet" unticks the box.

const mocks = vi.hoisted(() => ({ moveStatus: vi.fn(), archiveApplication: vi.fn(), refresh: vi.fn() }));
vi.mock("next/link", async () => (await import("./helpers/tour-mocks")).createNextLinkMock());
vi.mock("next/navigation", () => ({ useRouter: () => ({ refresh: mocks.refresh, push: vi.fn(), replace: vi.fn() }), unstable_rethrow: vi.fn() }));
vi.mock("@/app/(app)/find/applications/actions", () => ({ moveStatus: mocks.moveStatus, archiveApplication: mocks.archiveApplication, reopenApplication: vi.fn() }));

import { usDate } from "@onebigtalk/ui";
import { ApplicationDetail, type AppDetail, type AppEvent } from "@/components/pipeline/ApplicationDetail";
import { Board, type BoardCard } from "@/components/pipeline/Board";
import { canMove } from "@/lib/pipeline/rules";

const h = React.createElement;
const LABEL = "I submitted the organizer form";
const QUESTION = "Did you submit it on the organizer's form?";
const MOVED = "This application was moved in another tab. Reload to see where it is now.";
const DAY = expect.stringMatching(/^\d{4}-\d{2}-\d{2}$/);

beforeEach(() => { vi.stubGlobal("React", React); mocks.moveStatus.mockReset().mockResolvedValue({ ok: true, data: { confirm: QUESTION } }); mocks.archiveApplication.mockReset().mockResolvedValue({ ok: true }); mocks.refresh.mockReset(); });
afterEach(() => { cleanup(); vi.unstubAllGlobals(); });

const base: AppDetail = {
  id: "a1", status: "ready", answers: { bio: "Nurse." }, answer_sources: { bio: "user" }, ai_originals: {}, research_answers: { theme_in_own_words: "", past_talk_watched: "", why_this_audience: "" },
  readiness: null, readiness_passed: true, applied_at: null, follow_up_at: null, follow_up_sent_at: null, follow_up_draft: null, decision_date: null, no_enquiries: false,
  outcome: null, outcome_at: null, outcome_reason: null, event_date: null, notes: null, authorship: null, counts_toward_100: false, stale: false, feedback_requested_at: null, parked_at: null,
};
const ev: AppEvent = { id: "e1", name: "TEDxPune", city: "Pune", country_code: "IN", theme: null, form_url: "https://form.example/x", application_deadline: null, ai_policy: "allowed", ai_policy_snippet: null, talk_length_target: null, local_connection_required: null, pitch_video_required: null, expired: false };
const view = (a: Partial<AppDetail> = {}) => render(h(ApplicationDetail, { app: { ...base, ...a }, ev, fields: [{ key: "bio", label: "Bio", required: true }], hasPack: true, tailoredLeft: 3, hasMemberAccess: true }));
const box = () => screen.getByRole("checkbox", { name: LABEL }) as HTMLInputElement;
const press = (el: HTMLElement) => act(async () => { fireEvent.click(el); });

describe("the submitted checkbox on an application", () => {
  it("is an unticked, enabled checkbox with its help line, and no button claims to submit or mark anything", () => {
    view();
    expect(box().checked).toBe(false); expect(box().disabled).toBe(false);
    expect(screen.getByLabelText(LABEL)).toBe(box());
    expect(box().getAttribute("aria-describedby")).toBe("submitted-help");
    expect(document.getElementById("submitted-help")!.textContent).toBe("Tick this after you press submit on the organizer's own form. Once saved, it cannot be unticked.");
    expect(screen.queryByRole("button", { name: /submit|mark as applied/i })).toBeNull();
  });
  it("ticking asks the server's question without confirming anything", async () => {
    view();
    await press(box());
    expect(mocks.moveStatus).toHaveBeenCalledExactlyOnceWith("a1", "applied", { appliedAt: DAY });
    expect(mocks.moveStatus.mock.calls[0][2]).not.toHaveProperty("confirmed");
    expect(screen.getByText(QUESTION)).toBeTruthy();
    expect(box().checked).toBe(true); expect(box().disabled).toBe(false);
  });
  it("Not yet, or unticking the box, closes the question and saves nothing", async () => {
    view();
    await press(box());
    await press(screen.getByRole("button", { name: "Not yet" }));
    expect(screen.queryByText(QUESTION)).toBeNull(); expect(box().checked).toBe(false);
    expect(mocks.moveStatus).toHaveBeenCalledTimes(1);
    await press(box());
    await press(box());
    expect(screen.queryByText(QUESTION)).toBeNull(); expect(box().checked).toBe(false);
    expect(mocks.moveStatus.mock.calls.every((c) => !c[2].confirmed)).toBe(true);
  });
  it("Yes saves it, and the box stays ticked", async () => {
    view();
    await press(box());
    mocks.moveStatus.mockResolvedValue({ ok: true, data: {} });
    await press(screen.getByRole("button", { name: "Yes, I submitted it" }));
    expect(mocks.moveStatus).toHaveBeenLastCalledWith("a1", "applied", { confirmed: true, appliedAt: DAY });
    expect(screen.queryByText(QUESTION)).toBeNull(); expect(box().checked).toBe(true);
    expect(mocks.refresh).toHaveBeenCalled();
  });
  it("a refusal unticks the box and shows why, on the first call or on Yes", async () => {
    mocks.moveStatus.mockResolvedValueOnce({ ok: false, code: "MOVE_CONFLICT", message: MOVED });
    view();
    await press(box());
    expect(box().checked).toBe(false); expect(screen.getByText(MOVED)).toBeTruthy();
    await press(box());
    mocks.moveStatus.mockResolvedValueOnce({ ok: false, code: "MOVE_FAILED", message: "Could not move it." });
    await press(screen.getByRole("button", { name: "Yes, I submitted it" }));
    expect(box().checked).toBe(false); expect(screen.queryByText(QUESTION)).toBeNull(); expect(screen.getByText("Could not move it.")).toBeTruthy();
  });
  it("a lost connection unticks the box and says so", async () => {
    mocks.moveStatus.mockRejectedValueOnce(new Error("Failed to fetch"));
    view();
    await press(box());
    expect(box().checked).toBe(false); expect(screen.getByText(/That did not go through/)).toBeTruthy();
  });
  it("once sent it is ticked, locked and dated", async () => {
    view({ status: "applied", applied_at: "2026-12-01" });
    expect(box().checked).toBe(true); expect(box().disabled).toBe(true);
    expect(document.getElementById("submitted-help")!.textContent).toContain(`Recorded on ${usDate("2026-12-01")}. To fix the date`);
    await userEvent.click(box());
    expect(mocks.moveStatus).not.toHaveBeenCalled();
  });
  it("works from the keyboard", async () => {
    view();
    box().focus();
    await act(async () => { await userEvent.keyboard(" "); });
    expect(mocks.moveStatus).toHaveBeenCalledExactlyOnceWith("a1", "applied", { appliedAt: DAY });
    expect(box().checked).toBe(true); expect(document.activeElement).toBe(box());
  });
});

describe("the submitted checkbox on the board", () => {
  const card = (id: string, name: string): BoardCard => ({ id, status: "drafting", name, city: null, deadline: null, appliedAt: null, followUpAt: null, followUpSent: false, outcomeAt: null, eventDate: null, readinessLevel: null, readinessPassed: false, counts: false, stale: false, expired: false });
  const boardBox = (name = "TEDxBoston") => screen.getByRole("checkbox", { name: new RegExp(`^${LABEL}: ${name}$`) }) as HTMLInputElement;
  const answer = (name: string) => press(within(screen.getByRole("group", { name: "Confirm" })).getByRole("button", { name }));

  it("replaces Move to Applied, asks, and only Yes confirms", async () => {
    render(h(Board, { cards: [card("a1", "TEDxBoston")] }));
    expect(screen.queryByRole("button", { name: "Move to Applied" })).toBeNull();
    await press(boardBox());
    expect(mocks.moveStatus).toHaveBeenLastCalledWith("a1", "applied", { confirmed: false, appliedAt: DAY });
    expect(boardBox().checked).toBe(true);
    await answer("Not yet");
    expect(boardBox().checked).toBe(false); expect(screen.queryByRole("group", { name: "Confirm" })).toBeNull();
    await press(boardBox());
    mocks.moveStatus.mockResolvedValue({ ok: true, data: {} });
    await answer("Yes");
    expect(mocks.moveStatus).toHaveBeenLastCalledWith("a1", "applied", { confirmed: true, appliedAt: DAY });
  });
  it("a refused Yes, a lost connection or another move never leaves a box ticked", async () => {
    render(h(Board, { cards: [card("a1", "TEDxBoston"), card("a2", "TEDxPune")] }));
    await press(boardBox());
    mocks.moveStatus.mockResolvedValueOnce({ ok: false, code: "MOVE_FAILED", message: "Could not move it." });
    await answer("Yes");
    expect(boardBox().checked).toBe(false); expect(screen.queryByRole("group", { name: "Confirm" })).toBeNull(); expect(screen.getByText("Could not move it.")).toBeTruthy();
    mocks.moveStatus.mockRejectedValueOnce(new Error("Failed to fetch"));
    await press(boardBox());
    expect(boardBox().checked).toBe(false); expect(screen.getByText(/That did not go through/)).toBeTruthy();
    await press(boardBox());
    mocks.moveStatus.mockResolvedValueOnce({ ok: false, code: "MOVE_REFUSED", message: "Ready needs the review." });
    await press(screen.getAllByRole("button", { name: "Move to Ready" })[1]);
    expect(boardBox().checked).toBe(false); expect(screen.queryByRole("group", { name: "Confirm" })).toBeNull();
    await press(boardBox());
    await press(boardBox("TEDxPune"));
    expect(boardBox().checked).toBe(false); expect(boardBox("TEDxPune").checked).toBe(true); expect(screen.getAllByRole("group", { name: "Confirm" })).toHaveLength(1);
  });
});

it("without a passed review the question still asks about the form, and says it will not count", () => {
  const q = canMove("drafting", "applied", { activeDrafts: 1, readinessPassed: false, isThisActive: true }).confirm!;
  expect(q).toMatch(/will not count toward your 100/); expect(q).toMatch(/organizer's form/);
});
