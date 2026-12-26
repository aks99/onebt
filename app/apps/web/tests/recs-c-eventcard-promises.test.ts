// @vitest-environment jsdom
import React from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { act, cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";

// Fable Phase 2, Priority 1: every promise on an event card is followed to the row it writes. Each test presses the real
// button in jsdom, runs the real server action against an in-memory database and reads the row. For the watch it also
// runs the daily reminder job and checks the email that would go out. (The SQL that decides who is due is tested elsewhere.)

const mocks = vi.hoisted(() => ({
  member: null as any, admin: null as any, refresh: vi.fn(),
  sent: [] as { to: string; subject: string; text: string; kind: string; userId: string }[], log: new Set<string>(),
}));
vi.mock("next/link", async () => (await import("./helpers/tour-mocks")).createNextLinkMock());
vi.mock("next/navigation", () => ({ useRouter: () => ({ refresh: mocks.refresh, push: vi.fn(), replace: vi.fn() }), redirect: vi.fn() }));
vi.mock("next/cache", () => ({ revalidatePath: vi.fn() }));
vi.mock("@/lib/analytics/server", () => ({ trackLater: vi.fn() }));
vi.mock("@/lib/errors/report", () => ({ reportError: vi.fn() }));
vi.mock("@/lib/talks", () => ({ currentTalk: async () => ({ id: "t1" }) }));
vi.mock("@/lib/supabase/server", () => ({ currentUser: async () => ({ id: "u1" }), supabaseServer: async () => mocks.member.client }));
vi.mock("@/lib/supabase/admin", () => ({ supabaseAdmin: () => mocks.admin.client }));
vi.mock("@/lib/security/cron", () => ({ cronAuthorized: () => true }));
vi.mock("@/lib/email/recipient", () => ({ memberEmail: async (_db: unknown, id: string) => (id === "u1" ? "ada@example.org" : null) }));
vi.mock("@/lib/email/notify", () => ({ notifyMember: async () => ({ sent: false }), notifyReviewReady: async () => ({ sent: false }) }));
vi.mock("@/lib/email/send", async (load) => ({
  ...(await load<typeof import("@/lib/email/send")>()),
  sendMail: async (_db: unknown, m: any) => { mocks.sent.push(m); return { ok: true }; },
}));

import { EventCard, type EventCardData } from "@/components/events/EventCard";
import { GET as runReminders } from "@/app/api/cron/reminders/route";
import { fakeDb } from "./helpers/recs-c-fakedb";

const h = React.createElement;
const ev: EventCardData = { id: "e1", name: "TEDxPune", city: "Pune", country_code: "IN", event_date: "2099-03-01", event_type: "standard", theme: null, application_status: "announced", application_deadline: null, deadline_time: null, deadline_timezone: null, deadline_timezone_status: "unknown", last_verified_at: null, source: "curator", curator_verified: true, expired: false };
const openEv: EventCardData = { ...ev, application_status: "open", application_deadline: "2099-01-15" };
const idle = { targeted: false, tracked: false, watched: false };
const card = (props: Partial<React.ComponentProps<typeof EventCard>> = {}) => render(h(EventCard, { ev, match: null, state: idle, showDeadline: true, emails: { remindersOn: true, memberAccess: true }, ...props }));
const press = async (name: RegExp | string) => { await act(async () => { fireEvent.click(screen.getByRole("button", { name })); }); };

beforeEach(() => {
  vi.stubGlobal("React", React);
  mocks.member = fakeDb("u1"); mocks.admin = fakeDb("cron"); mocks.refresh.mockReset(); mocks.sent = []; mocks.log = new Set();
  mocks.member.rpcResults.trial_limit_check = true;
  mocks.member.rpcResults.finder_event_by_id = (a: any) => (a.p_event === "e1" ? { application_status: "open", event_date: "2099-03-01", expired: false } : null);
});
afterEach(() => { cleanup(); vi.unstubAllGlobals(); });

describe("Save for later", () => {
  it("writes one Saved events row for this member, this event and this talk, and removing it deletes that row", async () => {
    card();
    await press("Save for later");
    expect(mocks.member.store.target_list).toEqual([expect.objectContaining({ user_id: "u1", event_id: "e1", talk_id: "t1", priority: 2 })]);
    expect(mocks.refresh).toHaveBeenCalled();
    cleanup();
    card({ state: { ...idle, targeted: true } });
    await press("Saved. Remove?");
    expect(mocks.member.store.target_list).toEqual([]);
  });
  it("saving twice keeps one row, and a failed write shows a boxed error and keeps nothing", async () => {
    card(); await press("Save for later"); await press("Save for later");
    expect(mocks.member.store.target_list).toHaveLength(1);
    mocks.member.store.target_list.length = 0; mocks.member.failures["target_list:upsert"] = "boom";
    await press("Save for later");
    expect((await screen.findByRole("alert")).textContent).toContain("Could not save. Try again.");
    expect(mocks.member.store.target_list).toEqual([]);
  });
});

describe("Start application", () => {
  it("creates a planned application for this talk and event, and also keeps the event saved", async () => {
    card({ ev: openEv });
    await press("Start application");
    expect(mocks.member.store.applications).toEqual([expect.objectContaining({ user_id: "u1", talk_id: "t1", event_id: "e1", status: "planned", event_date: "2099-03-01" })]);
    expect(mocks.member.store.target_list).toEqual([expect.objectContaining({ event_id: "e1", talk_id: "t1" })]);
  });
  it("is not offered for an event that takes no applications", () => {
    card({ ev: { ...ev, application_status: "invitation_only" } });
    expect(screen.queryByRole("button", { name: "Start application" })).toBeNull();
  });
  it("an event that closed after the page loaded is refused with a reason and no row", async () => {
    mocks.member.rpcResults.finder_event_by_id = { application_status: "closed", event_date: "2099-03-01", expired: false };
    card({ ev: openEv });
    await press("Start application");
    expect((await screen.findByRole("alert")).textContent).toContain("does not take applications");
    expect(mocks.member.store.applications ?? []).toEqual([]);
  });
});

describe("Start application on the free plan's one record", () => {
  it("asks first, names the one record, and writes nothing until the member says yes", async () => {
    card({ ev: openEv, freeRecordLeft: true });
    await press("Start application");
    const ask = screen.getByRole("group", { name: "Confirm" });
    expect((ask).textContent).toContain("The free plan includes one application record, and starting TEDxPune uses it.");
    expect(mocks.member.store.applications ?? []).toEqual([]);
    await act(async () => { fireEvent.click(within(ask).getByRole("button", { name: "Not now" })); });
    expect(screen.queryByRole("group", { name: "Confirm" })).toBeNull();
    expect(mocks.member.store.applications ?? []).toEqual([]);
    await press("Start application");
    await act(async () => { fireEvent.click(within(screen.getByRole("group", { name: "Confirm" })).getByRole("button", { name: "Yes, start it" })); });
    await waitFor(() => expect(mocks.member.store.applications).toEqual([expect.objectContaining({ event_id: "e1", status: "planned" })]));
  });
  it("a paid member, or a free member in the trial, is not asked", async () => {
    card({ ev: openEv, freeRecordLeft: false });
    await press("Start application");
    expect(screen.queryByRole("group", { name: "Confirm" })).toBeNull();
    expect(mocks.member.store.applications).toHaveLength(1);
  });
  it("a free member whose record is already used is told why, and no second record is written", async () => {
    mocks.member.rpcResults.trial_limit_check = (a: any) => a.p_kind !== "application";
    card({ ev: openEv });
    await press("Start application");
    // The limit arrives as the upgrade prompt, which carries the server's sentence.
    expect(await screen.findByText(/Your Spark plan includes one application record/)).toBeTruthy();
    expect(mocks.member.store.applications ?? []).toEqual([]);
  });
});

describe("Tell me when it opens", () => {
  it("stores a watch, and the next daily run emails this member once when the call opens", async () => {
    card();
    await press("Tell me when it opens");
    expect(mocks.member.store.event_watches).toEqual([expect.objectContaining({ id: expect.any(String), user_id: "u1", event_id: "e1" })]);

    // The call opens. The database (event_open_alerts_due) lists the watch; the job claims it, sends and records it.
    const watch = mocks.member.store.event_watches[0];
    const dueRow = { user_id: "u1", watch_id: watch.id, event_id: "e1", event_name: "TEDxPune", deadline: "2099-01-15", opened_on: "2098-12-01" };
    mocks.admin.rpcResults.event_open_alerts_due = [dueRow];
    mocks.admin.rpcResults.claim_member_reminder = (a: any) => { const k = `${a.p_kind}:${a.p_subject}:${a.p_due}`; if (mocks.log.has(k)) return false; return true; };
    mocks.admin.rpcResults.finish_member_reminder = (a: any) => { if (a.p_sent) mocks.log.add(`${a.p_kind}:${a.p_subject}:${a.p_due}`); return null; };
    const res = await runReminders(new Request("https://example.org/api/cron/reminders"));
    expect(res.status).toBe(200);
    expect(await res.json()).toMatchObject({ eventOpen: { due: 1, sent: 1, failed: 0, noAddress: 0 } });
    const mail = mocks.sent.filter((m) => m.kind === "event_open_reminder");
    expect(mail).toHaveLength(1);
    expect(mail[0]).toMatchObject({ to: "ada@example.org", userId: "u1", subject: "TEDxPune: applications are open" });
    expect(mail[0].text).toContain("/find/events/e1");

    // A second run for the same opening sends nothing more.
    mocks.sent = [];
    await runReminders(new Request("https://example.org/api/cron/reminders"));
    expect(mocks.sent.filter((m) => m.kind === "event_open_reminder")).toEqual([]);
  });
  it("turning it off removes the row, so no later run has a watch to list", async () => {
    mocks.member.rows("event_watches").push({ id: "w1", user_id: "u1", event_id: "e1" });
    card({ state: { ...idle, watched: true } });
    await press("✓ Tell me when it opens");
    expect(mocks.member.store.event_watches).toEqual([]);
  });
  it("says so, and stores nothing, when the write fails", async () => {
    mocks.member.failures["event_watches:upsert"] = "boom";
    card();
    await press("Tell me when it opens");
    expect((await screen.findByRole("alert")).textContent).toContain("you will not be told");
    expect(mocks.member.store.event_watches ?? []).toEqual([]);
  });
  it("a member with reminder emails off is told no email will come, instead of being promised one", () => {
    card({ state: { ...idle, watched: true }, emails: { remindersOn: false, memberAccess: true } });
    expect((screen.getByRole("status")).textContent).toContain("no email will be sent");
    expect(screen.getByRole("link", { name: "Turn reminder emails on" }).getAttribute("href")).toBe("/find/events#reminder-emails");
  });
});

describe("Report outdated", () => {
  it("sends the kind, link and note to the curators through the report function, and says thank you", async () => {
    card();
    await press("Report outdated");
    fireEvent.change(screen.getByLabelText("What is this about"), { target: { value: "tip" } });
    fireEvent.change(screen.getByLabelText("Link that shows it (optional)"), { target: { value: "https://tedxpune.example/apply" } });
    fireEvent.change(screen.getByLabelText("What did you see?"), { target: { value: "Calls open in March." } });
    await press("Send to the curators");
    expect(mocks.member.rpcCalls.filter((c: any) => c.name === "report_event")).toEqual([{ name: "report_event", args: { p_event: "e1", p_kind: "tip", p_url: "https://tedxpune.example/apply", p_note: "Calls open in March." } }]);
    expect(await screen.findByText(/Sent to the curators/)).toBeTruthy();
  });
  it("the daily limit is explained and the form stays open with what was typed", async () => {
    mocks.member.rpcResults.report_event = null;
    const original = mocks.member.client.rpc;
    mocks.member.client.rpc = (name: string, args: any) => (name === "report_event" ? Promise.resolve({ data: null, error: { message: "REPORT_RATE_LIMIT" } }) : original(name, args));
    card();
    await press("Report outdated");
    fireEvent.change(screen.getByLabelText("What did you see?"), { target: { value: "Closed." } });
    await press("Send to the curators");
    expect((await screen.findByRole("alert")).textContent).toContain("ten reports in the last 24 hours");
    expect((screen.getByLabelText("What did you see?") as HTMLTextAreaElement).value).toBe("Closed.");
  });
});
