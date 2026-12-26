// @vitest-environment jsdom
import React from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { act, cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";

// Astra Phase 2, Priority 3 (one definition of the application states) and Fable Priority 1 (every status on the board).
// The expected tables below are written out by hand, so a change to the rules has to be a change to this file too.
// The board's buttons, the detail page's controls and the server action are then held to the same table.

const mocks = vi.hoisted(() => ({ db: null as any, refresh: vi.fn() }));
vi.mock("next/link", async () => (await import("./helpers/tour-mocks")).createNextLinkMock());
vi.mock("next/navigation", () => ({ useRouter: () => ({ refresh: mocks.refresh, push: vi.fn(), replace: vi.fn() }), redirect: vi.fn() }));
vi.mock("next/cache", () => ({ revalidatePath: vi.fn() }));
vi.mock("@/lib/analytics/server", () => ({ trackLater: vi.fn() }));
vi.mock("@/lib/errors/report", () => ({ reportError: vi.fn() }));
vi.mock("@/lib/talks", () => ({ currentTalk: async () => ({ id: "t1" }) }));
vi.mock("@/lib/supabase/server", () => ({ currentUser: async () => ({ id: "u1" }), supabaseServer: async () => mocks.db.client }));
vi.mock("@/lib/supabase/admin", () => ({ supabaseAdmin: () => mocks.db.client }));

import { Board, type BoardCard } from "@/components/pipeline/Board";
import { ApplicationDetail, type AppDetail, type AppEvent } from "@/components/pipeline/ApplicationDetail";
import { logOutcome, moveStatus } from "@/app/(app)/find/applications/actions";
import { ALLOWED_MOVES, BOARD_MOVES, STATUS_ORDER, canMove, type PipelineStatus } from "@/lib/pipeline/rules";
import { fakeDb } from "./helpers/recs-c-fakedb";

const h = React.createElement;
const ALL = STATUS_ORDER;
// Moves a member can make, by hand: the working steps, "applied", and the outcomes once something was sent.
const EXPECTED: Record<PipelineStatus, PipelineStatus[]> = {
  planned: ["researching", "drafting", "ready", "applied"], researching: ["drafting", "ready", "applied"], drafting: ["ready", "applied"], ready: ["drafting", "applied"],
  applied: ["interview", "accepted", "declined", "withdrawn"], follow_up_due: ["interview", "accepted", "declined", "withdrawn"], interview: ["accepted", "declined", "withdrawn"],
  reapply: ["accepted", "declined", "withdrawn"], accepted: [], declined: [], withdrawn: [],
};
const SENT = ["applied", "follow_up_due", "interview", "accepted", "declined", "reapply"];
const WORKING = ["planned", "researching", "drafting", "ready"];

const row = (status: string, over: Record<string, unknown> = {}) => ({ id: "a1", user_id: "u1", talk_id: "t1", event_id: null, status, answers: {}, applied_at: SENT.includes(status) ? "2026-01-05" : null, send_logged_at: null, parked_at: null, outcome: null, outcome_at: null, readiness_passed: true, ...over });
function seedApp(status: string, over: Record<string, unknown> = {}) {
  const db = fakeDb("u1"); mocks.db = db;
  const r = row(status, over); db.rows("applications").push(r);
  db.rpcResults.mark_application_applied = (a: any) => { r.status = "applied"; r.applied_at = a.p_applied_at; return { id: r.id, counts_toward_100: true }; };
  return { db, r };
}
const card = (status: PipelineStatus, over: Partial<BoardCard> = {}): BoardCard => ({ id: `c-${status}`, status, name: `Event ${status}`, city: null, deadline: null, appliedAt: null, followUpAt: null, followUpSent: false, outcomeAt: null, eventDate: null, readinessLevel: null, readinessPassed: true, counts: false, stale: false, expired: false, ...over });

beforeEach(() => { vi.stubGlobal("React", React); mocks.refresh.mockReset(); });
afterEach(() => { cleanup(); vi.unstubAllGlobals(); });

describe("the rules table is the table written here", () => {
  it("ALLOWED_MOVES matches by hand, and canMove agrees for every pair of states", () => {
    expect(ALLOWED_MOVES).toEqual(EXPECTED);
    for (const from of ALL) for (const to of ALL) {
      const ctx = { activeDrafts: 0, readinessPassed: true, isThisActive: ["drafting", "ready"].includes(from) };
      expect(canMove(from, to, ctx).ok, `${from} to ${to}`).toBe(EXPECTED[from].includes(to));
    }
  });
  it("a parked application moves nowhere until it is reopened", () => {
    for (const to of ALL) expect(canMove("withdrawn", to, { activeDrafts: 0, readinessPassed: true, isThisActive: false, parked: true }).ok).toBe(false);
  });
});

describe("the server action refuses exactly what the table refuses", () => {
  const pairs = ALL.flatMap((from) => ALL.map((to) => [from, to] as const));
  it.each(pairs)("moveStatus %s to %s", async (from, to) => {
    const { r } = seedApp(from, from === "withdrawn" ? { applied_at: "2026-01-05" } : {});
    const res = await moveStatus("a1", to, { confirmed: true, appliedAt: "2026-02-01" });
    const allowed = EXPECTED[from].includes(to);
    expect(res.ok, `${from} to ${to}`).toBe(allowed);
    expect(r.status).toBe(allowed ? to : from);
  });
  it("an outcome cannot be logged on an application that was never sent", async () => {
    for (const status of WORKING) {
      const { r } = seedApp(status);
      expect(await logOutcome("a1", "accepted", "2026-02-01", "")).toMatchObject({ ok: false, code: "OUTCOME_REFUSED" });
      expect(r.status).toBe(status);
    }
  });
  it("an outcome can be logged on every sent status", async () => {
    for (const status of ["applied", "follow_up_due", "interview", "reapply"]) {
      const { r } = seedApp(status);
      expect((await logOutcome("a1", "withdrawn", "2026-02-01", "")).ok, status).toBe(true);
      expect(r.status).toBe("withdrawn");
    }
  });
});

describe("the board shows every status and offers only moves the server takes", () => {
  it("has a column for all eleven statuses, each card once, and marks a parked one", () => {
    const cards = ALL.map((s) => card(s, s === "withdrawn" ? { parked: true } : {}));
    cards.push(card("withdrawn", { id: "sent-withdrawn", name: "Event sent then withdrawn" }));
    render(h(Board, { cards }));
    for (const label of ["Planned", "Researching", "Drafting", "Ready", "Applied", "Follow-up", "Interview", "Accepted", "Declined", "Withdrawn", "Reapply"]) {
      expect(screen.getByRole("region", { name: label }), label).toBeTruthy();
    }
    for (const c of cards) expect(screen.getAllByRole("link", { name: c.name }), c.name).toHaveLength(1);
    expect(within(screen.getByRole("region", { name: "Withdrawn" })).getByText("Parked: never sent")).toBeTruthy();
    expect(within(screen.getByRole("region", { name: "Reapply" })).getByText("Event reapply")).toBeTruthy();
  });
  it("every board button is a move in the table", () => { for (const [from, tos] of Object.entries(BOARD_MOVES)) for (const to of tos!) expect(EXPECTED[from as PipelineStatus]).toContain(to); });

  const label = (to: string) => (to === "accepted" ? "Mark as accepted" : to === "declined" ? "Mark as declined" : `Move to ${to[0].toUpperCase()}${to.slice(1)}`);
  const boardPairs = Object.entries(BOARD_MOVES).flatMap(([from, tos]) => tos!.map((to) => [from, to] as const));
  it.each(boardPairs)("pressing the board button %s to %s moves the saved application", async (from, to) => {
    const { r } = seedApp(from);
    render(h(Board, { cards: [card(from as PipelineStatus, { id: "a1", name: "Pune" })] }));
    await act(async () => { fireEvent.click(to === "applied" ? screen.getByRole("checkbox", { name: /I submitted the organizer form/ }) : screen.getByRole("button", { name: label(to) })); });
    for (let i = 0; i < 2; i++) {
      const ask = screen.queryByRole("group", { name: "Confirm" });
      if (ask) await act(async () => { fireEvent.click(within(ask).getByRole("button", { name: "Yes" })); });
    }
    await waitFor(() => expect(r.status).toBe(to));
  });
  it("a parked card offers Reopen and no moves; a column's buttons never include a move the table lacks", () => {
    render(h(Board, { cards: [card("withdrawn", { parked: true, id: "p1", name: "Parked one" })] }));
    expect(screen.getByRole("button", { name: /Reopen/ })).toBeTruthy();
    expect(screen.queryByRole("button", { name: /Move to|Mark as/ })).toBeNull();
  });
});

describe("the detail page offers what the table allows", () => {
  const base: AppDetail = {
    id: "a1", status: "drafting", answers: { bio: "Nurse." }, answer_sources: { bio: "user" }, ai_originals: {}, research_answers: { theme_in_own_words: "", past_talk_watched: "", why_this_audience: "" },
    readiness: null, readiness_passed: true, applied_at: null, follow_up_at: null, follow_up_sent_at: null, follow_up_draft: null, decision_date: null, no_enquiries: false,
    outcome: null, outcome_at: null, outcome_reason: null, event_date: null, notes: null, authorship: null, counts_toward_100: false, stale: false, feedback_requested_at: null, parked_at: null,
  };
  const ev: AppEvent = { id: "e1", name: "TEDxPune", city: "Pune", country_code: "IN", theme: null, form_url: "https://form.example/x", application_deadline: null, ai_policy: "allowed", ai_policy_snippet: null, talk_length_target: null, local_connection_required: null, pitch_video_required: null, expired: false };
  const view = (a: Partial<AppDetail>) => render(h(ApplicationDetail, { app: { ...base, ...a }, ev, fields: [{ key: "bio", label: "Bio", required: true }], hasPack: true, tailoredLeft: 3, hasMemberAccess: true }));
  const has = (name: RegExp | string) => !!screen.queryByRole("button", { name });
  const box = () => screen.queryByRole("checkbox", { name: "I submitted the organizer form" }) as HTMLInputElement | null;

  it.each(ALL.filter((s) => s !== "withdrawn"))("%s: the submitted checkbox, Move to Ready, Park and the outcome control follow the table", (status) => {
    view({ status, applied_at: SENT.includes(status) ? "2026-01-05" : null, outcome: ["accepted", "declined"].includes(status) ? status : null, outcome_at: ["accepted", "declined"].includes(status) ? "2026-02-01" : null });
    expect(!!box() && !box()!.disabled, "applied").toBe(EXPECTED[status].includes("applied"));
    if (SENT.includes(status)) { expect(box()!.checked).toBe(true); expect(box()!.disabled).toBe(true); }
    expect(has("Move to Ready"), "ready").toBe(EXPECTED[status].includes("ready"));
    expect(has(/Park this application/), "park").toBe(WORKING.includes(status));
    expect(has(/Log an outcome|Change outcome/), "outcome").toBe(EXPECTED[status].includes("accepted") || ["accepted", "declined"].includes(status));
  });
  it("a sent application that was withdrawn can change its outcome but cannot be marked applied again", () => {
    view({ status: "withdrawn", applied_at: "2026-01-05", outcome: "withdrawn", outcome_at: "2026-02-01" });
    expect(!!box()).toBe(false);
    expect(has(/Change outcome/)).toBe(true);
    expect(has(/Reopen/)).toBe(false);
  });
  it("a parked application offers Reopen and nothing that moves it forward", () => {
    view({ status: "withdrawn", parked_at: "2026-01-02T00:00:00Z" });
    expect(has("Reopen this application")).toBe(true);
    expect(!!box() || has("Move to Ready") || has(/Park this application/) || has(/outcome/i)).toBe(false);
  });
});
