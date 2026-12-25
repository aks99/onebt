import { describe, expect, it } from "vitest";
import { reconciliationText, runImport } from "@/lib/catalogue/import";
import { memoryDb } from "./recs-e-memory-db";

// The seam between two features that are each tested alone: an organizer's claim was approved (the database keeps the
// approved values as overrides on the event, decide_organizer_claim), and then the weekly sheet sync runs with the
// sheet still holding the older values.

const NOW = new Date("2026-12-25T10:00:00Z");
const opts = { kind: "csv_upload" as const, sourceId: null, label: "weekly", actorId: null, now: NOW };
const HEADERS = ["tedx_event_id", "call_status", "deadline", "application_form_url", "confidence"];
const calls = (over: Record<string, string> = {}) => ({ headers: HEADERS, rows: [{ tedx_event_id: "x-1", call_status: "open", deadline: "2027-01-31", application_form_url: "https://old.example/form", confidence: "0.9", ...over }] });

// The event as it stands after the claim was approved: the organizer's values are live, with their overrides.
const approvedEvent = () => ({
  id: "ev-1", tedx_event_id: "x-1", name: "TEDxLeeds", application_status: "closed", application_deadline: "2027-02-28", form_url: "https://new.example/apply", merged_into: null,
  curated_overrides: { application_status: { value: "closed", by: "organizer" }, application_deadline: { value: "2027-02-28", by: "organizer" }, form_url: { value: "https://new.example/apply", by: "organizer" } },
});
const storedCall = { call_id: "x-1-2027", event_id: "ev-1", call_status: "open", deadline: "2027-01-31", application_form_url: "https://old.example/form", confidence: 0.9, needs_review: false };

function world() {
  const applied: any[] = [];
  const m = memoryDb({ apply_call_import: (a) => { applied.push(a); return { data: "ok", error: null }; } });
  m.tables.events.push(approvedEvent());
  m.tables.application_calls.push({ ...storedCall });
  return { ...m, applied };
}

describe("a claim was approved, then the sheet syncs with the older values", () => {
  it("the approved values are not undone, and the run says it kept them", async () => {
    const { db, tables, applied } = world();
    const result = await runImport(db, { events: null, organizers: null, calls: calls() }, opts);
    // The event still shows what the organizer's approved claim set.
    expect(tables.events[0]).toMatchObject({ application_status: "closed", application_deadline: "2027-02-28", form_url: "https://new.example/apply" });
    for (const a of applied) for (const column of ["application_status", "application_deadline", "form_url"]) expect(a.p_event_patch).not.toHaveProperty(column);
    expect(result.reconciliation.kept).toBe(3);
    expect(result.pending).toBe(0);
    expect(reconciliationText(result.reconciliation)).toBe("3 corrections made in the app kept as they are.");
    expect((tables.crawler_runs[0].report as any).kept.map((k: any) => k.field).sort()).toEqual(["application_form_url", "call_status", "deadline"]);
  });

  it("when the sheet says something new, a curator decides: nothing is applied and it waits in the Diff tab", async () => {
    const { db, tables, applied } = world();
    const result = await runImport(db, { events: null, organizers: null, calls: calls({ deadline: "2027-03-31" }) }, opts);
    for (const a of applied) expect(a.p_event_patch).not.toHaveProperty("application_deadline");
    expect(tables.events[0].application_deadline).toBe("2027-02-28");
    expect(result.pending).toBeGreaterThan(0);
    expect(tables.import_diffs.some((d) => d.field === "deadline" && d.after === "2027-03-31" && d.status !== "accepted")).toBe(true);
  });

  it("once the sheet has caught up with the claim, nothing is kept and nothing changes", async () => {
    const { db } = world();
    const result = await runImport(db, { events: null, organizers: null, calls: calls({ call_status: "closed", deadline: "2027-02-28", application_form_url: "https://new.example/apply" }) }, opts);
    expect(result.reconciliation.kept).toBe(0);
    expect(result.pending).toBe(0);
  });
});
