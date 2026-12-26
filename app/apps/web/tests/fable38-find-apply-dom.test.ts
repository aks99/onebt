// @vitest-environment jsdom
import React from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { act, cleanup, fireEvent, render, screen, within } from "@testing-library/react";

const mocks = vi.hoisted(() => ({
  refresh: vi.fn(),
  saveAnswer: vi.fn(), saveResearch: vi.fn(), updateDates: vi.fn(), logOutcome: vi.fn(), archiveApplication: vi.fn(), reopenApplication: vi.fn(), moveStatus: vi.fn(),
  watchEvent: vi.fn(), setReminderEmails: vi.fn(), savePitchKit: vi.fn(), setTalkEventDate: vi.fn(),
  loadFinder: vi.fn(), profile: { deadline_reminders: true } as { deadline_reminders: boolean },
}));
vi.mock("next/link", async () => (await import("./helpers/tour-mocks")).createNextLinkMock());
vi.mock("next/navigation", () => ({ useRouter: () => ({ refresh: mocks.refresh, push: vi.fn(), replace: vi.fn() }), redirect: vi.fn() }));
vi.mock("@/app/(app)/find/applications/actions", () => ({
  saveAnswer: mocks.saveAnswer, saveResearch: mocks.saveResearch, updateDates: mocks.updateDates, logOutcome: mocks.logOutcome, archiveApplication: mocks.archiveApplication,
  reopenApplication: mocks.reopenApplication, moveStatus: mocks.moveStatus,
  applyReadinessFix: vi.fn(), acceptVariantField: vi.fn(), dismissVariantField: vi.fn(), authorshipNoteFor: vi.fn(), checkReadiness: vi.fn(), draftFollowUp: vi.fn(),
  markFeedbackRequested: vi.fn(), markFollowUpSent: vi.fn(), personalize: vi.fn(), prefillFromPack: vi.fn(),
}));
vi.mock("@/app/(app)/find/events/actions", () => ({ watchEvent: mocks.watchEvent, setReminderEmails: mocks.setReminderEmails, removeTarget: vi.fn(), saveTarget: vi.fn(), trackEvent: vi.fn(), reportEvent: vi.fn() }));
vi.mock("@/app/(app)/find/pitch/actions", () => ({ generatePack: vi.fn(), resetPackField: vi.fn(), savePitchKit: mocks.savePitchKit, saveWritingSample: vi.fn(), updatePackField: vi.fn() }));
vi.mock("@/app/(app)/journey/actions", () => ({ setTalkEventDate: mocks.setTalkEventDate }));
vi.mock("@/lib/catalogue/load", () => ({ loadFinder: mocks.loadFinder }));
vi.mock("@/lib/supabase/server", () => ({ currentUser: async () => ({ id: "u1" }), supabaseServer: async () => ({ from: () => ({ select: () => ({ eq: () => ({ maybeSingle: async () => ({ data: mocks.profile }) }) }) }) }) }));
vi.mock("@/lib/talks", () => ({ currentTalk: async () => ({ id: "t1" }) }));

import { ApplicationDetail, type AppDetail, type AppEvent } from "@/components/pipeline/ApplicationDetail";
import { Board, type BoardCard } from "@/components/pipeline/Board";
import { ApplicationsList } from "@/components/pipeline/ApplicationsList";
import { PitchStudio, type PackRow } from "@/components/pipeline/PitchStudio";
import { EventCard, type EventCardData } from "@/components/events/EventCard";
import { TalkEventDate } from "@/components/journey/TalkEventDate";
import EventsPage from "@/app/(app)/find/events/page";
import type { FormField } from "@/lib/pipeline/formMapper";

const h = React.createElement;
const flush = () => act(async () => { await Promise.resolve(); await Promise.resolve(); await Promise.resolve(); });
beforeEach(() => { vi.resetAllMocks(); mocks.profile.deadline_reminders = true; vi.stubGlobal("React", React); });
afterEach(() => { cleanup(); vi.useRealTimers(); vi.unstubAllGlobals(); });

const card = (over: Partial<BoardCard> = {}): BoardCard => ({ id: "c1", status: "drafting", name: "TEDxPune", city: "Pune", deadline: null, appliedAt: null, followUpAt: null, followUpSent: false, outcomeAt: null, eventDate: null, readinessLevel: null, readinessPassed: false, counts: false, stale: false, expired: false, ...over });

describe("P2-M1: Board and list", () => {
  it("offers Park on unsent cards only, asks first, and parks on yes", async () => {
    mocks.archiveApplication.mockResolvedValue({ ok: true });
    render(h(Board, { cards: [card({ id: "d1", status: "drafting", name: "Draft one" }), card({ id: "s1", status: "applied", name: "Sent one" })] }));
    expect(screen.getAllByRole("button", { name: /Park this application/ })).toHaveLength(1);
    fireEvent.click(screen.getByRole("button", { name: /Park this application/ }));
    expect(mocks.archiveApplication).not.toHaveBeenCalled();
    const ask = within(screen.getByRole("group", { name: "Confirm" }));
    expect(ask.getByRole("status").textContent).toMatch(/Park Draft one\?/);
    fireEvent.click(ask.getByRole("button", { name: "Yes, park it" }));
    await flush();
    expect(mocks.archiveApplication).toHaveBeenCalledExactlyOnceWith("d1");
  });
  it("shows parked cards in a Withdrawn column as Parked, with Reopen and no moves", async () => {
    mocks.reopenApplication.mockResolvedValue({ ok: false, code: "DRAFT_LIMIT_REACHED", message: "Your 5 draft places are full, so this cannot be reopened yet. Press Park this application on one of your drafts." });
    render(h(Board, { cards: [card({ id: "p1", status: "withdrawn", name: "Parked one", parked: true }), card({ id: "w1", status: "withdrawn", name: "Pulled back", appliedAt: "2026-01-01" }), card({ id: "r1", status: "reapply", name: "Next year" })] }));
    const col = screen.getByRole("region", { name: "Withdrawn" });
    expect(within(col).getByText("Parked: never sent")).toBeTruthy();
    expect(within(col).getByText("Pulled back")).toBeTruthy();
    expect(within(screen.getByRole("region", { name: "Reapply" })).getByText("Next year")).toBeTruthy();
    expect(within(col).getAllByRole("button", { name: /Reopen/ })).toHaveLength(1);
    expect(within(col).queryByRole("button", { name: /Mark as accepted|Move to/ })).toBeNull();
    fireEvent.click(within(col).getByRole("button", { name: /Reopen/ }));
    await flush();
    expect(mocks.reopenApplication).toHaveBeenCalledExactlyOnceWith("p1");
    expect(screen.getByRole("alert").textContent).toMatch(/draft places are full/);
  });
  it("after a board decision it prompts for the details", async () => {
    mocks.moveStatus.mockResolvedValue({ ok: true, data: {} });
    const { rerender } = render(h(Board, { cards: [card({ id: "i1", status: "interview", name: "Talk Co" })] }));
    fireEvent.click(screen.getByRole("button", { name: "Mark as accepted" }));
    fireEvent.click(within(screen.getByRole("group", { name: "Confirm" })).getByRole("button", { name: "Yes" }));
    await flush();
    rerender(h(Board, { cards: [card({ id: "i1", status: "accepted", name: "Talk Co" })] }));
    const link = screen.getByRole("link", { name: /Add the date, reason and event date/ });
    expect(link.getAttribute("href")).toBe("/find/applications/i1#outcome");
  });
  it("the list shows Parked with Reopen", () => {
    render(h(ApplicationsList, { cards: [card({ id: "p1", status: "withdrawn", name: "Parked one", parked: true }), card({ id: "w1", status: "withdrawn", name: "Pulled back", appliedAt: "2026-01-01" })] }));
    const items = screen.getAllByRole("listitem");
    expect(within(items[0]).getByText("Parked")).toBeTruthy(); expect(within(items[0]).getByRole("button", { name: /Reopen/ })).toBeTruthy();
    expect(within(items[1]).getByText("Withdrawn")).toBeTruthy(); expect(within(items[1]).queryByRole("button", { name: /Reopen/ })).toBeNull();
  });
});

describe("Application detail", () => {
  const fields: FormField[] = [{ key: "bio", label: "Bio", required: true }];
  const base: AppDetail = {
    id: "a1", status: "drafting", answers: { bio: "Nurse." }, answer_sources: { bio: "user" }, ai_originals: {}, research_answers: { theme_in_own_words: "", past_talk_watched: "", why_this_audience: "" },
    readiness: null, readiness_passed: false, applied_at: null, follow_up_at: null, follow_up_sent_at: null, follow_up_draft: null, decision_date: null, no_enquiries: false,
    outcome: null, outcome_at: null, outcome_reason: null, event_date: null, notes: null, authorship: null, counts_toward_100: false, stale: false, feedback_requested_at: null,
  };
  const ev: AppEvent = { id: "e1", name: "TEDxPune", city: "Pune", country_code: "IN", theme: null, form_url: null, application_deadline: null, ai_policy: "allowed", ai_policy_snippet: null, talk_length_target: null, local_connection_required: null, pitch_video_required: null, expired: false };
  const view = (a: Partial<AppDetail> = {}) => h(ApplicationDetail, { app: { ...base, ...a }, ev, fields, hasPack: true, tailoredLeft: 3, hasMemberAccess: true });

  it("P2-M1: Park this application asks first, then parks; a parked one shows Reopen and no submitted checkbox", async () => {
    mocks.archiveApplication.mockResolvedValue({ ok: true });
    const { unmount } = render(view());
    fireEvent.click(screen.getByRole("button", { name: "Park this application" }));
    expect(mocks.archiveApplication).not.toHaveBeenCalled();
    fireEvent.click(within(screen.getByRole("group", { name: "Confirm" })).getByRole("button", { name: "Yes, park it" }));
    await flush();
    expect(mocks.archiveApplication).toHaveBeenCalledExactlyOnceWith("a1");
    unmount();
    render(view({ status: "withdrawn" }));
    expect(screen.getAllByText("Parked").length).toBeGreaterThan(0);
    expect(screen.getByRole("button", { name: "Reopen this application" })).toBeTruthy();
    expect(screen.queryByRole("checkbox", { name: "I submitted the organizer form" })).toBeNull();
    expect(screen.queryByRole("button", { name: "Park this application" })).toBeNull();
    expect(screen.getByText(/there is no outcome/)).toBeTruthy();
  });
  it("P2-M1: a first answer refused at the draft limit points at Park and the typed text stays", async () => {
    mocks.saveAnswer.mockResolvedValue({ ok: false, code: "DRAFT_LIMIT_REACHED", message: "Your 5 draft places are full. Press Park this application on one of your other drafts, then save this answer again. What you typed is still on this page." });
    render(view({ status: "planned", answers: {} }));
    const box = screen.getByLabelText("Bio") as HTMLTextAreaElement;
    fireEvent.change(box, { target: { value: "Words I typed" } }); fireEvent.blur(box);
    await flush();
    expect(screen.getByRole("alert").textContent).toMatch(/Park this application/);
    expect(within(screen.getByRole("alert")).getByRole("link", { name: "Open my applications" }).getAttribute("href")).toBe("/find/applications");
    expect((screen.getByLabelText("Bio") as HTMLTextAreaElement).value).toBe("Words I typed");
  });
  it("P2-M1: a reopened application is not shown as passed", () => {
    render(view({ status: "drafting", readiness_passed: false, readiness: { scores: [1, 4, 8].map((criterion) => ({ criterion, level: 4 as const, reason: "ok" })), gate_passed: true, organizer_eyes: "", linter: { blocking: false, flags: [] }, rewrites: [] } }));
    expect(screen.queryByText("passes")).toBeNull(); expect(screen.getByText("check again")).toBeTruthy();
    expect(screen.queryByRole("button", { name: "Move to Ready" })).toBeNull();
  });
  it("P2-L5: the outcome form starts with nothing selected and cannot be sent until one is chosen", async () => {
    mocks.logOutcome.mockResolvedValue({ ok: true, data: {} });
    render(view({ status: "applied", applied_at: "2026-01-01" }));
    fireEvent.click(screen.getByRole("button", { name: "Log an outcome" }));
    const select = screen.getByRole("combobox", { name: "What happened" }) as HTMLSelectElement;
    expect(select.value).toBe("");
    expect((screen.getByRole("button", { name: "Log outcome" }) as HTMLButtonElement).disabled).toBe(true);
    expect(screen.queryByLabelText(/Event date \(the date of your talk\)/)).toBeNull();
    fireEvent.change(select, { target: { value: "accepted" } });
    expect(screen.getByLabelText(/Event date \(the date of your talk\)/)).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: "Log outcome" }));
    await flush();
    expect(mocks.logOutcome).toHaveBeenCalledTimes(1);
    expect(mocks.logOutcome.mock.calls[0][1]).toBe("accepted");
  });
  it("P2-L5: Change outcome opens the form prefilled with the saved details", () => {
    render(view({ status: "declined", applied_at: "2026-01-01", outcome: "declined", outcome_at: "2026-02-03", outcome_reason: "Full this year", reapply_at: "2026-12-01" }));
    expect(screen.getByText(/Declined on/)).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: "Change outcome" }));
    expect((screen.getByRole("combobox", { name: "What happened" }) as HTMLSelectElement).value).toBe("declined");
    expect((screen.getByLabelText("Date") as HTMLInputElement).value).toBe("2026-02-03");
    expect((screen.getByLabelText(/Reason/) as HTMLInputElement).value).toBe("Full this year");
    expect((screen.getByRole("checkbox", { name: /re-apply/ }) as HTMLInputElement).checked).toBe(true);
    expect(screen.getByRole("option", { name: /Withdrawn: I sent it/ })).toBeTruthy();
  });
  it("P2-L5: an outcome set from the board opens the form to add the details", () => {
    render(view({ status: "accepted", applied_at: "2026-01-01", outcome: null, outcome_at: null }));
    expect(screen.getByText(/Marked as accepted from the board/)).toBeTruthy();
    expect((screen.getByRole("combobox", { name: "What happened" }) as HTMLSelectElement).value).toBe("accepted");
    expect(screen.getByLabelText(/Event date \(the date of your talk\)/)).toBeTruthy();
  });
  it("P2-M3: an accepted card always has an editable event date that says what it changes", async () => {
    mocks.updateDates.mockResolvedValue({ ok: true });
    render(view({ status: "accepted", applied_at: "2026-01-01", outcome: "accepted", outcome_at: "2026-02-01", event_date: null }));
    const date = screen.getByLabelText("Date of your talk (event date)") as HTMLInputElement;
    expect(screen.getByText(/Add the event date so Today can count down/)).toBeTruthy();
    fireEvent.change(date, { target: { value: "2026-09-12" } }); fireEvent.blur(date);
    await flush();
    expect(mocks.updateDates).toHaveBeenCalledExactlyOnceWith("a1", { eventDate: "2026-09-12" });
    expect(mocks.refresh).toHaveBeenCalled();
  });
  it("P2-L8: typing saves after a pause with the confirmed value, and the page asks before it is left", async () => {
    vi.useFakeTimers();
    mocks.saveAnswer.mockResolvedValue({ ok: true, data: { yourWords: 100 } });
    render(view());
    const box = screen.getByLabelText("Bio") as HTMLTextAreaElement;
    fireEvent.change(box, { target: { value: "Nurse. Ten years." } });
    const leave = new Event("beforeunload", { cancelable: true }); window.dispatchEvent(leave);
    expect(leave.defaultPrevented).toBe(true);
    expect(mocks.saveAnswer).not.toHaveBeenCalled();
    await act(async () => { await vi.advanceTimersByTimeAsync(1600); });
    expect(mocks.saveAnswer).toHaveBeenCalledExactlyOnceWith("a1", "bio", "Nurse. Ten years.", "Nurse.");
    const after = new Event("beforeunload", { cancelable: true }); window.dispatchEvent(after);
    expect(after.defaultPrevented).toBe(false);
    expect(screen.getAllByText("✓ Saved").length).toBeGreaterThan(0);
  });
  it("P2-L8: text typed while a save is on its way goes next, after the first one confirms", async () => {
    vi.useFakeTimers();
    let release!: (v: unknown) => void;
    mocks.saveAnswer.mockImplementationOnce(() => new Promise((res) => { release = res; })).mockResolvedValue({ ok: true, data: { yourWords: 100 } });
    render(view());
    const box = screen.getByLabelText("Bio") as HTMLTextAreaElement;
    fireEvent.change(box, { target: { value: "Nurse. A" } }); fireEvent.blur(box);
    await act(async () => { await Promise.resolve(); });
    fireEvent.change(box, { target: { value: "Nurse. A B" } }); fireEvent.blur(box);
    await act(async () => { await vi.advanceTimersByTimeAsync(2000); });
    expect(mocks.saveAnswer).toHaveBeenCalledTimes(1);
    await act(async () => { release({ ok: true, data: { yourWords: 100 } }); await vi.advanceTimersByTimeAsync(10); });
    expect(mocks.saveAnswer.mock.calls.map((c) => [c[2], c[3]])).toEqual([["Nurse. A", "Nurse."], ["Nurse. A B", "Nurse. A"]]);
  });
  it("P2-L8: research notes and notes autosave too", async () => {
    vi.useFakeTimers();
    mocks.saveResearch.mockResolvedValue({ ok: true, data: { complete: false } }); mocks.updateDates.mockResolvedValue({ ok: true });
    render(view());
    fireEvent.change(screen.getByLabelText(/The event's theme, in your own words/), { target: { value: "They want practical ideas." } });
    fireEvent.change(screen.getByLabelText("Notes"), { target: { value: "Call back in May" } });
    await act(async () => { await vi.advanceTimersByTimeAsync(1600); });
    expect(mocks.saveResearch).toHaveBeenCalledExactlyOnceWith("a1", { theme_in_own_words: "They want practical ideas." });
    expect(mocks.updateDates).toHaveBeenCalledExactlyOnceWith("a1", { notes: "Call back in May" });
  });
  it("P2-L8: leaving the screen sends the text that was still waiting", async () => {
    vi.useFakeTimers();
    mocks.saveAnswer.mockResolvedValue({ ok: true, data: { yourWords: 100 } });
    const { unmount } = render(view());
    fireEvent.change(screen.getByLabelText("Bio"), { target: { value: "Last words" } });
    unmount();
    await act(async () => { await vi.advanceTimersByTimeAsync(5); });
    expect(mocks.saveAnswer).toHaveBeenCalledExactlyOnceWith("a1", "bio", "Last words", "Nurse.");
  });
});

describe("P2-L8: the pitch video kit", () => {
  const pack: PackRow = { id: "p1", version: 1, fields: { one_sentence: "One.", pitch_video_script_90s: "Idea. Why. You." }, ai_fields: {}, field_sources: {}, stale: false, pitch_kit: null, created_at: "2026-01-01" };
  it("saves itself, shows the shared saved status, and warns on leaving while unsaved", async () => {
    vi.useFakeTimers();
    mocks.savePitchKit.mockResolvedValue({ ok: true });
    render(h(PitchStudio, { pack, hasLockedIdea: true, hasSample: true, packsLeft: null }));
    fireEvent.click(screen.getByRole("checkbox", { name: "Standing, not sitting" }));
    const leave = new Event("beforeunload", { cancelable: true }); window.dispatchEvent(leave);
    expect(leave.defaultPrevented).toBe(true);
    await act(async () => { await vi.advanceTimersByTimeAsync(1600); });
    expect(mocks.savePitchKit).toHaveBeenCalledTimes(1);
    expect(mocks.savePitchKit.mock.calls[0][1]).toMatchObject({ lengthSeconds: 90, checklist: { "Standing, not sitting": true } });
    expect(screen.getByText("✓ Saved")).toBeTruthy();
    const after = new Event("beforeunload", { cancelable: true }); window.dispatchEvent(after); expect(after.defaultPrevented).toBe(false);
  });
  it("the Save kit button saves at once and says Saved", async () => {
    mocks.savePitchKit.mockResolvedValue({ ok: true });
    render(h(PitchStudio, { pack, hasLockedIdea: true, hasSample: true, packsLeft: null }));
    fireEvent.click(screen.getByRole("button", { name: "120 s" }));
    fireEvent.click(screen.getByRole("button", { name: "Save kit" }));
    await flush();
    expect(mocks.savePitchKit).toHaveBeenCalledTimes(1);
    expect(mocks.savePitchKit.mock.calls[0][1].lengthSeconds).toBe(120);
    expect(screen.getByText("✓ Saved")).toBeTruthy();
  });
  it("a refused save is shown, not hidden", async () => {
    mocks.savePitchKit.mockResolvedValue({ ok: false, message: "Could not save." });
    render(h(PitchStudio, { pack, hasLockedIdea: true, hasSample: true, packsLeft: null }));
    fireEvent.click(screen.getByRole("button", { name: "60 s" })); fireEvent.click(screen.getByRole("button", { name: "Save kit" }));
    await flush();
    expect(screen.getByRole("alert").textContent).toMatch(/Could not save/);
  });
});

describe("P2-H1: the watch button tells the truth", () => {
  const ev: EventCardData = { id: "e1", name: "TEDxLeeds", city: "Leeds", country_code: "GB", event_date: null, event_type: "standard", theme: null, application_status: "closed", application_deadline: null, deadline_time: null, deadline_timezone: null, deadline_timezone_status: "unknown", last_verified_at: null, source: "curator", curator_verified: true, expired: false };
  const state = (watched: boolean) => ({ targeted: false, tracked: false, watched });
  const watchButton = () => screen.getByRole("button", { name: /Tell me when it opens/ });
  it("not watching: not pressed", () => {
    render(h(EventCard, { ev, match: null, state: state(false), showDeadline: true, emails: { remindersOn: true, memberAccess: true } }));
    expect(watchButton().getAttribute("aria-pressed")).toBe("false"); expect(screen.queryByText(/We will email you/)).toBeNull();
  });
  it("watching with reminder emails on: pressed, and the promise is the one the job keeps", () => {
    render(h(EventCard, { ev, match: null, state: state(true), showDeadline: true, emails: { remindersOn: true, memberAccess: true } }));
    expect(watchButton().getAttribute("aria-pressed")).toBe("true");
    expect(screen.getByText(/We will email you once when it opens/)).toBeTruthy();
  });
  it("watching with reminder emails off: says no email will be sent and links to the switch", () => {
    render(h(EventCard, { ev, match: null, state: state(true), showDeadline: true, emails: { remindersOn: false, memberAccess: true } }));
    expect(screen.queryByText(/We will email you/)).toBeNull();
    expect(screen.getByText(/reminder emails are off, so no email will be sent/)).toBeTruthy();
    expect(screen.getByRole("link", { name: "Turn reminder emails on" }).getAttribute("href")).toBe("/find/events#reminder-emails");
  });
  it("watching without member access: says emails come with membership", () => {
    render(h(EventCard, { ev, match: null, state: state(true), showDeadline: false, emails: { remindersOn: true, memberAccess: false } }));
    expect(screen.queryByText(/We will email you/)).toBeNull(); expect(screen.getByText(/come with membership/)).toBeTruthy();
  });
  it("pressing again turns it off, and a failure is shown", async () => {
    mocks.watchEvent.mockResolvedValue({ ok: false, code: "SAVE_FAILED", message: "Could not turn this off. Try again." });
    render(h(EventCard, { ev, match: null, state: state(true), showDeadline: true, emails: { remindersOn: true, memberAccess: true } }));
    fireEvent.click(watchButton());
    await flush();
    expect(mocks.watchEvent).toHaveBeenCalledExactlyOnceWith("e1", false);
    expect(screen.getByRole("alert").textContent).toMatch(/Could not turn this off/);
  });
});

describe("P2-L9: Not open yet", () => {
  const mk = (i: number): EventCardData => ({ id: `w${i}`, name: `Event ${i}`, city: "X", country_code: "GB", event_date: null, event_type: "standard", theme: null, application_status: "closed", application_deadline: null, deadline_time: null, deadline_timezone: null, deadline_timezone_status: "unknown", last_verified_at: null, source: "curator", curator_verified: true, expired: false });
  const finder = () => {
    const watch = Array.from({ length: 212 }, (_, i) => mk(i));
    mocks.loadFinder.mockResolvedValue({ events: watch, matches: new Map(), state: new Map(watch.map((e) => [e.id, { targeted: false, tracked: false, watched: false }])), apply: [], watch: watch.map((e) => ({ eventId: e.id, bucket: "watch", score: 0, parts: {}, why: [], caution: null, daysToDeadline: null, distanceKm: null })), idea: null, hasMemberAccess: true, profile: {} });
  };
  it("says showing 40 of 212 and Show all keeps the filters", async () => {
    finder();
    render(await EventsPage({ searchParams: Promise.resolve({ country: "GB", q: "salon" }) }));
    const status = screen.getByText(/Showing 40 of 212/);
    const link = within(status.parentElement as HTMLElement).getByRole("link", { name: "Show all 212" });
    expect(link.getAttribute("href")).toBe("/find/events?country=GB&q=salon&all=1#not-open-yet");
    expect(screen.getAllByRole("link", { name: /^Event \d+$/ })).toHaveLength(40);
  });
  it("with all=1 shows every event and a way back", async () => {
    finder();
    render(await EventsPage({ searchParams: Promise.resolve({ country: "GB", all: "1" }) }));
    expect(screen.getByText(/Showing all 212/)).toBeTruthy();
    expect(screen.getAllByRole("link", { name: /^Event \d+$/ })).toHaveLength(212);
    expect(screen.getByRole("link", { name: "Show the first 40 only" }).getAttribute("href")).toBe("/find/events?country=GB#not-open-yet");
  });
  it("the reminder switch is on the page and changes the setting", async () => {
    finder(); mocks.setReminderEmails.mockResolvedValue({ ok: true });
    render(await EventsPage({ searchParams: Promise.resolve({}) }));
    const box = screen.getByRole("checkbox", { name: /Send me reminder emails/ }) as HTMLInputElement;
    expect(box.checked).toBe(true);
    fireEvent.click(box); await flush();
    expect(mocks.setReminderEmails).toHaveBeenCalledExactlyOnceWith(false);
  });
});

describe("P2-M3: Date of your talk on the Journey", () => {
  it("shows an editable date and saves it through the action", async () => {
    mocks.setTalkEventDate.mockResolvedValue({ ok: true });
    render(h(TalkEventDate, { talkId: "t1", date: null }));
    expect((screen.getByRole("button", { name: "Save the date" }) as HTMLButtonElement).disabled).toBe(true);
    fireEvent.change(screen.getByLabelText("Date of your talk"), { target: { value: "2026-09-12" } });
    fireEvent.click(screen.getByRole("button", { name: "Save the date" }));
    await flush();
    expect(mocks.setTalkEventDate).toHaveBeenCalledExactlyOnceWith("t1", "2026-09-12");
    expect(screen.getByText("✓ Saved")).toBeTruthy(); expect(mocks.refresh).toHaveBeenCalled();
  });
  it("shows a refusal", async () => {
    mocks.setTalkEventDate.mockResolvedValue({ ok: false, code: "INVALID", message: "That is not a real date. Pick the day from the calendar." });
    render(h(TalkEventDate, { talkId: "t1", date: "2026-09-12" }));
    fireEvent.change(screen.getByLabelText("Date of your talk"), { target: { value: "2026-10-01" } });
    fireEvent.click(screen.getByRole("button", { name: "Save the date" })); await flush();
    expect(screen.getByRole("alert").textContent).toMatch(/not a real date/);
  });
});
