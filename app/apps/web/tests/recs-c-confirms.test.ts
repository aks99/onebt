// @vitest-environment jsdom
import React from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { act, cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";

// Fable Phase 2, Priority 5: ask before an upstream change, and say what it changes downstream. Removing a saved event,
// withdrawing, and changing an accepted outcome each ask in line first. "No" writes nothing; "Yes" writes the change.

const mocks = vi.hoisted(() => ({ db: null as any, refresh: vi.fn() }));
vi.mock("next/link", async () => (await import("./helpers/tour-mocks")).createNextLinkMock());
vi.mock("next/navigation", () => ({ useRouter: () => ({ refresh: mocks.refresh, push: vi.fn(), replace: vi.fn() }), redirect: vi.fn() }));
vi.mock("next/cache", () => ({ revalidatePath: vi.fn() }));
vi.mock("@/lib/analytics/server", () => ({ trackLater: vi.fn() }));
vi.mock("@/lib/errors/report", () => ({ reportError: vi.fn() }));
vi.mock("@/lib/talks", () => ({ currentTalk: async () => ({ id: "t1" }) }));
vi.mock("@/lib/supabase/server", () => ({ currentUser: async () => ({ id: "u1" }), supabaseServer: async () => mocks.db.client }));
vi.mock("@/lib/supabase/admin", () => ({ supabaseAdmin: () => mocks.db.client }));

import { TargetRow, type TargetData } from "@/components/events/TargetRow";
import { ApplicationDetail, type AppDetail, type AppEvent } from "@/components/pipeline/ApplicationDetail";
import { outcomeChangeWarning } from "@/lib/pipeline/rules";
import { fakeDb } from "./helpers/recs-c-fakedb";

const h = React.createElement;
const ask = () => screen.getByRole("group", { name: "Confirm" });
const click = async (el: HTMLElement) => { await act(async () => { fireEvent.click(el); }); };

beforeEach(() => { vi.stubGlobal("React", React); mocks.refresh.mockReset(); mocks.db = fakeDb("u1"); });
afterEach(() => { cleanup(); vi.unstubAllGlobals(); });

describe("Remove from Saved events", () => {
  const t: TargetData = { eventId: "e1", priority: 1, note: "call in March", name: "TEDxPune", city: "Pune", country_code: "IN", event_date: null, application_status: "open", application_deadline: null, expired: false, appStatus: null };
  const saved = () => mocks.db.rows("target_list").push({ user_id: "u1", event_id: "e1", talk_id: "t1", priority: 1, note: "call in March" });
  it("asks first, names the priority and note that go with it, and removes nothing on No", async () => {
    saved();
    render(h(TargetRow, { t, showDeadline: true }));
    await click(screen.getByRole("button", { name: "Remove TEDxPune from Saved events" }));
    expect(ask().textContent).toContain("Its priority and note go with it.");
    await click(within(ask()).getByRole("button", { name: "Keep it" }));
    expect(screen.queryByRole("group", { name: "Confirm" })).toBeNull();
    expect(mocks.db.store.target_list).toHaveLength(1);
  });
  it("removes the row on Yes, and says the application stays when there is one", async () => {
    saved();
    render(h(TargetRow, { t: { ...t, appStatus: "drafting", applicationId: "a1" }, showDeadline: true }));
    await click(screen.getByRole("button", { name: "Remove TEDxPune from Saved events" }));
    expect(ask().textContent).toContain("Your application for it stays on the board.");
    await click(within(ask()).getByRole("button", { name: "Yes, remove it" }));
    await waitFor(() => expect(mocks.db.store.target_list).toEqual([]));
  });
  it("on the free plan, Start application asks before it uses the one record", async () => {
    render(h(TargetRow, { t, showDeadline: true, freeRecordLeft: true }));
    await click(screen.getByRole("button", { name: "Start application" }));
    expect(ask().textContent).toContain("The free plan includes one application record");
    expect(mocks.db.store.applications ?? []).toEqual([]);
  });
});

describe("withdrawing and changing an accepted outcome", () => {
  const base: AppDetail = {
    id: "a1", status: "applied", answers: { bio: "Nurse." }, answer_sources: { bio: "user" }, ai_originals: {}, research_answers: { theme_in_own_words: "", past_talk_watched: "", why_this_audience: "" },
    readiness: null, readiness_passed: true, applied_at: "2026-01-05", follow_up_at: null, follow_up_sent_at: null, follow_up_draft: null, decision_date: null, no_enquiries: false,
    outcome: null, outcome_at: null, outcome_reason: null, event_date: null, notes: null, authorship: null, counts_toward_100: false, stale: false, feedback_requested_at: null, parked_at: null,
  };
  const ev: AppEvent = { id: "e1", name: "TEDxPune", city: "Pune", country_code: "IN", theme: null, form_url: null, application_deadline: null, ai_policy: "allowed", ai_policy_snippet: null, talk_length_target: null, local_connection_required: null, pitch_video_required: null, expired: false };
  const seed = (a: Partial<AppDetail>) => { const r: Record<string, any> = { user_id: "u1", talk_id: "t1", event_id: null, send_logged_at: null, ...base, ...a }; mocks.db.rows("applications").push(r); return r; };
  const view = (a: Partial<AppDetail>) => render(h(ApplicationDetail, { app: { ...base, ...a }, ev, fields: [{ key: "bio", label: "Bio", required: true }], hasPack: true, tailoredLeft: 3, hasMemberAccess: true }));
  const choose = (value: string) => fireEvent.change(screen.getByLabelText("What happened"), { target: { value } });

  it("withdrawing asks first and names what follows; No leaves it applied, Yes withdraws it", async () => {
    const r = seed({});
    view({});
    await click(screen.getByRole("button", { name: "Log an outcome" }));
    choose("withdrawn");
    await click(screen.getByRole("button", { name: "Log outcome" }));
    expect(ask().textContent).toContain("no follow-up is offered for it");
    expect(r.status).toBe("applied");
    await click(within(ask()).getByRole("button", { name: "No, leave it" }));
    expect(screen.queryByRole("group", { name: "Confirm" })).toBeNull();
    expect(r.status).toBe("applied");
    await click(screen.getByRole("button", { name: "Log outcome" }));
    await click(within(ask()).getByRole("button", { name: "Yes, go ahead" }));
    await waitFor(() => expect(r.status).toBe("withdrawn"));
  });
  it("changing an accepted outcome says the talk's event and the milestone go back; accepting again needs no question", async () => {
    const r = seed({ status: "accepted", outcome: "accepted", outcome_at: "2026-02-01", event_date: "2027-02-20" });
    view({ status: "accepted", outcome: "accepted", outcome_at: "2026-02-01", event_date: "2027-02-20" });
    await click(screen.getByRole("button", { name: "Change outcome" }));
    await click(screen.getByRole("button", { name: "Save the outcome" }));
    expect(screen.queryByRole("group", { name: "Confirm" })).toBeNull();
    await waitFor(() => expect(r.status).toBe("accepted"));
    cleanup();
    view({ status: "accepted", outcome: "accepted", outcome_at: "2026-02-01", event_date: "2027-02-20" });
    await click(screen.getByRole("button", { name: "Change outcome" }));
    choose("declined");
    await click(screen.getByRole("button", { name: "Save the outcome" }));
    expect(ask().textContent).toContain("takes the acceptance back");
    expect(ask().textContent).toContain("the event and date it set on your talk return to what they were");
    expect(r.status).toBe("accepted");
    await click(within(ask()).getByRole("button", { name: "Yes, go ahead" }));
    await waitFor(() => expect(r.status).toBe("declined"));
  });
  it("only those two changes warn", () => {
    expect(outcomeChangeWarning("applied", "declined")).toBe("");
    expect(outcomeChangeWarning("interview", "accepted")).toBe("");
    expect(outcomeChangeWarning("declined", "withdrawn")).not.toBe("");
    expect(outcomeChangeWarning("withdrawn", "withdrawn")).toBe("");
    expect(outcomeChangeWarning("accepted", "accepted")).toBe("");
  });
});
