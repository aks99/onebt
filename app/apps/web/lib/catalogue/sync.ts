import type { SupabaseClient } from "@supabase/supabase-js";
import { accessToken, loadServiceAccount, readTab } from "./sheets";
import { rowsFromValues } from "./csv";
import { nothingImportable, rejectedFiles, runImport, type ImportResult } from "./import";

// Weekly Google Sheet sync (F1.2.16): one source row, three tabs, one import run. Called by the cron route
// every week and by "Sync now" in the Curator Console.

export type SyncOutcome = { ok: true; result: ImportResult } | { ok: false; message: string };

export async function syncSource(db: SupabaseClient, sourceId: string, actorId: string | null, fetchFn: typeof fetch = fetch): Promise<SyncOutcome> {
  const startedAt = new Date();
  const { data: src } = await db.from("import_sources").select("*").eq("id", sourceId).maybeSingle();
  if (!src) return { ok: false, message: "Source not found." };
  if (src.kind !== "google_sheet" || !src.google_sheet_id) return { ok: false, message: "This source is not a Google Sheet." };
  const sa = loadServiceAccount();
  if (!sa) return { ok: false, message: "GOOGLE_SERVICE_ACCOUNT_JSON is not set. Add the service account and share the sheet with its email." };
  try {
    const token = await accessToken(sa, fetchFn);
    const [events, organizers, calls] = await Promise.all([
      readTab(src.google_sheet_id, src.events_tab ?? "events", token, fetchFn),
      readTab(src.google_sheet_id, src.organizers_tab ?? "organizers", token, fetchFn),
      readTab(src.google_sheet_id, src.calls_tab ?? "application_calls", token, fetchFn),
    ]);
    if (!events.length) { await db.from("import_sources").update({ last_status: "events tab empty or missing" }).eq("id", sourceId); return { ok: false, message: `The "${src.events_tab ?? "events"}" tab is empty or missing.` }; }
    const input = { events: rowsFromValues(events), organizers: organizers.length ? rowsFromValues(organizers) : null, calls: calls.length ? rowsFromValues(calls) : null };
    // One tab with a wrong header row is skipped and the others still sync. When every tab is wrong nothing can be
    // imported, so no import run is recorded (it would replace the last real run as "the latest run"); the reason
    // is kept on the source instead.
    if (nothingImportable(input)) {
      const why = rejectedFiles(input, { events: `the "${src.events_tab ?? "events"}" tab`, organizers: `the "${src.organizers_tab ?? "organizers"}" tab`, calls: `the "${src.calls_tab ?? "application_calls"}" tab` }).join("; ");
      await db.from("import_sources").update({ last_status: `error: ${why}`.slice(0, 300) }).eq("id", sourceId);
      return { ok: false, message: `${why.charAt(0).toUpperCase()}${why.slice(1)}. Fix the header row in the sheet and sync again. Nothing was imported, and no import run was recorded.` };
    }
    const result = await runImport(db, input, { kind: "google_sheet", sourceId, label: `sheet ${new Date().toISOString().slice(0, 10)}`, actorId, startedAt });
    return { ok: true, result };
  } catch (e) {
    const message = e instanceof Error ? e.message : "Sync failed.";
    await db.from("import_sources").update({ last_status: `error: ${message.slice(0, 200)}` }).eq("id", sourceId);
    return { ok: false, message };
  }
}

// A source list that cannot be read is a failure, never "no sources": the scheduled job would report success and
// nothing would have been synced (A2-M31).
export async function syncAllEnabled(db: SupabaseClient) {
  const { data: sources, error } = await db.from("import_sources").select("id").eq("enabled", true).eq("kind", "google_sheet");
  if (error) throw new Error(`Could not read the list of sheet sources: ${error.message}`);
  const out: Record<string, SyncOutcome> = {};
  for (const s of sources ?? []) out[s.id] = await syncSource(db, s.id, null);
  return out;
}

/** A source finished when the import ran and none of its closing work failed. */
export function finished(o: SyncOutcome): boolean { return o.ok && o.result.incomplete.length === 0; }
