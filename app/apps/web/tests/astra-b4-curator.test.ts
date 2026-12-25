import { beforeEach, describe, expect, it, vi } from "vitest";
import type { SupabaseClient } from "@supabase/supabase-js";
import { keepBoth, resolveReport } from "@/app/(app)/curate/actions";
import { CALL_FIELDS, CLEAR, EVENT_FIELDS, ORGANIZER_FIELDS, autoFor, diffCall, diffRecords, isEmptyValue, summarize, type DiffItem } from "@/lib/catalogue/diff";
import { runImport, type ImportInput } from "@/lib/catalogue/import";
import { toCall, toEvent, toOrganizer, type CallRecord, type RowProblem } from "@/lib/catalogue/normalize";

// Batch 4, stream 4D (Curator and import): ASTRA-8, 9, 25, 26, 44, 45.

const mocks = vi.hoisted(() => ({ from: vi.fn(), rpc: vi.fn(), revalidate: vi.fn() }));
vi.mock("next/cache", () => ({ revalidatePath: mocks.revalidate }));
vi.mock("@/lib/supabase/server", () => ({ currentUser: async () => ({ id: "curator" }), supabaseServer: async () => ({ from: mocks.from, rpc: mocks.rpc }) }));
vi.mock("@/lib/supabase/admin", () => ({ supabaseAdmin: () => ({ from: mocks.from, rpc: mocks.rpc }) }));
vi.mock("@/lib/ai/server", () => ({ runActionForUser: vi.fn() }));
vi.mock("@/lib/roles", () => ({ assertCurator: async () => ({ userId: "curator" }) }));

type Result = { data: unknown; error: { message: string; code?: string } | null };
function table(...results: Partial<Result>[]) {
  const queue = results.map((r) => ({ data: r.data ?? null, error: r.error ?? null }));
  const next = () => (queue.length > 1 ? queue.shift()! : queue[0] ?? { data: null, error: null });
  const t: Record<string, any> = {};
  for (const method of ["select", "eq", "in", "order", "limit", "update", "insert", "upsert", "delete"]) t[method] = vi.fn(() => t);
  t.single = vi.fn(async () => next());
  t.maybeSingle = vi.fn(async () => next());
  t.then = (done: (value: Result) => unknown) => Promise.resolve(next()).then(done);
  return t;
}
function catalogue(map: Record<string, ReturnType<typeof table>>) {
  const all: Record<string, ReturnType<typeof table>> = { crawler_runs: table({ data: { id: "run" } }), ...map };
  mocks.from.mockImplementation((name: string) => all[name] ?? (all[name] = table({ data: null })));
  return all;
}
const db = { from: mocks.from, rpc: mocks.rpc } as unknown as SupabaseClient;
const opts = { kind: "csv_upload" as const, sourceId: null, label: "test", actorId: "curator", now: new Date("2026-12-24T10:00:00Z") };
const file = (row: Record<string, string>) => ({ headers: Object.keys(row), rows: [row] });
const input = (parts: Partial<ImportInput>): ImportInput => ({ events: null, organizers: null, calls: null, ...parts });
const diffRows = (diffs: ReturnType<typeof table>) => diffs.insert.mock.calls.flatMap(([rows]: [any[]]) => rows);
const rpcCalls = (name: string) => mocks.rpc.mock.calls.filter(([rpc]) => rpc === name).map(([, args]) => args);

beforeEach(() => {
  vi.resetAllMocks();
  mocks.rpc.mockImplementation(async (name: string) => ({ data: name === "apply_call_import" ? "ok" : null, error: null }));
});

// The audit's case: an event a curator has filled in, and a later feed row that knows only the basics.
const storedEvent = {
  id: "event-uuid", tedx_event_id: "x-1", name: "TEDxLeeds", name_key: "leeds", event_type: "university", city: "Leeds", country_code: "GB", event_date: "2027-03-14",
  theme: "Thresholds", social_links: { instagram: "https://instagram.com/tedxleeds" }, source_urls: ["https://www.ted.com/tedx/events/1"], confidence: 0.9,
  needs_review: false, expired: false, curator_verified: true, organizer_id: null,
};
const sparseRow = { tedx_event_id: "x-1", event_name: "TEDxLeeds", start_date: "2027-03-14", city: "Leeds", country_code: "GB", confidence: "0.95", event_type: "", social_links: "", source_urls: "", needs_review: "", expired: "", curator_verified: "" };

describe("ASTRA-8 a blank cell never erases what the catalogue holds", () => {
  it("blank cells are read as 'not stated', not as other, {}, [] or no", () => {
    const e = toEvent(sparseRow, 2, [])!;
    expect(e).toMatchObject({ event_type: null, social_links: null, source_urls: null, needs_review: null, expired: null, curator_verified: null });
    expect(toEvent({ ...sparseRow, event_type: "Salon", source_urls: "https://a.example, https://b.example", curator_verified: "yes" }, 2, [])).toMatchObject({ event_type: "salon", source_urls: ["https://a.example", "https://b.example"], curator_verified: true });
    expect(toOrganizer({ organizer_id: "org-1", organizer_name: "Leeds Ideas", needs_review: "" }, 2, [])).toMatchObject({ needs_review: null, website_url: null });
  });

  it("the audit's sparse high-confidence row over a filled-in event changes none of those fields", () => {
    const items = diffRecords("event", "x-1", toEvent(sparseRow, 2, []) as any, storedEvent as any, EVENT_FIELDS as any, false);
    expect(items.map((i) => i.field)).toEqual(["confidence"]);
  });

  it("and the import leaves the stored row as it was", async () => {
    const tables = catalogue({ events: table({ data: [storedEvent] }), import_diffs: table({ data: null }) });
    const result = await runImport(db, input({ events: file(sparseRow) }), opts);
    expect(tables.events.insert).not.toHaveBeenCalled();
    const patch = tables.events.update.mock.calls[0][0];
    expect(patch).toEqual({ last_seen_at: opts.now.toISOString(), crawler_run_id: "run", confidence: 0.95 });
    expect(result.pending).toBe(0);
    expect(diffRows(tables.import_diffs).map((r: any) => r.field)).toEqual(["confidence"]);
  });

  it("a new event still gets its defaults, once, when it is inserted", async () => {
    const tables = catalogue({ events: table({ data: [] }) });
    await runImport(db, input({ events: file(sparseRow) }), opts);
    expect(tables.events.insert).toHaveBeenCalledWith(expect.objectContaining({ tedx_event_id: "x-1", event_type: "other", social_links: {}, source_urls: [], expired: false, curator_verified: false, needs_review: true }));
  });

  it("a change that would replace something with nothing waits for a person unless the row is verified", () => {
    expect(isEmptyValue([])).toBe(true); expect(isEmptyValue({})).toBe(true); expect(isEmptyValue(" ")).toBe(true); expect(isEmptyValue(null)).toBe(true);
    expect(isEmptyValue(false)).toBe(false); expect(isEmptyValue(0)).toBe(false); expect(isEmptyValue(["x"])).toBe(false);
    expect(autoFor("source_urls", false, 0.95, ["https://a.example"], [])).toBe(false);
    expect(autoFor("source_urls", true, 0.95, ["https://a.example"], [])).toBe(true);
    expect(autoFor("source_urls", false, 0.95, [], ["https://a.example"])).toBe(true);
    const emptied = diffRecords("event", "x-1", toEvent({ ...sparseRow, source_urls: "[]", social_links: "{}" }, 2, []) as any, storedEvent as any, EVENT_FIELDS as any, false);
    expect(emptied.filter((i) => i.field !== "confidence")).toEqual([
      expect.objectContaining({ field: "social_links", after: {}, auto: false }), expect.objectContaining({ field: "source_urls", after: [], auto: false }),
    ]);
  });

  it("the word __clear__ asks to empty a field, and that always waits in the Diff tab", () => {
    expect(CLEAR).toBe("__clear__");
    const problems: RowProblem[] = [];
    const e = toEvent({ ...sparseRow, theme: "__clear__", event_type: " __CLEAR__ ", start_date: "__clear__", curator_verified: "yes" }, 2, problems)!;
    expect(e).toMatchObject({ theme: null, event_type: null, event_date: null });
    expect([...e.cleared!].sort()).toEqual(["event_date", "event_type", "theme"]);
    expect(problems).toEqual([]);   // the word is not read as a bad date
    const items = diffRecords("event", "x-1", e as any, storedEvent as any, EVENT_FIELDS as any, true);
    expect(items.filter((i) => i.field !== "confidence")).toEqual([
      { entity: "event", key: "x-1", field: "event_type", before: "university", after: "other", confidence: 0.95, auto: false },
      { entity: "event", key: "x-1", field: "event_date", before: "2027-03-14", after: null, confidence: 0.95, auto: false },
      { entity: "event", key: "x-1", field: "theme", before: "Thresholds", after: null, confidence: 0.95, auto: false },
    ]);
    // Nothing to clear, nothing queued. The name and the id cannot be cleared.
    expect(diffRecords("event", "x-1", toEvent({ ...sparseRow, venue: "__clear__" }, 2, []) as any, storedEvent as any, EVENT_FIELDS as any, false).map((i) => i.field)).toEqual(["confidence"]);
    expect(toEvent({ ...sparseRow, event_name: "__clear__" }, 2, [])).toBeNull();
    // On a call the word is refused, in words, and the cell is treated as blank.
    const callProblems: RowProblem[] = [];
    expect(toCall({ tedx_event_id: "x-1", call_status: "open", deadline: "__clear__" }, 2, callProblems)).toMatchObject({ deadline: null });
    expect(callProblems[0].problem).toContain("__clear__ is not used on call columns (deadline)");
  });

  it("a cleared field is queued by the import and not written", async () => {
    const tables = catalogue({ events: table({ data: [storedEvent] }), import_diffs: table({ data: null }) });
    const result = await runImport(db, input({ events: file({ ...sparseRow, theme: "__clear__" }) }), opts);
    expect(tables.events.update.mock.calls[0][0]).not.toHaveProperty("theme");
    expect(result.pending).toBe(1);
    expect(diffRows(tables.import_diffs)).toContainEqual(expect.objectContaining({ entity: "event", field: "theme", before: "Thresholds", after: null, status: "pending" }));
  });

  const storedOrganizer = { id: "org-uuid", external_id: "org-1", name: "Leeds Ideas", name_key: "leeds ideas", website_domain: "leedsideas.org", website_url: "https://leedsideas.org", city: "Leeds", country_code: "GB", instagram: "@leedsideas", confidence: 0.9, needs_review: true };

  it("an organizer row without a website keeps the stored one: only supplied, changed columns are written", async () => {
    const tables = catalogue({ organizers: table({ data: [storedOrganizer] }) });
    await runImport(db, input({ organizers: file({ organizer_id: "org-1", organizer_name: "Leeds Ideas CIC", website_url: "", website_domain: "", city: "", instagram: "", needs_review: "" }) }), opts);
    expect(tables.organizers.upsert).not.toHaveBeenCalled();
    expect(tables.organizers.insert).not.toHaveBeenCalled();
    expect(tables.organizers.update).toHaveBeenCalledExactlyOnceWith({ name: "Leeds Ideas CIC", name_key: "leeds ideas cic" });
    expect(tables.organizers.eq).toHaveBeenCalledWith("id", "org-uuid");
  });

  it("an organizer row that changes nothing writes nothing, and a new organizer is inserted with its defaults", async () => {
    const same = catalogue({ organizers: table({ data: [storedOrganizer] }) });
    await runImport(db, input({ organizers: file({ organizer_id: "org-1", organizer_name: "Leeds Ideas" }) }), opts);
    expect(same.organizers.update).not.toHaveBeenCalled();
    const fresh = catalogue({ organizers: table({ data: [] }, { data: { id: "new-uuid" } }) });
    await runImport(db, input({ organizers: file({ organizer_id: "org-2", organizer_name: "Pune Talks" }) }), opts);
    expect(fresh.organizers.insert).toHaveBeenCalledWith(expect.objectContaining({ external_id: "org-2", name: "Pune Talks", needs_review: false, website_url: null }));
    expect(diffRecords("organizer", "org-1", toOrganizer({ organizer_id: "org-1", organizer_name: "Leeds Ideas", website_url: "__clear__" }, 2, []) as any, storedOrganizer as any, ORGANIZER_FIELDS as any, true))
      .toEqual([expect.objectContaining({ field: "website_url", before: "https://leedsideas.org", after: null, auto: false })]);
  });

  it("a contact row sends only the contact fields it supplies", async () => {
    const tables = catalogue({ organizers: table({ data: [storedOrganizer] }), organizer_contacts: table({ data: null }) });
    await runImport(db, input({ organizers: file({ organizer_id: "org-1", organizer_name: "Leeds Ideas", public_contact_email: "speakers@leedsideas.org", contact_source_url: "https://leedsideas.org/speak", contact_seen_at: "2026-12-01T10:00:00Z" }) }), opts);
    expect(tables.organizer_contacts.upsert).toHaveBeenCalledExactlyOnceWith({ organizer_id: "org-uuid", public_contact_email: "speakers@leedsideas.org", contact_source_url: "https://leedsideas.org/speak", contact_seen_at: "2026-12-01T10:00:00.000Z", lawful_basis_note: "publicly posted for contact" }, { onConflict: "organizer_id" });
  });
});

describe("ASTRA-25 an event keeps its organizer when the two arrive apart", () => {
  const eventRow = { ...sparseRow, organizer_id: "org-1" };

  it("an events-only file finds the organizer already in the catalogue and inserts the event linked", async () => {
    const tables = catalogue({ events: table({ data: [] }), organizers: table({ data: [{ id: "org-uuid", external_id: "org-1" }] }) });
    const result = await runImport(db, input({ events: file(eventRow) }), opts);
    expect(tables.organizers.in).toHaveBeenCalledWith("external_id", ["org-1"]);
    expect(tables.events.insert).toHaveBeenCalledWith(expect.objectContaining({ tedx_event_id: "x-1", organizer_id: "org-uuid" }));
    expect(result.problems).toEqual([]);
  });

  it("an event already stored without the link gets it back as a change, applied when the row is trusted", async () => {
    const tables = catalogue({ events: table({ data: [storedEvent] }), organizers: table({ data: [{ id: "org-uuid", external_id: "org-1" }] }), import_diffs: table({ data: null }) });
    await runImport(db, input({ events: file(eventRow) }), opts);
    expect(tables.events.update.mock.calls[0][0]).toMatchObject({ organizer_id: "org-uuid" });
    expect(diffRows(tables.import_diffs)).toContainEqual(expect.objectContaining({ entity: "event", record_key: "x-1", field: "organizer_id", before: null, after: "org-uuid", status: "auto" }));
  });

  it("at low confidence the link waits for a curator, and an event already linked is not touched", async () => {
    const low = catalogue({ events: table({ data: [storedEvent] }), organizers: table({ data: [{ id: "org-uuid", external_id: "org-1" }] }), import_diffs: table({ data: null }) });
    await runImport(db, input({ events: file({ ...eventRow, confidence: "0.5" }) }), opts);
    expect(low.events.update.mock.calls[0][0]).not.toHaveProperty("organizer_id");
    expect(diffRows(low.import_diffs)).toContainEqual(expect.objectContaining({ field: "organizer_id", after: "org-uuid", status: "pending" }));
    const linked = catalogue({ events: table({ data: [{ ...storedEvent, organizer_id: "org-uuid" }] }), organizers: table({ data: [{ id: "org-uuid", external_id: "org-1" }] }), import_diffs: table({ data: null }) });
    await runImport(db, input({ events: file(eventRow) }), opts);
    expect(diffRows(linked.import_diffs).map((r: any) => r.field)).not.toContain("organizer_id");
  });

  it("an organizer in the same file is linked too, and one nobody knows is reported", async () => {
    const both = catalogue({ events: table({ data: [] }), organizers: table({ data: [] }, { data: { id: "made-uuid" } }) });
    await runImport(db, input({ events: file(eventRow), organizers: file({ organizer_id: "org-1", organizer_name: "Leeds Ideas" }) }), opts);
    expect(both.events.insert).toHaveBeenCalledWith(expect.objectContaining({ organizer_id: "made-uuid" }));
    const unknown = catalogue({ events: table({ data: [] }), organizers: table({ data: [] }) });
    const result = await runImport(db, input({ events: file(eventRow) }), opts);
    expect(unknown.events.insert).toHaveBeenCalledWith(expect.objectContaining({ organizer_id: null }));
    expect(result.problems).toEqual([expect.objectContaining({ key: "x-1", problem: expect.stringContaining('"org-1", which is not in the catalogue') })]);
  });
});

describe("ASTRA-9 and ASTRA-26 a call and its event stay one fact", () => {
  const event = { id: "event-uuid", tedx_event_id: "x-1", application_status: "open", application_deadline: "2027-01-31", form_url: "https://old.example/form", deadline_timezone_status: "unknown" };
  const call = { id: "call-row", call_id: "x-1-2027", event_id: "event-uuid", call_status: "open", deadline: "2027-01-31", application_form_url: "https://old.example/form", confidence: 0.9, needs_review: false };
  const callRow = { call_id: "x-1-2027", tedx_event_id: "x-1", call_status: "open", deadline: "2027-02-15", application_form_url: "https://new.example/form", confidence: "0.9", curator_verified: "yes" };

  it("a call that belongs to another event is not compared or written: the move is queued once", async () => {
    const tables = catalogue({ application_calls: table({ data: [{ ...call, event_id: "other-event-uuid" }] }), events: table({ data: event }), import_diffs: table({ data: null }) });
    const result = await runImport(db, input({ calls: file(callRow) }), opts);
    expect(rpcCalls("apply_call_import")).toEqual([]);
    for (const t of [tables.events, tables.application_calls]) { expect(t.update).not.toHaveBeenCalled(); expect(t.insert).not.toHaveBeenCalled(); }
    expect(diffRows(tables.import_diffs)).toEqual([expect.objectContaining({ entity: "call", record_key: "x-1-2027", field: "event_id", before: "other-event-uuid", after: "event-uuid", status: "pending", decided_at: null })]);
    expect(result).toMatchObject({ pending: 1, auto: 0 });
    expect(result.problems[0].problem).toContain("belongs to another event");
  });

  it("the event and the call are compared each on its own: a stale call under an updated event is still a change", () => {
    const incoming = toCall(callRow, 2, []) as CallRecord;
    const live = { call_status: "open", deadline: "2027-02-15", application_form_url: "https://new.example/form" };   // an earlier import updated the event only
    const items = diffCall("x-1-2027", incoming, live, call, ["call_status", "deadline", "application_form_url", "deadline_timezone_status"], ["deadline_timezone_status"]);
    expect(items).toEqual([
      { entity: "call", key: "x-1-2027", field: "application_form_url", before: "https://new.example/form", after: "https://new.example/form", callBefore: ["https://old.example/form"], confidence: 0.9, auto: true },
      { entity: "call", key: "x-1-2027", field: "deadline", before: "2027-02-15", after: "2027-02-15", callBefore: ["2027-01-31"], confidence: 0.9, auto: true },
    ]);
    // Unverified, a deadline always waits for a person; both sides in step is no change at all.
    expect(diffCall("x-1-2027", { ...incoming, curator_verified: false }, live, call, ["deadline"], []).find((i) => i.field === "deadline")).toMatchObject({ auto: false });
    expect(diffCall("x-1-2027", incoming, live, { ...call, deadline: "2027-02-15", application_form_url: "https://new.example/form" }, ["call_status", "deadline", "application_form_url"], [])).toEqual([]);
    expect(CALL_FIELDS).toContain("deadline");
  });

  it("that repair, and any approved change, is one database call carrying the event patch and the call patch", async () => {
    const tables = catalogue({ application_calls: table({ data: [call] }), events: table({ data: { ...event, application_deadline: "2027-02-15" } }), import_diffs: table({ data: null }) });
    const result = await runImport(db, input({ calls: file(callRow) }), opts);
    expect(rpcCalls("apply_call_import")).toEqual([{
      p_call_id: "x-1-2027", p_event: "event-uuid", p_run: "run", p_insert: false,
      p_event_patch: { application_deadline: "2027-02-15", form_url: "https://new.example/form", curator_verified: true, needs_review: false, last_verified_at: opts.now.toISOString() },
      p_call_patch: { deadline: "2027-02-15", application_form_url: "https://new.example/form" },
      p_expected: expect.any(Object),
    }]);
    // Nothing is written to either table outside that call.
    for (const t of [tables.events, tables.application_calls]) { expect(t.update).not.toHaveBeenCalled(); expect(t.insert).not.toHaveBeenCalled(); }
    expect(result).toMatchObject({ auto: 2, pending: 0 });
  });

  it("if that call fails nothing was half-written and the import stops", async () => {
    const tables = catalogue({ application_calls: table({ data: [call] }), events: table({ data: event }), import_diffs: table({ data: null }) });
    mocks.rpc.mockImplementation(async (name: string) => (name === "apply_call_import" ? { data: null, error: { message: "check constraint" } } : { data: null, error: null }));
    await expect(runImport(db, input({ calls: file(callRow) }), opts)).rejects.toThrow("Could not save call x-1-2027: check constraint");
    expect(tables.events.update).not.toHaveBeenCalled();
    expect(tables.application_calls.update).not.toHaveBeenCalled();
  });

  it("a conflict found by the database leaves the changes waiting for a curator", async () => {
    // The first read is the list read at the start; the later ones (the tries again) read the one call.
    const tables = catalogue({ application_calls: table({ data: [call] }, { data: call }), events: table({ data: event }), import_diffs: table({ data: null }) });
    mocks.rpc.mockImplementation(async (name: string) => ({ data: name === "apply_call_import" ? "conflict" : null, error: null }));
    const result = await runImport(db, input({ calls: file(callRow) }), opts);
    expect(result).toMatchObject({ auto: 0, pending: 2 });
    expect(diffRows(tables.import_diffs).every((r: any) => r.status === "pending")).toBe(true);
    expect(result.problems[0].problem).toContain("wait in the Diff tab");
  });

  it("a new call is inserted by the same database call, seeded from what the event publishes", async () => {
    catalogue({ application_calls: table({ data: [] }), events: table({ data: event }), import_diffs: table({ data: null }) });
    await runImport(db, input({ calls: file({ ...callRow, curator_verified: "", confidence: "0.4" }) }), opts);
    const [args] = rpcCalls("apply_call_import");
    expect(args).toMatchObject({ p_call_id: "x-1-2027", p_event: "event-uuid", p_insert: true, p_event_patch: {} });
    // Low confidence: the incoming deadline and form wait; the call starts with the published ones.
    expect(args.p_call_patch).toMatchObject({ call_status: "open", deadline: "2027-01-31", application_form_url: "https://old.example/form" });
    expect(args.p_call_patch).not.toHaveProperty("deadline_timezone_status");
  });
});

describe("ASTRA-44 a new record is counted once", () => {
  it("one new call is new, not new and changed", () => {
    const incoming = toCall({ tedx_event_id: "x-1", call_status: "open", deadline: "2027-02-15", confidence: "0.9" }, 2, []) as CallRecord;
    const items = diffCall(incoming.call_id, incoming, { call_status: "unknown", deadline: null }, null, ["call_status", "deadline"], []);
    expect(items.map((i) => i.field)).toEqual(expect.arrayContaining(["*", "call_status", "deadline"]));
    expect(summarize(items, [incoming.call_id], [], 0)).toEqual({ total: 1, new: 1, changed: 0, unchanged: 0, expired: 0, errors: 0 });
  });
  it("the categories never add up to more than the rows that came in", () => {
    const item = (entity: DiffItem["entity"], key: string, field: string): DiffItem => ({ entity, key, field, before: null, after: "x", confidence: null, auto: true });
    const items = [item("call", "new-call", "*"), item("call", "new-call", "deadline"), item("event", "changed-event", "theme"), item("event", "changed-event", "venue"), item("event", "new-event", "*")];
    const summary = summarize(items, ["new-call", "changed-event", "new-event", "same-event"], [], 1);
    expect(summary).toEqual({ total: 4, new: 2, changed: 1, unchanged: 1, expired: 0, errors: 1 });
    expect(summary.new + summary.changed + summary.unchanged).toBe(summary.total);
  });
});

describe("ASTRA-45 a curator decision is a success only when the database made it", () => {
  // Since migration 34 the decision is stored for the pair by keep_both_events, which also clears the review flag
  // of each event only when no other pair of that event is waiting. The action never writes the flag itself.
  it("keep both: an error and a pair that was already settled are both reported", async () => {
    mocks.rpc.mockResolvedValue({ data: null, error: { message: "permission denied" } });
    expect(await keepBoth("flagged", "candidate")).toEqual({ ok: false, code: "SAVE_FAILED", message: "Could not save the decision. Try again." });
    expect(mocks.revalidate).not.toHaveBeenCalled();
    mocks.rpc.mockResolvedValue({ data: false, error: null });
    expect(await keepBoth("flagged", "candidate")).toMatchObject({ ok: false, code: "CONFLICT", message: expect.stringContaining("Already decided or not found") });
  });
  it("keep both: the decision is stored for the pair in the database, and no review flag is written from here", async () => {
    mocks.rpc.mockResolvedValue({ data: true, error: null });
    expect(await keepBoth("flagged", "candidate")).toEqual({ ok: true });
    expect(mocks.rpc).toHaveBeenCalledExactlyOnceWith("keep_both_events", { p_event: "flagged", p_other: "candidate", p_actor: "curator" });
    expect(mocks.from).not.toHaveBeenCalled();
    expect(mocks.revalidate).toHaveBeenCalledWith("/curate");
  });
  it("resolve report: an error and a report that is no longer open are both reported", async () => {
    mocks.from.mockReturnValue(table({ data: null, error: { message: "timeout" } }));
    expect(await resolveReport("report", "resolved")).toMatchObject({ ok: false, code: "SAVE_FAILED" });
    expect(mocks.revalidate).not.toHaveBeenCalled();
    mocks.from.mockReturnValue(table({ data: null }));
    expect(await resolveReport("report", "dismissed")).toMatchObject({ ok: false, code: "CONFLICT" });
    expect(await resolveReport("report", "deleted" as "resolved")).toMatchObject({ ok: false, code: "INVALID" });
  });
  it("resolve report: closes an open report and names who closed it", async () => {
    const reports = table({ data: { id: "report" } });
    mocks.from.mockReturnValue(reports);
    expect(await resolveReport("report", "resolved")).toEqual({ ok: true });
    expect(reports.update).toHaveBeenCalledWith(expect.objectContaining({ status: "resolved", resolved_by: "curator" }));
    expect(reports.eq).toHaveBeenCalledWith("id", "report");
    expect(reports.eq).toHaveBeenCalledWith("status", "open");
  });
});
