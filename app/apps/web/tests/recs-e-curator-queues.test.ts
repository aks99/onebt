// @vitest-environment jsdom
import React from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { act, cleanup, fireEvent, render, screen, within } from "@testing-library/react";

// Curator console recommendations: claims with age, event identity and a confirmation of what changed; search and
// pages on claims and tickets; the age of a removal request; a preview before an event merge.

const mocks = vi.hoisted(() => ({ mergeEvents: vi.fn(), refresh: vi.fn() }));
vi.mock("next/navigation", () => ({ useRouter: () => ({ refresh: mocks.refresh, push: vi.fn() }) }));
vi.mock("@/app/(app)/curate/actions", () => ({ verifyEvent: vi.fn(), acceptHighConfidence: vi.fn(), acceptTags: vi.fn(), decide: vi.fn(), keepBoth: vi.fn(), mergeEvents: mocks.mergeEvents, requestRemoval: vi.fn(), resolveReport: vi.fn(), saveSheetSource: vi.fn(), suggestTags: vi.fn(), syncNow: vi.fn(), uploadCsv: vi.fn() }));
import { DedupPanel, OrganizersPanel, TicketsPanel, mergePreview, type DedupRow, type OrganizerRow } from "@/components/curate/CuratorControls";
import { ClaimsQueue, appliedSummary } from "@/components/curate/ClaimsQueue";
import { outstandingDays, waitingText } from "@/lib/catalogue/organizers";

const h = React.createElement;
const flush = () => act(async () => { for (let i = 0; i < 10; i++) await Promise.resolve(); });
beforeEach(() => { vi.resetAllMocks(); vi.stubGlobal("React", React); vi.useFakeTimers({ toFake: ["Date"] }); vi.setSystemTime(new Date("2026-12-25T12:00:00Z")); });
afterEach(() => { cleanup(); vi.unstubAllGlobals(); vi.useRealTimers(); });

const claim = (over: Record<string, unknown> = {}) => ({
  id: "c1", status: "pending", created_at: "2026-12-19T09:00:00Z", event_id: "abcdef12-0000-4000-8000-000000000000",
  events: { id: "abcdef12-0000-4000-8000-000000000000", name: "TEDxLeeds", city: "Leeds", country_code: "GB", event_date: "2027-03-14", ted_event_url: "https://www.ted.com/tedx/events/1" },
  claimant_name: "Ash", claimant_email: "ash@leeds.example", claimant_role: "Organizer",
  proposed_updates: { call_status: "open", application_deadline: "2027-01-31", notes: "We will announce speakers in March" }, ...over,
});

describe("claims queue", () => {
  const answer = (list: unknown[], total = list.length, decide?: () => Response) => {
    const f = vi.fn(async (url: string, init?: RequestInit) => init?.method === "POST" && decide ? decide() : new Response(JSON.stringify({ claims: list, total, page: 1, pageSize: 25 })));
    vi.stubGlobal("fetch", f); return f;
  };

  it("shows how long the claim has waited, which event it is, and that Notes are stored but never applied", async () => {
    answer([claim()]);
    render(h(ClaimsQueue)); await flush();
    expect(screen.getByText(/Sent .*waiting 6 days/)).toBeTruthy();
    expect(screen.getByText(/Event id abcdef12/)).toBeTruthy();
    expect(screen.getByRole("link", { name: "event page" }).getAttribute("href")).toBe("https://www.ted.com/tedx/events/1");
    expect(screen.getByText("Stored for reference. Not applied to the event when you approve.")).toBeTruthy();
    // Only the Notes row carries the warning.
    expect(screen.getAllByText(/Not applied to the event/)).toHaveLength(1);
  });

  it("after approval says what the live event now has, that it shows as checked, and that notes were not applied", async () => {
    const f = answer([claim()]);
    render(h(ClaimsQueue)); await flush();
    f.mockImplementation(async (_u: string, init?: RequestInit) => init?.method === "POST" ? new Response(JSON.stringify({ ok: true })) : new Response(JSON.stringify({ claims: [], total: 0 })));
    fireEvent.click(screen.getByRole("button", { name: "Approve" })); await flush(); await flush();
    const notice = screen.getAllByRole("status").map((e) => e.textContent ?? "").find((t) => t.startsWith("Approved."))!;
    expect(notice).toContain("Approved. The live event now has these values.");
    expect(notice).toContain("Call status: open");
    expect(notice).toContain("The event now shows as checked today.");
    expect(notice).toContain("The notes were stored for reference only.");
    expect(notice).not.toContain("We will announce");
  });

  it("a rejection says nothing on the live event changed", async () => {
    const f = answer([claim()]);
    render(h(ClaimsQueue)); await flush();
    f.mockImplementation(async (_u: string, init?: RequestInit) => init?.method === "POST" ? new Response(JSON.stringify({ ok: true })) : new Response(JSON.stringify({ claims: [], total: 0 })));
    fireEvent.click(screen.getByRole("button", { name: "Reject" })); await flush(); await flush();
    expect(screen.getAllByRole("status").map((e) => e.textContent)).toContain("Rejected. Nothing on the live event was changed.");
  });

  it("a refused decision is a boxed error with the server's words", async () => {
    answer([claim()], 1, () => new Response(JSON.stringify({ error: "ALREADY_DECIDED", message: "Someone already decided this claim. The list will refresh." }), { status: 409 }));
    render(h(ClaimsQueue)); await flush();
    fireEvent.click(screen.getByRole("button", { name: "Approve" })); await flush();
    const alert = screen.getByRole("alert");
    expect(alert.textContent).toContain("Someone already decided this claim.");
    expect(alert.textContent).toContain("!");
  });

  it("searches on the server, and pages through the rest", async () => {
    const f = answer([claim()], 60);
    render(h(ClaimsQueue)); await flush();
    expect(screen.getByText("Showing 1 to 1 of 60. The claims that have waited longest are first.")).toBeTruthy();
    expect(screen.getByText("Page 1 of 3")).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: "Next page" })); await flush();
    expect(String(f.mock.calls.at(-1)![0])).toBe("/api/curate/claims?page=2");
    fireEvent.change(screen.getByLabelText(/Search by event/), { target: { value: "Leeds & co" } });
    fireEvent.click(screen.getByRole("button", { name: "Search" })); await flush();
    expect(String(f.mock.calls.at(-1)![0])).toBe("/api/curate/claims?page=1&q=Leeds%20%26%20co");
  });

  it("an empty search says so instead of 'no pending claims'", async () => {
    answer([], 0);
    render(h(ClaimsQueue)); await flush();
    expect(screen.getByText("No pending claims.")).toBeTruthy();
    fireEvent.change(screen.getByLabelText(/Search by event/), { target: { value: "zzz" } });
    fireEvent.click(screen.getByRole("button", { name: "Search" })); await flush();
    expect(screen.getByText("No pending claim matches that search.")).toBeTruthy();
  });

  it("the applied list leaves Notes out and names each field in words", () => {
    expect(appliedSummary({ call_status: "open", application_url: "https://x.example/form", notes: "hello", public_contact_email: "" })).toEqual(["Call status: open", "Application form URL: https://x.example/form"]);
  });
});

describe("age of a request", () => {
  it("counts whole days and speaks plainly", () => {
    const now = new Date("2026-12-25T12:00:00Z");
    expect(outstandingDays("2026-12-19T09:00:00Z", now)).toBe(6);
    expect(waitingText("2026-12-25T01:00:00Z", now)).toBe("waiting since today");
    expect(waitingText("2026-12-24T01:00:00Z", now)).toBe("waiting 1 day");
    expect(waitingText("2026-12-19T09:00:00Z", now)).toBe("waiting 6 days");
    expect(waitingText("2027-01-01T00:00:00Z", now)).toBe("waiting since today");
    expect(waitingText(null, now)).toBe("waiting since today");
  });

  it("an organizer's removal request shows how long it has been outstanding", () => {
    const org: OrganizerRow = { id: "o1", name: "Org One", website_domain: null, city: null, country_code: null, removal_requested_at: "2026-12-22T10:00:00Z", removal_due_at: "2026-12-29T10:00:00Z", contact: null, events: 1 };
    render(h(OrganizersPanel, { rows: [org], total: 1, page: 1, pageSize: 50, q: "" }));
    expect(screen.getByText(/waiting 3 days; due/)).toBeTruthy();
  });
});

describe("tickets", () => {
  const ticket = { id: "t1", kind: "pay_to_play", url: null, note: "Asks for money", created_at: "2026-12-20T10:00:00Z", event_name: "TEDxLeeds", event_id: "e1" };
  it("shows age, a search that keeps its words, and page links", () => {
    render(h(TicketsPanel, { rows: [ticket], total: 60, page: 2, pageSize: 25, q: "money" }));
    expect(screen.getByRole("heading", { name: "Tickets (60 found)" })).toBeTruthy();
    expect(screen.getByText(/waiting 5 days/)).toBeTruthy();
    expect((screen.getByRole("search").querySelector('input[name="q"]') as HTMLInputElement).value).toBe("money");
    expect(screen.getByRole("link", { name: "Previous page" }).getAttribute("href")).toBe("/curate?tab=tickets&q=money");
    expect(screen.getByRole("link", { name: "Next page" }).getAttribute("href")).toBe("/curate?tab=tickets&q=money&page=3");
    expect(screen.getByText("Showing 26 to 26 of 60.")).toBeTruthy();
  });
  it("an empty list says there are no open tickets", () => {
    render(h(TicketsPanel, { rows: [], total: 0, page: 1, pageSize: 25, q: "" }));
    expect(screen.getByText("No open tickets.")).toBeTruthy();
  });
});

describe("merging events", () => {
  const row: DedupRow = { id: "a", name: "TEDxLeeds", city: "Leeds", event_date: "2027-03-14", candidate_id: "b", candidate_name: "TEDx Leeds 2027", candidate_city: "Leeds", candidate_date: "2027-03-15", similarity: 0.9, km: 0, days_apart: 1 };
  it("names the survivor and the values that differ, in both directions", () => {
    expect(mergePreview(row, true)).toEqual({ keepName: "TEDxLeeds", dropName: "TEDx Leeds 2027", differences: ["Name: TEDxLeeds stays, TEDx Leeds 2027 is not copied over", "Date: 14 Mar 2027 stays, 15 Mar 2027 is not copied over"] });
    expect(mergePreview(row, false).keepName).toBe("TEDx Leeds 2027");
    expect(mergePreview({ ...row, candidate_name: "TEDxLeeds", candidate_date: "2027-03-14" }, true).differences).toEqual([]);
  });

  it("nothing is merged until the curator confirms, and going back merges nothing", async () => {
    mocks.mergeEvents.mockResolvedValue({ ok: true });
    render(h(DedupPanel, { rows: [row] }));
    fireEvent.click(screen.getByRole("button", { name: "Keep second" }));
    expect(mocks.mergeEvents).not.toHaveBeenCalled();
    const what = screen.getByLabelText("What this merge does");
    expect(what.textContent).toContain("TEDx Leeds 2027 stays. TEDxLeeds is retired");
    expect(what.textContent).toContain("Saved events, applications, member reports and organizer requests for TEDxLeeds move to TEDx Leeds 2027.");
    fireEvent.click(screen.getByRole("button", { name: "No, go back" }));
    expect(screen.queryByLabelText("What this merge does")).toBeNull();
    expect(mocks.mergeEvents).not.toHaveBeenCalled();
  });

  it("confirming keeps the chosen event: Keep first merges the second into the first, Keep second the other way", async () => {
    mocks.mergeEvents.mockResolvedValue({ ok: true });
    render(h(DedupPanel, { rows: [row] }));
    fireEvent.click(screen.getByRole("button", { name: "Keep first, merge second" }));
    fireEvent.click(within(screen.getByRole("group", { name: "Confirm" })).getByRole("button", { name: "Yes, merge" })); await flush();
    expect(mocks.mergeEvents).toHaveBeenLastCalledWith("a", "b");
    fireEvent.click(screen.getByRole("button", { name: "Keep second" }));
    fireEvent.click(within(screen.getByRole("group", { name: "Confirm" })).getByRole("button", { name: "Yes, merge" })); await flush();
    expect(mocks.mergeEvents).toHaveBeenLastCalledWith("b", "a");
  });
});
