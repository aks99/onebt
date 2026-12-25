import { describe, expect, it } from "vitest";
import type { SupabaseClient } from "@supabase/supabase-js";
import { memoryDb } from "./recs-e-memory-db";
import { reconciliationOf, reconciliationText, runImport, type ImportInput } from "@/lib/catalogue/import";

// Realistic volume: over 200 organizers, over 800 eligible events, several spreadsheet sources, and repeat imports
// of a sheet that grew harmless extra columns. The fake keeps real rows in memory, so the second run proves that
// nothing is re-reported as changed.

const EVENT_HEADERS = ["tedx_event_id", "event_name", "start_date", "city", "country_code", "organizer_id", "curator_verified", "confidence"];
const ORG_HEADERS = ["organizer_id", "organizer_name", "website_domain", "city", "country_code", "needs_review"];
const FUTURE = "2027-09";

function sheet(source: number, organizers: number, events: number, extra: boolean): ImportInput {
  const orgRows = Array.from({ length: organizers }, (_, i) => ({ organizer_id: `s${source}-o${i}`, organizer_name: `Organizer ${source}-${i}`, website_domain: `o${source}-${i}.example`, city: "Leeds", country_code: "GB", needs_review: "no", ...(extra ? { internal_comment: `row ${i}` } : {}) }));
  const evRows = Array.from({ length: events }, (_, i) => ({ tedx_event_id: `s${source}-e${i}`, event_name: `TEDx Place ${source}-${i}`, start_date: `${FUTURE}-${String(1 + (i % 27)).padStart(2, "0")}`, city: "Leeds", country_code: "GB", organizer_id: `s${source}-o${i % organizers}`, curator_verified: "yes", confidence: "0.9", ...(extra ? { reviewed_by_intern: "A", sheet_color: "green" } : {}) }));
  const headers = (h: string[], more: string[]) => (extra ? [...h, ...more] : h);
  return { events: { headers: headers(EVENT_HEADERS, ["reviewed_by_intern", "sheet_color"]), rows: evRows }, organizers: { headers: headers(ORG_HEADERS, ["internal_comment"]), rows: orgRows }, calls: null };
}

const SOURCES = [1, 2, 3];
const NOW = new Date("2026-12-25T10:00:00Z");
const opts = (i: number) => ({ kind: "google_sheet" as const, sourceId: `source-${i}`, label: `sheet ${i}`, actorId: null, now: NOW });

describe("catalogue import at realistic volume", () => {
  it("imports 3 sources, 240 organizers and 840 events, and an identical repeat with extra columns changes nothing", async () => {
    const { db, tables } = memoryDb();
    const started = Date.now();
    let imported = 0;
    for (const s of SOURCES) { const r = await runImport(db, sheet(s, 80, 280, false), opts(s)); imported += r.summary.new; expect(r.incomplete).toEqual([]); }
    expect(tables.organizers).toHaveLength(240);
    expect(tables.events).toHaveLength(840);
    expect(imported).toBe(840 + 240);

    const before = JSON.stringify(tables.events.map((e) => ({ ...e, last_seen_at: undefined, crawler_run_id: undefined })));
    for (const s of SOURCES) {
      const again = await runImport(db, sheet(s, 80, 280, true), opts(s));
      expect(again.summary).toMatchObject({ new: 0, changed: 0, expired: 0, errors: 0 });
      expect(again.summary.unchanged).toBe(360);
      expect(again.pending).toBe(0);
      // The extra columns are a note, never a reason to skip anything.
      expect(again.ignoredColumns.join(" ")).toContain("reviewed_by_intern");
      expect(again.reconciliation).toEqual({ imported: 0, changed: 0, kept: 0, retired: 0, expired: 0, skipped: 0, failedCleanup: 0 });
      expect(reconciliationText(again.reconciliation)).toBe("Nothing changed.");
    }
    expect(tables.events).toHaveLength(840);
    expect(tables.organizers).toHaveLength(240);
    expect(JSON.stringify(tables.events.map((e) => ({ ...e, last_seen_at: undefined, crawler_run_id: undefined })))).toBe(before);
    expect(Date.now() - started).toBeLessThan(8000);
  });

  it("the run row stores the counts, and a run recorded before the counts existed still reads", async () => {
    const { db, tables } = memoryDb();
    await runImport(db, sheet(1, 30, 60, false), opts(1));
    const stored = tables.crawler_runs[0];
    expect(reconciliationOf(stored)).toEqual({ imported: 90, changed: 0, kept: 0, retired: 0, expired: 0, skipped: 0, failedCleanup: 0 });
    expect(reconciliationText(reconciliationOf(stored)!)).toBe("90 events or records newly imported.");
    expect(reconciliationOf({ report: { problems: [], incomplete: [] } })).toBeNull();
    expect(reconciliationOf({ report: null })).toBeNull();
    expect(reconciliationOf({})).toBeNull();
  });

  it("counts merged duplicates left retired, skipped rows and failed cleanup in plain words", async () => {
    const { db, tables } = memoryDb();
    await runImport(db, sheet(1, 5, 10, false), opts(1));
    tables.events[0].merged_into = tables.events[1].id;
    const input = sheet(1, 5, 10, false);
    input.events!.rows.push({ tedx_event_id: "", event_name: "", start_date: "", city: "", country_code: "", organizer_id: "", curator_verified: "", confidence: "" });
    const failing = { ...db, rpc: async (name: string) => (name === "expire_past_events" ? { data: null, error: { message: "timeout" } } : (db as any).rpc(name)) } as unknown as SupabaseClient;
    const r = await runImport(failing, input, opts(1));
    expect(r.reconciliation).toEqual({ imported: 0, changed: 0, kept: 0, retired: 1, expired: 0, skipped: 1, failedCleanup: 1 });
    expect(reconciliationText(r.reconciliation)).toBe("1 merged duplicate left retired, 1 row skipped, 1 cleanup step failed.");
    expect(reconciliationOf(tables.crawler_runs[1])).toEqual(r.reconciliation);
  });

  it("reads a run that stored only some of the counts without breaking", () => {
    expect(reconciliationOf({ report: { reconciliation: { imported: 2, changed: "x" } } })).toEqual({ imported: 2, changed: 0, kept: 0, retired: 0, expired: 0, skipped: 0, failedCleanup: 0 });
    expect(reconciliationText({ imported: 1, changed: 2, kept: 3, retired: 0, expired: 4, skipped: 0, failedCleanup: 0 })).toBe("1 event or record newly imported, 2 changed, 3 corrections made in the app kept as they are, 4 expired.");
  });
});
