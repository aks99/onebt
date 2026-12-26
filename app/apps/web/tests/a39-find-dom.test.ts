// @vitest-environment jsdom
import React from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { act, cleanup, fireEvent, render, screen, within } from "@testing-library/react";

// Astra 6.3 audit, group D (Find screens): A2-M9, A2-M10, A2-M11, A2-M13 to A2-M16, A2-M24, A2-M32, A2-L4.

const mocks = vi.hoisted(() => ({
  refresh: vi.fn(), saveAnswer: vi.fn(), saveResearch: vi.fn(), updateDates: vi.fn(), logOutcome: vi.fn(), markFollowUpSent: vi.fn(), draftFollowUp: vi.fn(), savePitchKit: vi.fn(),
  loadFinder: vi.fn(), tables: {} as Record<string, { data?: unknown; error?: { message: string } | null }>, user: { id: "u1" },
}));
vi.mock("next/link", async () => (await import("./helpers/tour-mocks")).createNextLinkMock());
vi.mock("next/navigation", () => ({ useRouter: () => ({ refresh: mocks.refresh, push: vi.fn(), replace: vi.fn() }), redirect: vi.fn() }));
vi.mock("@/app/(app)/find/applications/actions", () => ({
  saveAnswer: mocks.saveAnswer, saveResearch: mocks.saveResearch, updateDates: mocks.updateDates, logOutcome: mocks.logOutcome, markFollowUpSent: mocks.markFollowUpSent, draftFollowUp: mocks.draftFollowUp,
  archiveApplication: vi.fn(), reopenApplication: vi.fn(), moveStatus: vi.fn(), applyReadinessFix: vi.fn(), acceptVariantField: vi.fn(), dismissVariantField: vi.fn(), authorshipNoteFor: vi.fn(), checkReadiness: vi.fn(),
  markFeedbackRequested: vi.fn(), personalize: vi.fn(), prefillFromPack: vi.fn(),
}));
vi.mock("@/app/(app)/find/events/actions", () => ({ watchEvent: vi.fn(), setReminderEmails: vi.fn(), removeTarget: vi.fn(), saveTarget: vi.fn(), trackEvent: vi.fn(), reportEvent: vi.fn(), updateTarget: vi.fn() }));
vi.mock("@/app/(app)/find/pitch/actions", () => ({ generatePack: vi.fn(), resetPackField: vi.fn(), savePitchKit: mocks.savePitchKit, saveWritingSample: vi.fn(), updatePackField: vi.fn() }));
vi.mock("@/lib/catalogue/load", () => ({ loadFinder: mocks.loadFinder }));
vi.mock("@/lib/talks", () => ({ currentTalk: async () => ({ id: "t1" }) }));
vi.mock("@/lib/roles", () => ({ currentRole: async () => null }));
vi.mock("@/lib/phase2b-server", () => ({ cohortRows: async () => [] }));
vi.mock("@/lib/supabase/server", () => {
  const builder = (table: string) => {
    const b: any = {};
    for (const m of ["select", "eq", "order", "limit", "not", "in"]) b[m] = () => b;
    const result = () => ({ data: null, error: null, ...(mocks.tables[table] ?? {}) });
    b.maybeSingle = async () => result();
    b.then = (res: any, rej: any) => Promise.resolve(result()).then(res, rej);
    return b;
  };
  return { currentUser: async () => mocks.user, supabaseServer: async () => ({ from: builder, rpc: (name: string) => builder(`rpc:${name}`) }) };
});

import { ApplicationDetail, type AppDetail, type AppEvent } from "@/components/pipeline/ApplicationDetail";
import { PitchStudio, type PackRow } from "@/components/pipeline/PitchStudio";
import { EventCard, type EventCardData } from "@/components/events/EventCard";
import EventsPage from "@/app/(app)/find/events/page";
import PitchPage from "@/app/(app)/find/pitch/page";
import ApplicationsPage from "@/app/(app)/find/applications/page";
import TargetsPage from "@/app/(app)/find/targets/page";
import type { FormField } from "@/lib/pipeline/formMapper";

const h = React.createElement;
const flush = () => act(async () => { await Promise.resolve(); await Promise.resolve(); await Promise.resolve(); });
beforeEach(() => { vi.resetAllMocks(); mocks.tables = {}; vi.stubGlobal("React", React); });
afterEach(() => { cleanup(); vi.useRealTimers(); vi.unstubAllGlobals(); });

const fields: FormField[] = [{ key: "bio", label: "Bio", required: true }];
const base: AppDetail = {
  id: "a1", status: "drafting", answers: { bio: "Nurse." }, answer_sources: { bio: "user" }, ai_originals: {}, research_answers: { theme_in_own_words: "", past_talk_watched: "", why_this_audience: "" },
  readiness: null, readiness_passed: false, applied_at: null, follow_up_at: null, follow_up_sent_at: null, follow_up_draft: null, decision_date: null, no_enquiries: false,
  outcome: null, outcome_at: null, outcome_reason: null, event_date: null, notes: null, authorship: null, counts_toward_100: false, stale: false, feedback_requested_at: null,
};
const ev: AppEvent = { id: "e1", name: "TEDxPune", city: "Pune", country_code: "IN", theme: null, form_url: "https://form.example/x", application_deadline: null, ai_policy: "allowed", ai_policy_snippet: null, talk_length_target: null, local_connection_required: null, pitch_video_required: null, expired: false };
const view = (a: Partial<AppDetail> = {}) => h(ApplicationDetail, { app: { ...base, ...a }, ev, fields, hasPack: true, tailoredLeft: 3, hasMemberAccess: true });
const daysAgo = (n: number) => new Date(Date.now() - n * 86400000).toISOString().slice(0, 10);

describe("A2-M14 and A2-M15: the Applied on date", () => {
  it("an unsent application has no date box, only the reason", () => {
    render(view({ status: "drafting" }));
    expect(screen.queryByLabelText("Applied on")).toBeNull();
    expect(screen.getByText('Set when you tick "I submitted the organizer form"')).toBeTruthy();
  });
  it("a parked application with a stray date has no date box either", () => {
    render(view({ status: "withdrawn", applied_at: "2026-01-01", parked_at: "2026-01-02T00:00:00Z" }));
    expect(screen.queryByLabelText("Applied on")).toBeNull();
    expect(screen.getByRole("button", { name: "Reopen this application" })).toBeTruthy();
  });
  it("a sent application's date cannot be emptied: the old date comes back and the reason is shown", async () => {
    render(view({ status: "applied", applied_at: "2026-01-01" }));
    const box = screen.getByLabelText("Applied on") as HTMLInputElement;
    fireEvent.change(box, { target: { value: "" } });
    fireEvent.blur(box);
    await flush();
    expect(mocks.updateDates).not.toHaveBeenCalled();
    expect(box.value).toBe("2026-01-01");
    expect(screen.getByRole("alert").textContent).toMatch(/needs the date you sent it/);
  });
  it("a new date is saved with the member's time zone offset", async () => {
    mocks.updateDates.mockResolvedValue({ ok: true });
    render(view({ status: "applied", applied_at: "2026-01-01" }));
    const box = screen.getByLabelText("Applied on");
    fireEvent.change(box, { target: { value: "2026-01-03" } }); fireEvent.blur(box);
    await flush();
    expect(mocks.updateDates).toHaveBeenCalledWith("a1", { appliedAt: "2026-01-03" }, expect.any(Number));
  });
  it("without a sent date the follow-up says why and offers nothing", () => {
    render(view({ status: "applied", applied_at: null }));
    expect(screen.getByText("Add the date you sent it. Follow-ups open two weeks after that.")).toBeTruthy();
    expect(screen.queryByRole("button", { name: "Draft the follow-up" })).toBeNull();
  });
});

describe("A2-M16 an old follow-up shows only while it is allowed", () => {
  const draft = "Subject line\n\nHello team";
  it("allowed: the draft, Copy and I sent it", () => {
    render(view({ status: "applied", applied_at: daysAgo(30), follow_up_draft: draft }));
    expect(screen.getByText("Subject line")).toBeTruthy();
    expect(screen.getByRole("button", { name: "I sent it" })).toBeTruthy();
  });
  it("the organizer says no: the saved draft and its buttons are gone", () => {
    render(view({ status: "applied", applied_at: daysAgo(30), follow_up_draft: draft, no_enquiries: true }));
    expect(screen.queryByText("Subject line")).toBeNull();
    expect(screen.queryByRole("button", { name: "I sent it" })).toBeNull();
    expect(screen.getByText(/asked applicants not to enquire/)).toBeTruthy();
  });
  it("after an outcome the saved draft is gone too", () => {
    render(view({ status: "declined", applied_at: daysAgo(30), follow_up_draft: draft, outcome_at: daysAgo(2) }));
    expect(screen.queryByRole("button", { name: "I sent it" })).toBeNull();
  });
});

describe("A2-M9 counters and refusals on screen", () => {
  it("a research note near the limit shows a counter, and over it says it will not save", () => {
    render(view());
    const note = screen.getAllByRole("textbox")[0];
    fireEvent.change(note, { target: { value: "x".repeat(1900) } });
    expect(screen.getByText("1,900 of 2,000 characters.")).toBeTruthy();
    fireEvent.change(note, { target: { value: "x".repeat(2100) } });
    expect(screen.getByRole("alert").textContent).toMatch(/100 too many\. It will not save until you shorten it/);
    expect((note as HTMLTextAreaElement).value).toHaveLength(2100);
  });
  it("a refused save keeps the typed answer and shows the server's message", async () => {
    vi.useFakeTimers();
    mocks.saveAnswer.mockResolvedValue({ ok: false, code: "TOO_LONG", message: "This answer is too long. The limit is 20,000 characters and this has 20,001. Nothing was saved and your text is still here." });
    render(view());
    const box = screen.getByLabelText("Bio") as HTMLTextAreaElement;
    fireEvent.change(box, { target: { value: "y".repeat(20001) } });
    await act(async () => { await vi.advanceTimersByTimeAsync(1600); });
    expect(mocks.saveAnswer).toHaveBeenCalledTimes(1);
    expect(screen.getAllByRole("alert").some((a) => /The limit is 20,000 characters/.test(a.textContent ?? ""))).toBe(true);
    expect(box.value).toHaveLength(20001);
  });
});

describe("A2-M10 and A2-M11: the pitch video kit", () => {
  const pack = (id: string, kit: PackRow["pitch_kit"]): PackRow => ({ id, version: 1, fields: { one_sentence: "One.", pitch_video_script_90s: "Idea. Why. You." }, ai_fields: {}, field_sources: {}, stale: false, pitch_kit: kit, created_at: "2026-01-01" });

  it("a paused member can read the pack and has a dated resume link", async () => {
    mocks.tables = {
      pitch_packs: { data: pack("p1", {}) }, ideas: { data: { id: "i1" } },
      memberships: { data: { paused_until: new Date(Date.now() + 30 * 86400000).toISOString() } },
      "rpc:has_member_access": { data: false }, "rpc:has_paid_plan": { data: true },
    };
    render(await PitchPage());
    expect(screen.getByRole("link", { name: "Resume your plan" }).getAttribute("href")).toBe("/me/plan");
    expect(screen.getByText(/Your plan is paused until/)).toBeTruthy();
    expect(screen.queryByText(/Free plan: one draft/)).toBeNull();
    expect((screen.getByRole("button", { name: "Draft again" }) as HTMLButtonElement).disabled).toBe(true);
  });
  it.each([["access", "rpc:has_member_access"], ["plan", "rpc:has_paid_plan"], ["membership", "memberships"]])("G-6: when the %s check fails, the button waits and the page says to reload", async (_name, source) => {
    mocks.tables = { pitch_packs: { data: pack("p1", {}) }, ideas: { data: { id: "i1" } }, "rpc:has_member_access": { data: false }, "rpc:has_paid_plan": { data: false }, [source]: { data: null, error: { message: "Connection lost" } } };
    render(await PitchPage());
    expect((screen.getByRole("button", { name: "Draft again" }) as HTMLButtonElement).disabled).toBe(true);
    expect(screen.getByText(/could not check your plan just now.*Reload the page/)).toBeTruthy();
    expect(screen.queryByText(/Free plan: one draft/)).toBeNull();
    expect((screen.getByLabelText("One-sentence idea") as HTMLTextAreaElement).value).toBe("One.");   // the saved pack stays open to edit
  });
  it("G-6: a member with access is not asked to reload", async () => {
    mocks.tables = { pitch_packs: { data: pack("p1", {}) }, ideas: { data: { id: "i1" } }, "rpc:has_member_access": { data: true }, "rpc:has_paid_plan": { data: null, error: { message: "Connection lost" } } };
    render(await PitchPage());
    expect((screen.getByRole("button", { name: "Draft again" }) as HTMLButtonElement).disabled).toBe(false);
    expect(screen.queryByText(/could not check your plan/)).toBeNull();
  });
  const kit = { length_seconds: 120, checklist: { "Standing, not sitting": true }, self_review: { redo: "Slower" }, link: "https://youtu.be/abc" };
  it("a half-typed link is sent as typed, so the server can keep the stored one, and the message is shown", async () => {
    mocks.savePitchKit.mockResolvedValue({ ok: false, code: "LINK_NOT_VALID", message: "Not saved yet: paste the whole link, starting with http:// or https://. Your link from before is kept, and your other changes were saved." });
    render(h(PitchStudio, { pack: pack("p1", kit), hasLockedIdea: true, hasSample: true, packsLeft: null }));
    const link = screen.getByLabelText(/Unlisted link/) as HTMLInputElement;
    fireEvent.change(link, { target: { value: "htt" } }); fireEvent.blur(link);
    await flush();
    expect(mocks.savePitchKit.mock.calls[0][1]).toMatchObject({ linkPasted: "htt", lengthSeconds: 120 });
    expect(screen.getAllByText(/Not saved yet: paste the whole link/).length).toBeGreaterThan(0);
  });
  it("an emptied box is sent as empty, which clears the link on purpose", async () => {
    mocks.savePitchKit.mockResolvedValue({ ok: true });
    render(h(PitchStudio, { pack: pack("p1", kit), hasLockedIdea: true, hasSample: true, packsLeft: null }));
    const link = screen.getByLabelText(/Unlisted link/);
    fireEvent.change(link, { target: { value: "" } }); fireEvent.blur(link);
    await flush();
    expect(mocks.savePitchKit.mock.calls[0][1].linkPasted).toBe("");
  });
  it("after drafting again the new version shows the kit it carried", () => {
    const { rerender } = render(h(PitchStudio, { pack: pack("p1", kit), hasLockedIdea: true, hasSample: true, packsLeft: null }));
    rerender(h(PitchStudio, { pack: pack("p2", kit), hasLockedIdea: true, hasSample: true, packsLeft: null }));
    expect((screen.getByRole("checkbox", { name: "Standing, not sitting" }) as HTMLInputElement).checked).toBe(true);
    expect(screen.getByRole("button", { name: "120 s" }).getAttribute("aria-pressed")).toBe("true");
    expect((screen.getByLabelText(/Unlisted link/) as HTMLInputElement).value).toBe("https://youtu.be/abc");
    expect((screen.getByLabelText(/One thing I would redo/) as HTMLInputElement).value).toBe("Slower");
  });
});

describe("A2-M13 Start application versus Open application", () => {
  const card: EventCardData = { id: "e1", name: "TEDxLeeds", city: "Leeds", country_code: "GB", event_date: null, event_type: "standard", theme: null, application_status: "open", application_deadline: null, deadline_time: null, deadline_timezone: null, deadline_timezone_status: "unknown", last_verified_at: null, source: "curator", curator_verified: true, expired: false };
  it("an earlier year's application is a small link, and Start application is still offered", () => {
    render(h(EventCard, { ev: card, match: null, state: { targeted: false, tracked: false, watched: false, applicationId: null, earlier: [{ id: "old", label: "Earlier: 2025, declined" }] }, showDeadline: true }));
    expect(screen.getByRole("button", { name: "Start application" })).toBeTruthy();
    expect(screen.getByRole("link", { name: "Earlier: 2025, declined" }).getAttribute("href")).toBe("/find/applications/old");
  });
  it("this year's application is opened", () => {
    render(h(EventCard, { ev: card, match: null, state: { targeted: false, tracked: true, watched: false, applicationId: "cur", earlier: [] }, showDeadline: true }));
    expect(screen.queryByRole("button", { name: "Start application" })).toBeNull();
    expect(screen.getByRole("link", { name: /Application started: open it/ }).getAttribute("href")).toBe("/find/applications/cur");
  });
});

describe("A2-M24 and A2-L4: the Event Finder page", () => {
  const mk = (id: string, status: string): EventCardData => ({ id, name: `Event ${id}`, city: "X", country_code: "GB", event_date: null, event_type: "standard", theme: null, application_status: status, application_deadline: null, deadline_time: null, deadline_timezone: null, deadline_timezone_status: "unknown", last_verified_at: null, source: "curator", curator_verified: true, expired: false });
  const result = (id: string) => ({ eventId: id, bucket: "x", score: 0, parts: {}, why: [], caution: null, daysToDeadline: null, distanceKm: null });
  const finder = (applyIds: string[], watchIds: string[]) => {
    const events = [...applyIds.map((i) => mk(i, "open")), ...watchIds.map((i) => mk(i, "closed"))];
    mocks.loadFinder.mockResolvedValue({ events, matches: new Map(), state: new Map(events.map((e) => [e.id, { targeted: false, tracked: false, watched: false }])), apply: applyIds.map(result), watch: watchIds.map(result), idea: null, hasMemberAccess: true, profile: {} });
  };
  it("the headline counts what is shown, and an empty Apply list does not hide a populated second list", async () => {
    finder([], ["w1", "w2"]);
    render(await EventsPage({ searchParams: Promise.resolve({ deadline: "14" }) }));
    expect(screen.getByText(/2 events · 0 open calls/)).toBeTruthy();
    expect(screen.queryByText(/No events match these filters/)).toBeNull();
    expect(screen.getByText(/No event matching these filters is open for applications right now/)).toBeTruthy();
    expect(screen.getByRole("heading", { name: "Not open yet (2)" })).toBeTruthy();
  });
  it("both lists empty: the empty message", async () => {
    finder([], []);
    render(await EventsPage({ searchParams: Promise.resolve({ deadline: "14" }) }));
    expect(screen.getByText(/No events match these filters/)).toBeTruthy();
  });
  it("Near you keeps the other filters, and the form keeps Near you", async () => {
    finder(["a1"], []);
    const { unmount } = render(await EventsPage({ searchParams: Promise.resolve({ country: "GB", deadline: "30", slot: "14", q: "Coca-Cola" }) }));
    expect(screen.getByRole("link", { name: /Near you/ }).getAttribute("href")).toBe("/find/events?country=GB&deadline=30&slot=14&q=Coca-Cola&local=1");
    unmount();
    render(await EventsPage({ searchParams: Promise.resolve({ country: "GB", deadline: "30", local: "1" }) }));
    expect(screen.getByRole("link", { name: /Near you/ }).getAttribute("href")).toBe("/find/events?country=GB&deadline=30");
    expect((document.querySelector('form[aria-label="Filters"] input[name="local"]') as HTMLInputElement).value).toBe("1");
  });
});

describe("A2-M32 a failed read is not an empty list", () => {
  const fail = { data: null, error: { message: "down" } };
  it("Saved events: says so, offers Try again, and never shows the empty state or 0 of 50", async () => {
    mocks.tables = { target_list: fail, applications: { data: [] }, "rpc:has_member_access": { data: true } };
    render(await TargetsPage());
    expect(screen.getByText(/We could not load your saved events/)).toBeTruthy();
    expect(screen.queryByText(/Nothing saved yet/)).toBeNull();
    expect(screen.queryByText(/0 of 50 saved/)).toBeNull();
    fireEvent.click(screen.getByRole("button", { name: "Try again" }));
    expect(mocks.refresh).toHaveBeenCalled();
  });
  it("Saved events: the saved events that did load stay, with Start application hidden when applications could not be read", async () => {
    const ev = { id: "e1", name: "TEDxLeeds", city: "Leeds", country_code: "GB", event_date: null, application_status: "open", application_deadline: null, expired: false };
    mocks.tables = { target_list: { data: [{ event_id: "e1", priority: 1, note: null, created_at: "x", events: ev }] }, applications: fail, "rpc:has_member_access": { data: true } };
    render(await TargetsPage());
    expect(screen.getByText("TEDxLeeds")).toBeTruthy();
    expect(screen.getByText(/We could not load your application list/)).toBeTruthy();
    expect(screen.queryByRole("button", { name: "Start application" })).toBeNull();
  });
  it("Applications: a failed read is not the empty board", async () => {
    mocks.tables = { applications: fail, "rpc:ready_applications_detail": fail, "rpc:has_member_access": { data: true } };
    render(await ApplicationsPage({ searchParams: Promise.resolve({}) }));
    expect(screen.getByText(/We could not load your applications/)).toBeTruthy();
    expect(screen.queryByText(/Press Start application on an event to begin your first one/)).toBeNull();
    expect(screen.getByText(/Ready applications sent: not available just now/)).toBeTruthy();
    expect(screen.queryByText(/Ready applications sent: 0/)).toBeNull();
  });
  it("Applications: a real empty list still gets the empty state", async () => {
    mocks.tables = { applications: { data: [] }, "rpc:ready_applications_detail": { data: [{ sent: 4 }] }, "rpc:has_member_access": { data: true } };
    render(await ApplicationsPage({ searchParams: Promise.resolve({}) }));
    expect(screen.getByText(/Press Start application on an event to begin your first one/)).toBeTruthy();
    expect(screen.getByText(/Ready applications sent/).textContent).toContain("4");
  });
});

it("the applications board shows the pause date and resume link with an existing application", async () => {
  mocks.tables = {
    applications: { data: [{ id: "a1", status: "planned", event_name_manual: "A saved event" }] },
    "rpc:ready_applications_detail": { data: { sent: 0 } },
    "rpc:has_member_access": { data: false },
    "rpc:has_paid_plan": { data: true },
    memberships: { data: { paused_until: new Date(Date.now() + 30 * 86400000).toISOString() } },
  };
  render(await ApplicationsPage({ searchParams: Promise.resolve({}) }));
  expect(screen.getByText(/Your plan is paused until/)).toBeTruthy();
  expect(screen.getByRole("link", { name: "Resume your plan" }).getAttribute("href")).toBe("/me/plan");
  expect(screen.queryByText(/free plan keeps one application/)).toBeNull();
});
