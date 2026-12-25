// @vitest-environment jsdom
import React from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { act, cleanup, fireEvent, render, screen } from "@testing-library/react";

// Astra 6.3 audit, group D (Curator Console screens): A2-M26, A2-M28, A2-M29.

const mocks = vi.hoisted(() => ({ verifyEvent: vi.fn(), refresh: vi.fn() }));
vi.mock("next/navigation", () => ({ useRouter: () => ({ refresh: mocks.refresh, push: vi.fn() }) }));
vi.mock("@/app/(app)/curate/actions", () => ({ verifyEvent: mocks.verifyEvent, acceptHighConfidence: vi.fn(), acceptTags: vi.fn(), decide: vi.fn(), keepBoth: vi.fn(), mergeEvents: vi.fn(), requestRemoval: vi.fn(), resolveReport: vi.fn(), saveSheetSource: vi.fn(), suggestTags: vi.fn(), syncNow: vi.fn(), uploadCsv: vi.fn() }));
import { OrganizersPanel, VerifyPanel, type OrganizerRow, type VerifyRow } from "@/components/curate/CuratorControls";
import { ClaimsQueue } from "@/components/curate/ClaimsQueue";

const h = React.createElement;
const flush = () => act(async () => { await Promise.resolve(); await Promise.resolve(); await Promise.resolve(); });
beforeEach(() => { vi.resetAllMocks(); vi.stubGlobal("React", React); });
afterEach(() => { cleanup(); vi.unstubAllGlobals(); });

describe("A2-M26 the verify form says when it removes the deadline", () => {
  const row = (deadline: string | null): VerifyRow => ({ id: "e1", name: "TEDxLeeds", city: "Leeds", country_code: "GB", event_date: "2027-03-14", application_status: "open", application_deadline: deadline, curator_verified: true, needs_review: false, confidence: 0.9, last_verified_at: null, interest: 1, stale_days: 3, event_url: null, form_url: null, status_source_url: null });
  it("an emptied date on an event that has one is an explicit clear, in words, sent as such", async () => {
    mocks.verifyEvent.mockResolvedValue({ ok: true });
    render(h(VerifyPanel, { rows: [row("2027-01-31")] }));
    expect(screen.queryByText(/This removes the deadline/)).toBeNull();
    fireEvent.change(document.querySelector('input[type="date"]') as HTMLInputElement, { target: { value: "" } });
    expect(screen.getByRole("status").textContent).toMatch(/This removes the deadline/);
    fireEvent.click(screen.getByRole("button", { name: "Verified" }));
    await flush();
    expect(mocks.verifyEvent).toHaveBeenCalledWith("e1", "open", null, "", true);
  });
  it("an event with no deadline and an empty field is left alone, not cleared", async () => {
    mocks.verifyEvent.mockResolvedValue({ ok: true });
    render(h(VerifyPanel, { rows: [row(null)] }));
    expect(screen.queryByText(/This removes the deadline/)).toBeNull();
    fireEvent.click(screen.getByRole("button", { name: "Verified" }));
    await flush();
    expect(mocks.verifyEvent).toHaveBeenCalledWith("e1", "open", null, "", false);
  });
});

describe("A2-M28 the claims queue says when a request went to another event", () => {
  it("shows the server's merge note after an approval", async () => {
    const claim = { id: "c1", status: "pending", events: { name: "TEDxDuplicate" }, claimant_name: "Ash", claimant_email: "a@b.example", claimant_role: "Organizer", proposed_updates: { call_status: "open" } };
    const fetchMock = vi.fn(async (url: string, init?: any) => init?.method === "POST"
      ? new Response(JSON.stringify({ ok: true, movedToEvent: { id: "k", name: "TEDxKept" }, message: "Approved. The event in this claim was merged into TEDxKept, so the changes were applied to TEDxKept." }), { status: 200 })
      : new Response(JSON.stringify({ claims: fetchMock.mock.calls.length > 1 ? [] : [claim] }), { status: 200 }));
    vi.stubGlobal("fetch", fetchMock);
    render(h(ClaimsQueue));
    await flush();
    fireEvent.click(screen.getByRole("button", { name: "Approve" }));
    await flush(); await flush();
    expect(screen.getByRole("status").textContent).toMatch(/merged into TEDxKept, so the changes were applied to TEDxKept/);
  });
});

describe("A2-M29 the organizer list shows where you are and how to search", () => {
  const rows: OrganizerRow[] = [{ id: "o51", name: "Org 51", website_domain: "org51.example", city: null, country_code: null, removal_requested_at: null, removal_due_at: null, contact: null, events: 0 }];
  it("shows the total, the range, a search box and page links that keep the search", () => {
    render(h(OrganizersPanel, { rows, total: 130, page: 2, pageSize: 50, q: "org" }));
    expect(screen.getByRole("heading", { name: "Organizers (130 found)" })).toBeTruthy();
    expect(screen.getByText("Showing 51 to 51 of 130.")).toBeTruthy();
    expect((screen.getByRole("search").querySelector('input[name="q"]') as HTMLInputElement).value).toBe("org");
    expect(screen.getByRole("link", { name: "Previous page" }).getAttribute("href")).toBe("/curate?tab=organizers&q=org");
    expect(screen.getByRole("link", { name: "Next page" }).getAttribute("href")).toBe("/curate?tab=organizers&q=org&page=3");
    expect(screen.getByText("Page 2 of 3")).toBeTruthy();
  });
  it("an empty search result says so", () => {
    render(h(OrganizersPanel, { rows: [], total: 0, page: 1, pageSize: 50, q: "zzz" }));
    expect(screen.getByText("No organizer matches that search.")).toBeTruthy();
  });
});
