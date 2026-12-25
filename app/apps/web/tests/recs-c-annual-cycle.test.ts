// @vitest-environment jsdom
import React from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { act, cleanup, fireEvent, render, screen } from "@testing-library/react";

// Astra Phase 2, Priority 3: the annual cycle. One event, a declined application from last year, a saved event kept, a
// watch already set, and the organizer's call open again this year. Every way into the new application must offer a
// fresh start (not "Open") and must leave last year's record, the saved event and the watch as they were.

const mocks = vi.hoisted(() => ({ member: null as any, admin: null as any, refresh: vi.fn(), sent: [] as any[], log: new Set<string>() }));
vi.mock("next/link", async () => (await import("./helpers/tour-mocks")).createNextLinkMock());
vi.mock("next/navigation", () => ({ useRouter: () => ({ refresh: mocks.refresh, push: vi.fn(), replace: vi.fn() }), redirect: vi.fn(), notFound: () => { throw new Error("NOT_FOUND"); } }));
vi.mock("next/cache", () => ({ revalidatePath: vi.fn() }));
vi.mock("@/lib/analytics/server", () => ({ trackLater: vi.fn() }));
vi.mock("@/lib/errors/report", () => ({ reportError: vi.fn() }));
vi.mock("@/lib/talks", () => ({ currentTalk: async () => ({ id: "t1" }) }));
vi.mock("@/lib/supabase/server", () => ({ currentUser: async () => ({ id: "u1" }), supabaseServer: async () => mocks.member.client }));
vi.mock("@/lib/supabase/admin", () => ({ supabaseAdmin: () => mocks.admin.client }));
vi.mock("@/lib/security/cron", () => ({ cronAuthorized: () => true }));
vi.mock("@/lib/email/recipient", () => ({ memberEmail: async () => "ada@example.org" }));
vi.mock("@/lib/email/notify", () => ({ notifyMember: async () => ({ sent: false }), notifyReviewReady: async () => ({ sent: false }) }));
vi.mock("@/lib/email/send", async (load) => ({ ...(await load<typeof import("@/lib/email/send")>()), sendMail: async (_db: unknown, m: any) => { mocks.sent.push(m); return { ok: true }; } }));

import { EventCard } from "@/components/events/EventCard";
import { ApplicationsList } from "@/components/pipeline/ApplicationsList";
import type { BoardCard } from "@/components/pipeline/Board";
import { loadFinder } from "@/lib/catalogue/load";
import EventDetailPage from "@/app/(app)/find/events/[eventId]/page";
import TargetsPage from "@/app/(app)/find/targets/page";
import { trackEvent } from "@/app/(app)/find/events/actions";
import { GET as runReminders } from "@/app/api/cron/reminders/route";
import { fakeDb } from "./helpers/recs-c-fakedb";

const h = React.createElement;
const evRow = { id: "e1", name: "TEDxRecurring", city: "Pune", region: null, country_code: "IN", venue: null, lat: null, lng: null, event_type: "standard", event_date: "2027-02-20", theme: null, theme_history: [], application_status: "open", application_deadline: "2026-11-15", deadline_time: null, deadline_timezone: null, deadline_timezone_status: "unknown", status_label: null, local_connection_required: null, pitch_video_required: null, talk_length_target: null, last_verified_at: "2026-09-01", source: "curator", curator_verified: true, expired: false, ai_policy: "allowed", form_fields: [] };
const lastYear = { id: "old", user_id: "u1", talk_id: "t1", event_id: "e1", status: "declined", cycle_year: 2025, created_at: "2025-09-01T10:00:00Z", applied_at: "2025-09-15" };

function seed(now: string, apps = [lastYear]) {
  vi.setSystemTime(new Date(now));
  const db = fakeDb("u1"); mocks.member = db; mocks.admin = fakeDb("cron");
  db.rows("catalogue_events").push({ ...evRow });
  db.rows("applications").push(...apps.map((a) => ({ ...a })));
  db.rows("target_list").push({ user_id: "u1", event_id: "e1", talk_id: "t1", priority: 1, note: "my favourite", created_at: "2025-08-01T00:00:00Z", events: { id: "e1", name: "TEDxRecurring", city: "Pune", country_code: "IN", event_date: "2027-02-20", application_status: "open", application_deadline: "2026-11-15", expired: false } });
  db.rows("event_watches").push({ id: "w1", user_id: "u1", event_id: "e1" });
  db.rpcResults.has_full_catalogue_access = true; db.rpcResults.has_member_access = true; db.rpcResults.is_spark_free = false; db.rpcResults.trial_limit_check = true;
  db.rpcResults.finder_event_by_id = (a: any) => (a.p_event === "e1" ? { ...evRow } : null);
  return db;
}
const startFromCard = async () => { await act(async () => { fireEvent.click(screen.getByRole("button", { name: "Start application" })); }); };
const links = () => screen.getAllByRole("link").map((a) => [a.textContent, a.getAttribute("href")]);

beforeEach(() => { vi.useFakeTimers({ toFake: ["Date"] }); vi.stubGlobal("React", React); mocks.refresh.mockReset(); mocks.sent = []; mocks.log = new Set(); });
afterEach(() => { cleanup(); vi.useRealTimers(); vi.unstubAllGlobals(); });

describe("a declined application from last year does not block this year's", () => {
  it("Finder: the card offers Start application and a link to the 2025 record, and starting it leaves everything else alone", async () => {
    const db = seed("2026-09-10T12:00:00Z");
    const data = await loadFinder("u1", "t1", {}, new Date("2026-09-10T12:00:00Z"));
    const state = data.state.get("e1")!;
    expect(state).toMatchObject({ targeted: true, watched: true, tracked: false, applicationId: null, earlier: [{ id: "old", label: "Earlier: 2025, declined" }] });
    render(h(EventCard, { ev: data.events[0], match: null, state, showDeadline: true }));
    expect(links().some(([t, href]) => t === "Earlier: 2025, declined" && href === "/find/applications/old")).toBe(true);
    expect(screen.queryByText(/Application started/)).toBeNull();
    await startFromCard();
    const apps = db.store.applications;
    expect(apps).toHaveLength(2);
    expect(apps.find((a: any) => a.id === "old")).toMatchObject({ status: "declined", cycle_year: 2025 });
    expect(apps.find((a: any) => a.id !== "old")).toMatchObject({ status: "planned", cycle_year: 2026, event_id: "e1", talk_id: "t1" });
    expect(db.store.target_list).toHaveLength(1);
    expect(db.store.target_list[0].note).toBe("my favourite");
    expect(db.store.event_watches).toEqual([expect.objectContaining({ id: "w1" })]);
  });

  it("Event page: shows Start application with the earlier record linked, then Open once this year's exists", async () => {
    const db = seed("2026-09-10T12:00:00Z");
    render(await EventDetailPage({ params: Promise.resolve({ eventId: "e1" }) }));
    expect(screen.getByRole("button", { name: "Start application" })).toBeTruthy();
    expect(links().some(([t]) => t === "Earlier: 2025, declined")).toBe(true);
    await startFromCard();
    const fresh = db.store.applications.find((a: any) => a.id !== "old")!;
    cleanup();
    render(await EventDetailPage({ params: Promise.resolve({ eventId: "e1" }) }));
    expect(screen.queryByRole("button", { name: "Start application" })).toBeNull();
    expect(links()).toContainEqual(["Application started: open it", `/find/applications/${fresh.id}`]);
    expect(links().some(([t]) => t === "Earlier: 2025, declined")).toBe(true);
  });

  it("Saved events: the retained saved event offers Start application, keeps its note, and then offers Open", async () => {
    const db = seed("2026-09-10T12:00:00Z");
    render(await TargetsPage());
    expect(screen.getByRole("button", { name: "Start application" })).toBeTruthy();
    expect((screen.getByLabelText("Note for TEDxRecurring") as HTMLInputElement).value).toBe("my favourite");
    expect(links().some(([t]) => t === "Earlier: 2025, declined")).toBe(true);
    await startFromCard();
    cleanup();
    render(await TargetsPage());
    expect(screen.queryByRole("button", { name: "Start application" })).toBeNull();
    const fresh = db.store.applications.find((a: any) => a.id !== "old")!;
    expect(links()).toContainEqual(["Open the application", `/find/applications/${fresh.id}`]);
  });

  it("Applications list: a declined or reapply card links back to the event, where the new application starts", () => {
    const card = (id: string, status: BoardCard["status"]): BoardCard => ({ id, status, name: "TEDxRecurring", city: "Pune", deadline: null, appliedAt: "2025-09-15", followUpAt: null, followUpSent: false, outcomeAt: null, eventDate: null, readinessLevel: null, readinessPassed: false, counts: false, stale: false, expired: false, eventId: "e1" });
    render(h(ApplicationsList, { cards: [card("old", "declined"), card("old2", "reapply"), card("live", "drafting")] }));
    const again = screen.getAllByRole("link", { name: /Look at this event again/ });
    expect(again.map((a) => a.getAttribute("href"))).toEqual(["/find/events/e1", "/find/events/e1"]);
  });

  it("a second press, or a second tab, opens this year's application instead of making another", async () => {
    const db = seed("2026-09-10T12:00:00Z");
    const first = await trackEvent("e1"); const second = await trackEvent("e1");
    if (!first.ok || !second.ok) throw new Error("expected both presses to succeed");
    expect(first.data!.applicationId).toBe(second.data!.applicationId);
    expect(db.store.applications).toHaveLength(2);
  });
});

describe("an application that is still going carries into early next year", () => {
  it("an interview from last November is the current application in January, so no second one is started", async () => {
    const live = { ...lastYear, id: "live", status: "interview", created_at: "2025-11-01T10:00:00Z", applied_at: "2025-11-05" };
    const db = seed("2026-01-20T12:00:00Z", [live]);
    const data = await loadFinder("u1", "t1", {}, new Date("2026-01-20T12:00:00Z"));
    expect(data.state.get("e1")).toMatchObject({ tracked: true, applicationId: "live" });
    const r = await trackEvent("e1");
    if (!r.ok) throw new Error("expected the current application to open");
    expect(r.data!.applicationId).toBe("live");
    expect(db.store.applications).toHaveLength(1);
  });
});

describe("the existing watch is told about the reopened call, once per opening", () => {
  it("the same watch hears about next year's opening, and a repeated run sends nothing", async () => {
    seed("2026-09-10T12:00:00Z");
    const admin = mocks.admin;
    admin.rpcResults.claim_member_reminder = (a: any) => !mocks.log.has(`${a.p_kind}:${a.p_subject}:${a.p_due}`);
    admin.rpcResults.finish_member_reminder = (a: any) => { if (a.p_sent) mocks.log.add(`${a.p_kind}:${a.p_subject}:${a.p_due}`); return null; };
    const due = (openedOn: string) => ({ user_id: "u1", watch_id: "w1", event_id: "e1", event_name: "TEDxRecurring", deadline: "2026-11-15", opened_on: openedOn });
    const run = async () => { mocks.sent = []; await runReminders(new Request("https://example.org/api/cron/reminders")); return mocks.sent.filter((m: any) => m.kind === "event_open_reminder").length; };
    admin.rpcResults.event_open_alerts_due = [due("2025-09-01")];
    expect(await run()).toBe(1);
    expect(await run()).toBe(0);
    admin.rpcResults.event_open_alerts_due = [due("2026-09-01")];
    expect(await run()).toBe(1);
    expect(await run()).toBe(0);
  });
});
