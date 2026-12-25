import { beforeEach, describe, expect, it, vi } from "vitest";
import type { SupabaseClient } from "@supabase/supabase-js";

// Astra 6.3 audit, group D (catalogue and curator): A1-M14, A2-M24 to A2-M31, A2-L4, A2-L5.

const mocks = vi.hoisted(() => ({ from: vi.fn(), rpc: vi.fn(), revalidate: vi.fn(), syncAll: vi.fn(), adminFrom: vi.fn(), adminRpc: vi.fn(), authorized: { current: true }, serverFrom: vi.fn(), serverRpc: vi.fn() }));
vi.mock("next/cache", () => ({ revalidatePath: mocks.revalidate }));
vi.mock("@/lib/supabase/server", () => ({ currentUser: async () => ({ id: "curator" }), supabaseServer: async () => ({ from: mocks.serverFrom, rpc: mocks.serverRpc }) }));
vi.mock("@/lib/supabase/admin", () => ({ supabaseAdmin: () => ({ from: mocks.adminFrom, rpc: mocks.adminRpc }) }));
vi.mock("@/lib/ai/server", () => ({ runActionForUser: vi.fn() }));
vi.mock("@/lib/roles", () => ({ assertCurator: async () => ({ userId: "curator" }), currentRole: async () => ({ role: "curator" }) }));
vi.mock("@/lib/security/cron", () => ({ cronAuthorized: () => mocks.authorized.current }));
vi.mock("@/lib/catalogue/sync", async (orig) => ({ ...(await orig<typeof import("@/lib/catalogue/sync")>()), syncAllEnabled: (...a: unknown[]) => mocks.syncAll(...a) }));

import { diffCall } from "@/lib/catalogue/diff";
import { runImport, type ImportInput } from "@/lib/catalogue/import";
import { toCall, type CallRecord } from "@/lib/catalogue/normalize";
import { organizerSearchFilter, eventSearchFilter, pageNumber, ORGANIZER_PAGE_SIZE } from "@/lib/catalogue/search";
import { nearYouHref } from "@/lib/catalogue/links";
import { loadOrganizerPage } from "@/lib/catalogue/organizers";
import { finished } from "@/lib/catalogue/sync";
import { mergeEvents, syncNow, verifyEvent } from "@/app/(app)/curate/actions";
import { GET as sheetSync } from "@/app/api/cron/sheet-sync/route";
import { POST as decideClaim } from "@/app/api/curate/claims/[claimId]/decide/route";

type Result = { data: unknown; error: { message: string; code?: string } | null };
function table(...results: Partial<Result>[]) {
  const queue = results.map((r) => ({ data: r.data ?? null, error: r.error ?? null }));
  const next = () => (queue.length > 1 ? queue.shift()! : queue[0] ?? { data: null, error: null });
  const t: Record<string, any> = {};
  for (const method of ["select", "eq", "in", "order", "limit", "update", "insert", "upsert", "delete", "or", "range", "not"]) t[method] = vi.fn(() => t);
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
const sheetOpts = { ...opts, kind: "google_sheet" as const, sourceId: "src-1" };
const file = (...rows: Record<string, string>[]) => ({ headers: Object.keys(rows[0]), rows });
const input = (parts: Partial<ImportInput>): ImportInput => ({ events: null, organizers: null, calls: null, ...parts });
const diffRows = (diffs: ReturnType<typeof table>) => diffs.insert.mock.calls.flatMap(([rows]: [any[]]) => rows);
const rpcCalls = (name: string) => mocks.rpc.mock.calls.filter(([rpc]) => rpc === name).map(([, args]) => args);

beforeEach(() => {
  vi.resetAllMocks();
  mocks.authorized.current = true;
  mocks.rpc.mockImplementation(async (name: string) => ({ data: name === "apply_call_import" ? "ok" : name === "begin_sheet_event_snapshot" ? true : null, error: null }));
});

const event = { id: "event-uuid", tedx_event_id: "x-1", name: "TEDxLeeds", application_status: "open", application_deadline: "2027-01-31", form_url: "https://old.example/form", deadline_timezone_status: "unknown", curated_overrides: {} };
const call = { id: "call-row", call_id: "x-1-2027", event_id: "event-uuid", call_status: "open", deadline: "2027-01-31", application_form_url: "https://old.example/form", confidence: 0.9, needs_review: false };
const callRow = { call_id: "x-1-2027", tedx_event_id: "x-1", call_status: "open", deadline: "2027-02-15", application_form_url: "https://new.example/form", confidence: "0.9", curator_verified: "yes" };
const eventRow = { tedx_event_id: "x-1", event_name: "TEDxLeeds", start_date: "2027-03-14", city: "Leeds", country_code: "GB", confidence: "0.95", curator_verified: "yes" };

describe("A2-M26 a deadline a curator cleared stays cleared", () => {
  const incoming = (deadline: string) => toCall({ ...callRow, deadline, curator_verified: "yes" }, 2, []) as CallRecord;
  const live = { call_status: "open", deadline: null };
  const storedCall = { call_status: "open", deadline: "2027-01-31" };
  const cleared = { deadline: { value: null, by: "curator" } };
  it("the old sheet date is held, listed as kept, and never applied", () => {
    const kept: any[] = [];
    const items = diffCall("x-1-2027", incoming("2027-01-31"), live, storedCall, ["call_status", "deadline"], [], cleared, kept);
    expect(items.filter((i) => i.field === "deadline")).toEqual([]);
    expect(kept).toEqual([expect.objectContaining({ field: "deadline", kept: null, sheet: "2027-01-31" })]);
  });
  it("a new, different sheet date waits for a curator, even on a verified row", () => {
    const items = diffCall("x-1-2027", incoming("2027-03-01"), live, storedCall, ["call_status", "deadline"], [], cleared, []);
    expect(items.filter((i) => i.field === "deadline")).toEqual([expect.objectContaining({ field: "deadline", after: "2027-03-01", auto: false })]);
  });
});

describe("A1-M14 an import that meets a fresh correction tries again with what is stored now", () => {
  it("on conflict both rows are read again, the changes are worked out again, and the second try is checked against the new values", async () => {
    const corrected = { ...event, application_deadline: "2027-05-05", curated_overrides: { application_deadline: { value: "2027-05-05", by: "curator" } } };
    const tables = catalogue({ application_calls: table({ data: [call] }, { data: call }), events: table({ data: event }, { data: corrected }), import_diffs: table({ data: null }) });
    let n = 0;
    mocks.rpc.mockImplementation(async (name: string) => ({ data: name === "apply_call_import" ? (++n === 1 ? "conflict" : "ok") : null, error: null }));
    const result = await runImport(db, input({ calls: file(callRow) }), opts);
    const [first, second] = rpcCalls("apply_call_import");
    expect(first.p_expected.event).toMatchObject({ application_deadline: "2027-01-31", form_url: "https://old.example/form" });
    expect(first.p_expected.overrides).toEqual({});
    expect(first.p_expected.call).toMatchObject({ deadline: "2027-01-31", call_status: "open" });
    expect(second.p_expected.event.application_deadline).toBe("2027-05-05");
    expect(second.p_expected.overrides).toEqual(corrected.curated_overrides);
    // The curator's new deadline is an override now: the sheet's date no longer goes out as an approved change.
    expect(first.p_event_patch).toHaveProperty("application_deadline", "2027-02-15");
    expect(second.p_event_patch).not.toHaveProperty("application_deadline");
    expect(diffRows(tables.import_diffs)).toContainEqual(expect.objectContaining({ field: "deadline", status: "pending" }));
    expect(result.problems).toEqual([]);
  });
  it("three conflicts in a row queue the changes, as before", async () => {
    catalogue({ application_calls: table({ data: [call] }, { data: call }), events: table({ data: event }), import_diffs: table({ data: null }) });
    mocks.rpc.mockImplementation(async (name: string) => ({ data: name === "apply_call_import" ? "conflict" : null, error: null }));
    const result = await runImport(db, input({ calls: file(callRow) }), opts);
    expect(rpcCalls("apply_call_import")).toHaveLength(3);
    expect(result).toMatchObject({ auto: 0, pending: 2 });
  });
});

describe("A2-M27 a merged duplicate stays retired", () => {
  const merged = { ...event, id: "dup-uuid", tedx_event_id: "x-1", expired: true, merged_into: "keep-uuid" };
  const keeper = { ...event, id: "keep-uuid", tedx_event_id: "x-2" };
  it("a verified sheet row that says active changes nothing, is noted as ignored, and still counts as present in the sheet", async () => {
    const tables = catalogue({ events: table({ data: [merged] }), import_diffs: table({ data: null }), import_sources: table({ data: null }) });
    const result = await runImport(db, input({ events: file({ ...eventRow, expired: "no" }) }), sheetOpts);
    expect(rpcCalls("begin_sheet_event_snapshot")).toEqual([expect.objectContaining({ p_present_keys: ["x-1"] })]);
    expect(tables.events.update).not.toHaveBeenCalled();
    expect(tables.events.insert).not.toHaveBeenCalled();
    expect(tables.import_diffs.insert).not.toHaveBeenCalled();
    expect(result.notes).toEqual([expect.stringContaining("x-1: ignored")]);
    expect(result.problems).toEqual([]);
    expect(result.pending).toBe(0);
  });
  it("a call that names the merged event goes to the event that was kept, and no move back is queued", async () => {
    const tables = catalogue({ application_calls: table({ data: [{ ...call, event_id: "keep-uuid" }] }), events: table({ data: merged }, { data: keeper }), import_diffs: table({ data: null }) });
    const result = await runImport(db, input({ calls: file(callRow) }), opts);
    expect(rpcCalls("apply_call_import")).toEqual([expect.objectContaining({ p_event: "keep-uuid" })]);
    expect(diffRows(tables.import_diffs).map((r: any) => r.field)).not.toContain("event_id");
    expect(result.notes[0]).toContain("merged into x-2");
  });
  it("when the same import has a call for the kept event itself, the duplicate's call is ignored with a note", async () => {
    catalogue({ application_calls: table({ data: [] }), events: table({ data: merged }, { data: keeper }, { data: keeper }), import_diffs: table({ data: null }) });
    const other = { ...callRow, call_id: "x-2-2027", tedx_event_id: "x-2" };
    const result = await runImport(db, input({ calls: { headers: Object.keys(callRow), rows: [callRow, other] } }), opts);
    expect(rpcCalls("apply_call_import").map((a: any) => a.p_call_id)).toEqual(["x-2-2027"]);
    expect(result.notes.some((n) => n.includes("x-1-2027: ignored"))).toBe(true);
  });
});

describe("A2-M30 an extra column is a note, not a problem", () => {
  const withExtra = { ...eventRow, internal_notes: "hello" };
  it("presence is recorded, missing events expire, and the run says synced", async () => {
    const tables = catalogue({ events: table({ data: [] }), import_diffs: table({ data: null }), import_sources: table({ data: null }) });
    const result = await runImport(db, input({ events: file(withExtra) }), sheetOpts);
    expect(result.columnProblems).toEqual([]);
    expect(result.ignoredColumns).toEqual(["events tab: ignored columns internal_notes"]);
    expect(rpcCalls("begin_sheet_event_snapshot")).toHaveLength(1);
    expect(rpcCalls("expire_events_missing")).toHaveLength(1);
    expect(tables.import_sources.update).toHaveBeenCalledWith(expect.objectContaining({ last_status: "synced" }));
    expect(tables.crawler_runs.update.mock.calls[0][0].report.ignoredColumns).toEqual(["events tab: ignored columns internal_notes"]);
  });
  it("a missing required column still switches presence and expiry off", async () => {
    catalogue({ events: table({ data: [] }), import_sources: table({ data: null }) });
    const result = await runImport(db, input({ events: { headers: ["event_name"], rows: [{ event_name: "x" }] } }), sheetOpts);
    expect(result.columnProblems[0]).toContain("missing");
    expect(rpcCalls("begin_sheet_event_snapshot")).toHaveLength(0);
    expect(rpcCalls("expire_events_missing")).toHaveLength(0);
  });
});

describe("A2-M31 cleanup that fails is not success", () => {
  it("a failed expiry of past events or marking of stale calls makes the run partly finished in the report and the status", async () => {
    const tables = catalogue({ events: table({ data: [] }), import_diffs: table({ data: null }), import_sources: table({ data: null }) });
    mocks.rpc.mockImplementation(async (name: string) => ({ data: name === "begin_sheet_event_snapshot" ? true : null, error: name === "expire_past_events" ? { message: "boom" } : name === "mark_stale_calls" ? { message: "slow" } : null }));
    const result = await runImport(db, input({ events: file(eventRow) }), sheetOpts);
    expect(result.incomplete).toHaveLength(2);
    expect(tables.crawler_runs.update.mock.calls[0][0].report.incomplete).toHaveLength(2);
    expect(tables.import_sources.update.mock.calls[0][0].last_status).toMatch(/^partly finished: past events were not expired: boom; stale calls were not marked: slow/);
    expect(finished({ ok: true, result })).toBe(false);
  });
  it("a closing write that fails is reported too", async () => {
    const tables = catalogue({ events: table({ data: [] }), import_diffs: table({ data: null }), import_sources: table({ data: null }) });
    tables.import_sources.then = (done: any) => Promise.resolve({ data: null, error: { message: "denied" } }).then(done);
    const result = await runImport(db, input({ events: file(eventRow) }), sheetOpts);
    expect(result.incomplete).toEqual([expect.stringContaining("the source status was not saved: denied")]);
  });
  it("syncAllEnabled throws when the source list cannot be read", async () => {
    const t = table({ data: null, error: { message: "db down" } });
    const real = await vi.importActual<typeof import("@/lib/catalogue/sync")>("@/lib/catalogue/sync");
    await expect(real.syncAllEnabled({ from: () => t } as unknown as SupabaseClient)).rejects.toThrow("Could not read the list of sheet sources: db down");
  });
  const get = () => sheetSync(new Request("http://x/api/cron/sheet-sync"));
  it("the cron route answers 500 when the source list failed", async () => {
    mocks.syncAll.mockRejectedValue(new Error("Could not read the list of sheet sources: db down"));
    const res = await get();
    expect(res.status).toBe(500);
    expect(await res.json()).toMatchObject({ error: expect.stringContaining("db down"), sources: {} });
  });
  it("the cron route answers 500 when any source did not finish, with each source's result", async () => {
    const result = { runId: "r", summary: { total: 1 }, pending: 0, incomplete: [] as string[] };
    mocks.syncAll.mockResolvedValue({ a: { ok: true, result }, b: { ok: true, result: { ...result, incomplete: ["past events were not expired: boom"] } }, c: { ok: false, message: "tab missing" } });
    const res = await get();
    expect(res.status).toBe(500);
    const body = await res.json();
    expect(body.sources.a).toMatchObject({ ok: true, finished: true });
    expect(body.sources.b).toMatchObject({ ok: true, finished: false, incomplete: ["past events were not expired: boom"] });
    expect(body.sources.c).toMatchObject({ ok: false, message: "tab missing" });
  });
  it("and 200 when every source finished", async () => {
    mocks.syncAll.mockResolvedValue({ a: { ok: true, result: { runId: "r", summary: {}, pending: 0, incomplete: [] } } });
    expect((await get()).status).toBe(200);
  });
});

describe("A2-M26 the curator form clears a deadline on purpose", () => {
  it("sends the explicit clear, never a deadline with it", async () => {
    mocks.serverRpc.mockResolvedValue({ data: null, error: null });
    expect(await verifyEvent("e1", "open", null, "checked", true)).toEqual({ ok: true });
    expect(mocks.serverRpc).toHaveBeenCalledWith("verify_event", { p_event: "e1", p_status: "open", p_deadline: null, p_note: "checked", p_clear_deadline: true });
    expect(await verifyEvent("e1", "open", "2027-01-01", "", true)).toMatchObject({ ok: false, code: "INVALID" });
    await verifyEvent("e1", "open", "2027-01-01", "");
    expect(mocks.serverRpc).toHaveBeenLastCalledWith("verify_event", { p_event: "e1", p_status: "open", p_deadline: "2027-01-01", p_note: null, p_clear_deadline: false });
  });
  it("EVENT_MERGED and EVENT_ALREADY_MERGED are plain messages", async () => {
    mocks.serverRpc.mockResolvedValue({ data: null, error: { message: "EVENT_MERGED: this event was merged into another one" } });
    expect(await verifyEvent("e1", null, null, "")).toMatchObject({ ok: false, code: "EVENT_MERGED", message: expect.stringContaining("merged into another event") });
    mocks.serverRpc.mockResolvedValue({ data: null, error: { message: "EVENT_ALREADY_MERGED: x" } });
    const r = await mergeEvents("a", "b");
    expect(r).toMatchObject({ ok: false, code: "EVENT_ALREADY_MERGED", message: expect.stringContaining("already merged") });
    expect((r as any).message).not.toContain("EVENT_ALREADY_MERGED");
  });
});

describe("A2-M28 claims follow the merge", () => {
  const post = (decision = "approved") => decideClaim(new Request("http://x", { method: "POST", body: JSON.stringify({ decision }) }), { params: Promise.resolve({ claimId: "11111111-1111-1111-1111-111111111111" }) });
  it("tells the curator the request was applied to the event that was kept", async () => {
    mocks.adminFrom.mockImplementation((name: string) => table({ data: name === "organizer_claims" ? { event_id: "dup" } : { name: "TEDxKept" } }));
    mocks.adminRpc.mockResolvedValue({ data: { id: "c1", event_id: "kept", status: "approved" }, error: null });
    const body = await (await post()).json();
    expect(body).toMatchObject({ ok: true, movedToEvent: { id: "kept", name: "TEDxKept" }, message: expect.stringContaining("merged into TEDxKept") });
  });
  it("says nothing extra when the event did not change, and maps a missing event", async () => {
    mocks.adminFrom.mockImplementation(() => table({ data: { event_id: "same" } }));
    mocks.adminRpc.mockResolvedValue({ data: { id: "c1", event_id: "same" }, error: null });
    expect(await (await post()).json()).not.toHaveProperty("movedToEvent");
    mocks.adminRpc.mockResolvedValue({ data: null, error: { message: "CLAIM_EVENT_NOT_FOUND" } });
    const res = await post();
    expect(res.status).toBe(409);
    expect(await res.json()).toMatchObject({ error: "EVENT_NOT_FOUND" });
  });
});

describe("A2-M29 the organizer removal screen searches and pages on the server", () => {
  it("searches name, domain and external id, adds the id only for a whole id, and reads the page asked for", async () => {
    const orgs = table({ data: [{ id: "o51", name: "Org 51" }], count: 130 } as any);
    (orgs as any).then = (done: any) => Promise.resolve({ data: [{ id: "o51", name: "Org 51" }], count: 130, error: null }).then(done);
    mocks.from.mockImplementation((name: string) => name === "organizers" ? orgs : table({ data: [] }));
    const r = await loadOrganizerPage(db, "Leeds, (Ideas)", 2);
    expect(orgs.or).toHaveBeenCalledWith("name.ilike.%Leeds Ideas%,website_domain.ilike.%Leeds Ideas%,external_id.ilike.%Leeds Ideas%");
    expect(orgs.range).toHaveBeenCalledWith(ORGANIZER_PAGE_SIZE, ORGANIZER_PAGE_SIZE * 2 - 1);
    expect(r).toMatchObject({ ok: true, total: 130 });
    const id = "0b7a1c2e-1111-4222-8333-444455556666";
    expect(organizerSearchFilter(id)).toContain(`id.eq.${id}`);
    expect(organizerSearchFilter("example.com")).toContain("website_domain.ilike.%example_com%");
    expect(organizerSearchFilter("%%,()")).toBeNull();
    expect(ORGANIZER_PAGE_SIZE).toBeLessThanOrEqual(200);
  });
  it("a read that fails is reported, not shown as no organizers", async () => {
    const orgs = table();
    (orgs as any).then = (done: any) => Promise.resolve({ data: null, count: null, error: { message: "down" } }).then(done);
    mocks.from.mockImplementation(() => orgs);
    expect(await loadOrganizerPage(db, "", 1)).toEqual({ ok: false, what: "organizers" });
  });
  it("page numbers are safe", () => { expect(pageNumber("3")).toBe(3); expect(pageNumber("0")).toBe(1); expect(pageNumber("x")).toBe(1); expect(pageNumber(undefined)).toBe(1); });
});

describe("A2-L5 punctuation in a search matches the stored name", () => {
  it.each([
    ["O'Brien", "name.ilike.%O_Brien%,theme.ilike.%O_Brien%"],
    ["O’Brien", "name.ilike.%O_Brien%,theme.ilike.%O_Brien%"],
    ["Coca-Cola", "name.ilike.%Coca_Cola%,theme.ilike.%Coca_Cola%"],
    ["Women in Tech", "name.ilike.%Women in Tech%,theme.ilike.%Women in Tech%"],
    ["a,b)(c*d%e\"f\\g", "name.ilike.%abcdefg%,theme.ilike.%abcdefg%"],
  ])("%s", (typed, filter) => { expect(eventSearchFilter(typed)).toBe(filter); });
  it("nothing but punctuation is no filter at all, and the text is cut at 100 characters", () => {
    expect(eventSearchFilter("--- '''")).toBeNull();
    expect(eventSearchFilter("a".repeat(300))!.length).toBe(`name.ilike.%${"a".repeat(100)}%,theme.ilike.%${"a".repeat(100)}%`.length);
  });
});

describe("A2-L4 Near you changes only its own parameter", () => {
  it("keeps the other filters when turned on and off", () => {
    expect(nearYouHref({ country: "GB", deadline: "30", slot: "14", q: "O'Brien", all: "1" }, true)).toBe("/find/events?country=GB&deadline=30&slot=14&q=O%27Brien&all=1&local=1");
    expect(nearYouHref({ country: "GB", local: "1", deadline: "30" }, false)).toBe("/find/events?country=GB&deadline=30");
    expect(nearYouHref({ local: "1" }, false)).toBe("/find/events");
    expect(nearYouHref({}, true)).toBe("/find/events?local=1");
  });
});

describe("A2-M24, A2-M13 and A2-L5: the Event Finder load", () => {
  const now = new Date("2026-06-01T12:00:00Z");
  const row = (id: string, status: string, deadline: string | null, extra: Record<string, unknown> = {}) => ({ id, name: `Event ${id}`, city: "X", region: null, country_code: "GB", venue: null, lat: null, lng: null, event_type: "standard", event_date: "2026-11-01", theme: null, theme_history: [], application_status: status, application_deadline: deadline, deadline_time: null, deadline_timezone: null, deadline_timezone_status: "unknown", status_label: null, local_connection_required: null, pitch_video_required: null, talk_length_target: null, last_verified_at: "2026-05-20T00:00:00Z", source: "curator", curator_verified: true, expired: false, ...extra });
  const rows = [
    row("open-soon", "open", "2026-06-10"), row("open-nodeadline", "open", null), row("open-short", "open", "2026-06-10", { talk_length_target: "10 minutes" }),
    row("closed-nodeadline", "closed", null), row("closed-soon", "closed", "2026-06-08"), row("closed-far", "closed", "2026-09-01"), row("closed-short", "closed", "2026-06-08", { talk_length_target: "10 minutes" }),
  ];
  let orCalls: string[] = [];
  function fake(apps: unknown[] = []) {
    orCalls = [];
    mocks.serverRpc.mockResolvedValue({ data: true, error: null });
    mocks.serverFrom.mockImplementation((name: string) => {
      const data = name === "catalogue_events" ? rows : name === "applications" ? apps : name === "profiles" || name === "ideas" ? null : [];
      const b: any = {};
      for (const m of ["select", "eq", "ilike", "gte", "lte", "limit", "not", "order", "in"]) b[m] = () => b;
      b.or = (s: string) => { orCalls.push(s); return b; };
      b.maybeSingle = async () => ({ data, error: null });
      b.then = (res: any) => Promise.resolve({ data, error: null }).then(res);
      return b;
    });
  }
  const ids = (list: { eventId: string }[]) => list.map((r) => r.eventId).sort();
  it("the deadline filter applies to both lists, and an event without a deadline passes in neither", async () => {
    fake();
    const { loadFinder } = await vi.importActual<typeof import("@/lib/catalogue/load")>("@/lib/catalogue/load");
    const all = await loadFinder("u1", null, {}, now);
    expect(ids(all.watch)).toContain("closed-nodeadline");
    const data = await loadFinder("u1", null, { deadlineWithin: 14 }, now);
    expect(ids(data.apply)).toEqual(["open-short", "open-soon"]);
    expect(ids(data.watch)).toEqual(["closed-short", "closed-soon"]);
    expect(data.events.map((e) => e.id).sort()).toEqual(["closed-short", "closed-soon", "open-short", "open-soon"]);
  });
  it("the talk-length filter applies to both lists too", async () => {
    fake();
    const { loadFinder } = await vi.importActual<typeof import("@/lib/catalogue/load")>("@/lib/catalogue/load");
    const data = await loadFinder("u1", null, { slot: 18 }, now);
    expect(ids(data.apply)).not.toContain("open-short");
    expect(ids(data.watch)).not.toContain("closed-short");
    expect(ids(data.watch)).toContain("closed-soon");
    expect(data.events.map((e) => e.id)).not.toContain("closed-short");
  });
  it("the search passes the punctuation-safe filter to the database", async () => {
    fake();
    const { loadFinder } = await vi.importActual<typeof import("@/lib/catalogue/load")>("@/lib/catalogue/load");
    await loadFinder("u1", null, { q: "O’Brien" }, now);
    expect(orCalls).toContain("name.ilike.%O_Brien%,theme.ilike.%O_Brien%");
  });
  it("tracked means an application for this year: an earlier year's is a separate link", async () => {
    const year = now.getUTCFullYear();
    fake([
      { id: "old", event_id: "open-soon", status: "declined", cycle_year: year - 1, created_at: "2025-03-01T00:00:00Z" },
      { id: "cur", event_id: "open-nodeadline", status: "planned", cycle_year: year, created_at: "2026-02-01T00:00:00Z" },
      { id: "old2", event_id: "open-nodeadline", status: "declined", cycle_year: year - 1, created_at: "2025-03-01T00:00:00Z" },
    ]);
    const { loadFinder } = await vi.importActual<typeof import("@/lib/catalogue/load")>("@/lib/catalogue/load");
    const data = await loadFinder("u1", null, {}, now);
    expect(data.state.get("open-soon")).toMatchObject({ tracked: false, applicationId: null, earlier: [{ id: "old", label: "Earlier: 2025, declined" }] });
    expect(data.state.get("open-nodeadline")).toMatchObject({ tracked: true, applicationId: "cur", earlier: [{ id: "old2", label: "Earlier: 2025, declined" }] });
  });
});
