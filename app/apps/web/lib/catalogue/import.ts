import type { SupabaseClient } from "@supabase/supabase-js";
import { checkColumns, remap, toCall, toEvent, toOrganizer, type CallRecord, type EventRecord, type OrganizerRecord, type RowProblem } from "./normalize";
import { EVENT_FIELDS, ORGANIZER_FIELDS, autoFor, diffCall, diffRecords, summarize, type DiffItem, type KeptField, type Overrides, type RunSummary } from "./diff";

// The import pipeline (6.2 F1.2.16, 12.5, S8.3). One function runs for a Google Sheet sync or a CSV upload:
// parse, check columns, diff against the catalogue, apply what is allowed to apply, queue the rest, expire
// what the sheet no longer lists, write the run row and the field-level diff items. The caller has already
// checked that the actor is a curator; the client runs with the service role.

export interface ImportInput {
  events: { headers: string[]; rows: Record<string, string>[] } | null;
  organizers: { headers: string[]; rows: Record<string, string>[] } | null;
  calls: { headers: string[]; rows: Record<string, string>[] } | null;
}
export interface ImportResult {
  runId: string; summary: RunSummary; problems: RowProblem[]; columnProblems: string[];
  pending: number; auto: number; expired: number;
  // Columns the sheet has that the import does not use: a note for the curator, never a reason to skip work (A2-M30).
  ignoredColumns: string[];
  // Plain notes about rows left alone, such as a row for an event that was merged into another one (A2-M27).
  notes: string[];
  // Work that did not finish after the rows were imported (expiring past events, marking stale calls, writing the
  // run). Empty when the run finished (A2-M31).
  incomplete: string[];
  reconciliation: Reconciliation;
}

// What a run did, in the words a curator uses. Stored in crawler_runs.report.reconciliation (jsonb, no SQL needed).
// "kept" are corrections made in the app that the sheet still disagrees with: they are preserved on purpose.
// "retired" are sheet rows skipped because their event was merged into another one.
export interface Reconciliation { imported: number; changed: number; kept: number; retired: number; expired: number; skipped: number; failedCleanup: number }

const plural = (n: number, one: string, many: string) => `${n} ${n === 1 ? one : many}`;
/** One plain sentence for a run. Zero counts are left out, so a quiet run reads "Nothing changed." */
export function reconciliationText(r: Reconciliation): string {
  const parts = [
    r.imported ? `${plural(r.imported, "event or record", "events or records")} newly imported` : "",
    r.changed ? `${r.changed} changed` : "",
    r.kept ? `${plural(r.kept, "correction", "corrections")} made in the app kept as they are` : "",
    r.retired ? `${plural(r.retired, "merged duplicate", "merged duplicates")} left retired` : "",
    r.expired ? `${r.expired} expired` : "",
    r.skipped ? `${plural(r.skipped, "row", "rows")} skipped` : "",
    r.failedCleanup ? `${plural(r.failedCleanup, "cleanup step", "cleanup steps")} failed` : "",
  ].filter(Boolean);
  return parts.length ? `${parts.join(", ")}.` : "Nothing changed.";
}

/** The counts of a stored run. Runs recorded before the counts existed have none, and give null. */
export function reconciliationOf(run: { report?: unknown }): Reconciliation | null {
  const r = (run.report as { reconciliation?: Partial<Reconciliation> } | null)?.reconciliation;
  if (!r || typeof r !== "object") return null;
  const n = (v: unknown) => (typeof v === "number" && Number.isFinite(v) ? v : 0);
  return { imported: n(r.imported), changed: n(r.changed), kept: n(r.kept), retired: n(r.retired), expired: n(r.expired), skipped: n(r.skipped), failedCleanup: n(r.failedCleanup) };
}

// Files whose header row lacks a required column, as plain sentences ("events.csv is missing the column(s) name").
// A CSV upload checks this before anything is written: a rejected file must not become an import run, or it would
// replace the last real run as "the latest run" on the Import runs and Diff tabs.
export function rejectedFiles(input: ImportInput, names: { events: string; organizers: string; calls: string } = { events: "events.csv", organizers: "organizers.csv", calls: "application_calls.csv" }): string[] {
  const out: string[] = [];
  const check = (file: ImportInput["events"], kind: "events" | "organizers" | "calls", name: string) => {
    if (!file) return;
    const c = checkColumns(file.headers, kind);
    if (!c.ok) out.push(`${name} is missing the column(s) ${c.missingRequired.join(", ")}`);
  };
  check(input.events, "events", names.events); check(input.organizers, "organizers", names.organizers); check(input.calls, "calls", names.calls);
  return out;
}

/** True when every file or tab that was supplied has a wrong header row, so nothing at all could be imported. */
export function nothingImportable(input: ImportInput): boolean {
  const supplied = [input.events, input.organizers, input.calls].filter(Boolean).length;
  return supplied > 0 && rejectedFiles(input).length === supplied;
}

// A run recorded before uploads were checked first (or by an older sync): no rows, and a header row that lacked a
// required column. It imported nothing, so the Curator Console does not treat it as "the latest run".
export function isRejectedRun(run: { rows_total?: number | null; report?: unknown }): boolean {
  if (Number(run.rows_total ?? 0) > 0) return false;
  const cp = (run.report as { columnProblems?: unknown } | null)?.columnProblems;
  return Array.isArray(cp) && cp.some((p) => typeof p === "string" && p.includes(": missing "));
}

export async function runImport(db: SupabaseClient, input: ImportInput, opts: { kind: "google_sheet" | "csv_upload"; sourceId: string | null; label: string; actorId: string | null; now?: Date; startedAt?: Date }): Promise<ImportResult> {
  if (opts.kind === "google_sheet" && !opts.sourceId) throw new Error("A Google Sheet import requires a source.");
  const now = opts.now ?? new Date();
  const provenance = { source: opts.kind, import_source_id: opts.kind === "google_sheet" ? opts.sourceId : null };
  const problems: RowProblem[] = [];
  const columnProblems: string[] = [];
  const ignoredColumns: string[] = [];
  const notes: string[] = [];
  const { data: run, error: runErr } = await db.from("crawler_runs").insert({ source_id: opts.sourceId, kind: opts.kind, run_label: opts.label, triggered_by: opts.actorId, started_at: (opts.startedAt ?? now).toISOString() }).select("id").single();
  if (runErr || !run) throw new Error(`could not start the run: ${runErr?.message}`);
  const runId = run.id as string;

  // --- parse -----------------------------------------------------------
  const events: EventRecord[] = [], organizers: OrganizerRecord[] = [], calls: CallRecord[] = [];
  if (input.events) {
    const c = checkColumns(input.events.headers, "events");
    if (!c.ok) columnProblems.push(`events tab: missing ${c.missingRequired.join(", ")}`);
    else input.events.rows.forEach((r, i) => { const e = toEvent(remap(r, c.mapped), i + 2, problems); if (e) events.push(e); });
    // Call columns folded into the events file (call_status, deadline, form link) are read further down, so they are not "ignored".
    const callHeaders = new Set(input.calls ? [] : Object.keys(checkColumns(input.events.headers, "calls").mapped));
    const ignored = c.unknown.filter((h) => !callHeaders.has(h));
    // A2-M30: an extra column is a note. Only a missing required column makes the event list unreliable.
    if (ignored.length) ignoredColumns.push(`events tab: ignored columns ${ignored.join(", ")}`);
  }
  if (input.organizers) {
    const c = checkColumns(input.organizers.headers, "organizers");
    if (!c.ok) columnProblems.push(`organizers tab: missing ${c.missingRequired.join(", ")}`);
    else input.organizers.rows.forEach((r, i) => { const o = toOrganizer(remap(r, c.mapped), i + 2, problems); if (o) organizers.push(o); });
  }
  if (input.calls) {
    const c = checkColumns(input.calls.headers, "calls");
    if (!c.ok) columnProblems.push(`application_calls tab: missing ${c.missingRequired.join(", ")}`);
    else input.calls.rows.forEach((r, i) => { const k = toCall(remap(r, c.mapped), i + 2, problems); if (k) calls.push(k); });
  }
  // Calls folded into the events tab (deadline, call_status columns present on events rows) are accepted too.
  if (input.events && !input.calls) {
    const c = checkColumns(input.events.headers, "calls");
    const hasCallCols = Object.values(c.mapped).some((k) => ["call_status", "deadline", "application_form_url", "ai_policy"].includes(k));
    if (hasCallCols) input.events.rows.forEach((r, i) => { const m = remap(r, c.mapped); if (m.call_status || m.deadline || m.application_form_url || m.ai_policy) { const k = toCall(m, i + 2, problems); if (k) calls.push(k); } });
  }

  const eventRowsValid = events.length === (input.events?.rows.length ?? 0);

  // --- current state --------------------------------------------------------
  const eventKeys = events.map((e) => e.tedx_event_id);
  if (opts.kind === "google_sheet" && opts.sourceId && input.events && !columnProblems.some((p) => p.startsWith("events tab:"))) {
    const { data: current, error } = await db.rpc("begin_sheet_event_snapshot", {
      p_run: runId, p_source: opts.sourceId, p_present_keys: eventKeys,
    });
    if (error) throw new Error(`Could not record sheet presence: ${error.message}`);
    if (!current) throw new Error("A newer run superseded this sheet sync.");
  }
  // Every organizer this import names: the rows in the organizers file, and the organizer each event row points to.
  // An events-only file must still find the organizer that is already in the catalogue (ASTRA-25).
  const organizerKeys = Array.from(new Set([...organizers.map((o) => o.external_id), ...events.map((e) => e.organizer_external_id).filter((id): id is string => !!id)]));
  const [{ data: curEvents, error: eventLoadError }, { data: curOrgs, error: organizerLoadError }, { data: curCalls, error: callLoadError }] = await Promise.all([
    eventKeys.length ? db.from("events").select("*").in("tedx_event_id", eventKeys) : Promise.resolve({ data: [] as any[], error: null }),
    organizerKeys.length ? db.from("organizers").select("*").in("external_id", organizerKeys) : Promise.resolve({ data: [] as any[], error: null }),
    calls.length ? db.from("application_calls").select("*").in("call_id", calls.map((k) => k.call_id)) : Promise.resolve({ data: [] as any[], error: null }),
  ]);
  // A catalogue that cannot be read is not an empty catalogue: every row would be taken for new and written again.
  if (eventLoadError) throw new Error(`Could not read existing events: ${eventLoadError.message}`);
  if (organizerLoadError) throw new Error(`Could not read existing organizers: ${organizerLoadError.message}`);
  if (callLoadError) throw new Error(`Could not read existing calls: ${callLoadError.message}`);
  const curEventBy = new Map(((curEvents ?? []) as any[]).map((e) => [e.tedx_event_id, e]));
  const curOrgBy = new Map(((curOrgs ?? []) as any[]).map((o) => [o.external_id, o]));
  const curCallBy = new Map(((curCalls ?? []) as any[]).map((k) => [k.call_id, k]));

  const items: DiffItem[] = [];
  // Fields a person set that the sheet still has an older value for (P2-M5): left alone, and listed in the run report.
  const kept: KeptField[] = [];
  let retired = 0;

  // --- organizers: diff and apply --------------------------------------------------
  // Organizers first so events can link to them. The map starts from the catalogue, so an organizer that is not in
  // this file still resolves.
  const orgIdByExternal = new Map<string, string>(((curOrgs ?? []) as any[]).filter((o) => o?.external_id && o?.id).map((o) => [o.external_id as string, o.id as string]));
  for (const o of organizers) {
    const cur = curOrgBy.get(o.external_id) as any;
    // organizer facts carry no member-facing status; apply them (a "__clear__" still waits for a person)
    const changes = diffRecords("organizer", o.external_id, o as any, cur ?? null, ORGANIZER_FIELDS as any, true);
    items.push(...changes);
    let organizerId: string | null = cur?.id ?? null;
    if (!cur) {
      // New: the defaults are given here, once.
      const row = { external_id: o.external_id, name: o.name, name_key: o.name_key, website_domain: o.website_domain, website_url: o.website_url, city: o.city, country_code: o.country_code,
        instagram: o.instagram, linkedin_page: o.linkedin_page, facebook_page: o.facebook_page, x_handle: o.x_handle, youtube_channel: o.youtube_channel, licensee_name: o.licensee_name,
        confidence: o.confidence, needs_review: o.needs_review ?? false };
      let { data, error } = await db.from("organizers").insert(row).select("id").single();
      // Another import added it a moment ago: use that row and leave what it holds.
      if (error?.code === "23505") ({ data, error } = await db.from("organizers").select("id").eq("external_id", o.external_id).single());
      if (error || !data) { problems.push({ row: 0, key: o.external_id, problem: `organizer not saved: ${error?.message}` }); continue; }
      organizerId = data.id as string;
    } else {
      // Known: only what the file supplies and what differs is written. A column the file leaves blank keeps its
      // stored value (ASTRA-8); writing the whole row would replace it with nothing.
      const patch: Record<string, unknown> = Object.fromEntries(changes.filter((d) => d.auto && d.field !== "*").map((d) => [d.field, d.after]));
      if ("name" in patch) patch.name_key = o.name_key;
      if (Object.keys(patch).length) {
        const { error } = await db.from("organizers").update(patch).eq("id", cur.id);
        if (error) { problems.push({ row: 0, key: o.external_id, problem: `organizer not saved: ${error.message}` }); continue; }
      }
    }
    if (!organizerId) continue;
    orgIdByExternal.set(o.external_id, organizerId);
    if (o.contact) {
      // Only the contact fields the file supplies are sent: an upsert changes just the columns it is given, so a
      // stored name or form link is not emptied by a row that carries only an email.
      const supplied = Object.fromEntries(Object.entries({ public_contact_email: o.contact.email, public_contact_role: o.contact.role, public_contact_name: o.contact.name, contact_form_url: o.contact.form_url }).filter(([, v]) => v != null));
      const { error: contactError } = await db.from("organizer_contacts").upsert({ organizer_id: organizerId, ...supplied,
        contact_source_url: o.contact.source_url ?? "", contact_seen_at: o.contact.seen_at ?? now.toISOString(), lawful_basis_note: "publicly posted for contact" }, { onConflict: "organizer_id" });
      if (contactError) problems.push({ row: 0, key: o.external_id, problem: `organizer contact not saved: ${contactError.message}` });
    }
  }

  // --- events: diff ---------------------------------------------------------------
  // needs_review on an unverified event is the app's own flag: every unverified event is stored with it set (see the
  // inserts below) until a curator verifies it. A file that leaves the column blank or says "no" for such a row is
  // not asking for a change, so it must not come back as a pending "needs_review: true to false" on every sync.
  const ownFlag = (e: EventRecord) => (it: DiffItem) => !(it.field === "needs_review" && e.curator_verified !== true && it.after === false);
  for (const e of events) {
    const cur = (curEventBy.get(e.tedx_event_id) as any) ?? null;
    // A2-M27: a merged duplicate stays retired. Nothing from its sheet row is compared or applied; its presence in the
    // sheet still counted above, so the sheet snapshot is complete.
    if (cur?.merged_into) { retired++; notes.push(`${e.tedx_event_id}: ignored. This event was merged into another event, so its sheet row changes nothing.`); continue; }
    const verified = e.curator_verified === true;
    items.push(...diffRecords("event", e.tedx_event_id, e as any, cur, EVENT_FIELDS as any, verified).filter(ownFlag(e)));
    if (!e.organizer_external_id) continue;
    const organizerId = orgIdByExternal.get(e.organizer_external_id) ?? null;
    if (!organizerId) { problems.push({ row: 0, key: e.tedx_event_id, problem: `event names the organizer "${e.organizer_external_id}", which is not in the catalogue; the event is left without that link` }); continue; }
    // The link is a field like any other: an event imported before its organizer, or apart from it, gets it back.
    if (cur && (cur.organizer_id ?? null) !== organizerId) {
      items.push({ entity: "event", key: e.tedx_event_id, field: "organizer_id", before: cur.organizer_id ?? null, after: organizerId, confidence: e.confidence, auto: autoFor("organizer_id", verified, e.confidence, cur.organizer_id ?? null, organizerId) });
    }
  }

  // --- events: apply ---------------------------------------------------------------
  let auto = 0, pending = 0;
  const autoByKey = new Map<string, Set<string>>();
  for (const it of items) { if (it.auto) { auto++; const s = autoByKey.get(`${it.entity}:${it.key}`) ?? new Set(); s.add(it.field); autoByKey.set(`${it.entity}:${it.key}`, s); } else pending++; }

  for (const e of events) {
    const cur = curEventBy.get(e.tedx_event_id) as any;
    if (cur?.merged_into) continue;
    const allowed = autoByKey.get(`event:${e.tedx_event_id}`);
    const verified = e.curator_verified === true;
    const isNew = !cur;
    if (isNew && !allowed?.has("*")) {
      // New, unverified, low confidence: stored for the queue but not published to members.
      const { error } = await db.from("events").insert({ ...newEventRow(e, orgIdByExternal, runId, now), ...provenance, curator_verified: false, needs_review: true });
      if (error) throw new Error(`Could not save event ${e.tedx_event_id}: ${error.message}`);
      continue;
    }
    if (isNew) { const { error } = await db.from("events").insert({ ...newEventRow(e, orgIdByExternal, runId, now), ...provenance, curator_verified: verified, needs_review: !verified, last_verified_at: verified ? now.toISOString() : null, verified_by: verified ? opts.actorId : null });
      if (error) throw new Error(`Could not save event ${e.tedx_event_id}: ${error.message}`);
      continue;
    }
    const patch: Record<string, unknown> = { last_seen_at: now.toISOString(), crawler_run_id: runId };
    // The database records ownership with the event update by inspecting this import run.
    // Only approved changes are written, each with the value the diff carries. Nothing else from the row is.
    // curator_verified is not one of them: verifying is the branch below, and a file never un-verifies an event.
    for (const it of items) if (it.entity === "event" && it.key === e.tedx_event_id && it.auto && it.field !== "*" && it.field !== "curator_verified") patch[it.field] = it.after;
    if (verified) { patch.curator_verified = true; patch.needs_review = false; patch.last_verified_at = now.toISOString(); patch.verified_by = opts.actorId; }
    else if ((allowed?.size ?? 0) < (items.filter((i) => i.entity === "event" && i.key === e.tedx_event_id).length)) patch.needs_review = true;
    const { error } = await db.from("events").update(patch).eq("id", cur.id);
    if (error) throw new Error(`Could not update event ${e.tedx_event_id}: ${error.message}`);
  }

  // Calls: a call carries the member-facing status and deadline onto the event (events.application_status and
  // events.application_deadline are what members see); a status never comes from a model, only from the sheet.
  for (const k of calls) {
    const routed = await eventForCall(db, k, calls);
    if (routed.note) notes.push(routed.note);
    if (routed.problem) { problems.push({ row: 0, key: k.call_id, problem: routed.problem }); continue; }
    if (!routed.ev) continue;
    const ev0 = routed.ev;
    let ev: any = ev0;
    let cur: any = curCallBy.get(k.call_id) ?? null;
    let changes: DiffItem[] = [];
    let keptHere: KeptField[] = [];
    let queuedMove = false;
    // A1-M14: the database checks, under its lock, that the values this import compared are still the stored ones. When
    // a curator saved a correction in between, it answers "conflict": read both again, work the changes out again and
    // try once more, so the correction is seen as an override. Only after that do the changes wait for a curator.
    for (let attempt = 0; attempt < CALL_ATTEMPTS; attempt++) {
      if (attempt > 0) {
        const fresh = await readEventAndCall(db, ev0.id, k.call_id);
        ev = fresh.ev; cur = fresh.call;
        if (!ev || ev.merged_into) break;
      }
      changes = []; keptHere = []; queuedMove = false;
      // The call is already in the catalogue under another event (it was moved when two events were merged, or the
      // sheet now files it elsewhere). Nothing is compared or written: its facts would land on the wrong event
      // (ASTRA-9). The move itself is queued for a curator to decide.
      if (cur && cur.event_id !== ev.id) {
        problems.push({ row: 0, key: k.call_id, problem: `call belongs to another event in the catalogue, not ${k.tedx_event_id}; nothing was changed. Decide the move in the Diff tab` });
        items.push({ entity: "call", key: k.call_id, field: "event_id", before: cur.event_id ?? null, after: ev.id, confidence: k.confidence, auto: false, eventId: cur.event_id ?? null });
        pending++; queuedMove = true;
        break;
      }
      const live = Object.fromEntries(Object.entries(CALL_EVENT_FIELDS).map(([field, column]) => [field, ev[column]]));
      const setByPerson = (ev.curated_overrides ?? {}) as Overrides;
      const overrides: Overrides = Object.fromEntries(Object.entries(CALL_EVENT_FIELDS).flatMap(([field, column]) => setByPerson[column] ? [[field, setByPerson[column]]] : []));
      changes = diffCall(k.call_id, { ...k }, live, cur ?? null, Object.keys(CALL_EVENT_FIELDS), EVENT_ONLY_CALL_FIELDS, overrides, keptHere);
      const approved = Object.fromEntries(changes.filter((d) => d.auto && d.field !== "*").map((d) => [d.field, d.after]));
      const eventPatch = callEventPatch(approved, now.toISOString());
      if (k.curator_verified) Object.assign(eventPatch, { curator_verified: true, needs_review: false, last_verified_at: now.toISOString() });
      const callPatch: Record<string, unknown> = { ...approved };
      for (const field of EVENT_ONLY_CALL_FIELDS) delete callPatch[field]; // Stored on the event.
      if (!cur) {
        // Seed the call from published facts, then apply any incoming fields approved for import.
        const published: Record<string, unknown> = { ...live };
        for (const field of EVENT_ONLY_CALL_FIELDS) delete published[field];
        for (const [field, value] of Object.entries(published)) if (!(field in callPatch)) callPatch[field] = value;
      }
      if (cur && !Object.keys(callPatch).length && !Object.keys(eventPatch).length) break;
      // The published event and its call are written in one database transaction (ASTRA-26): both change or neither
      // does, so a failure cannot leave the event showing a deadline its call does not have.
      const { data: outcome, error } = await db.rpc("apply_call_import", { p_call_id: k.call_id, p_event: ev.id, p_run: runId, p_event_patch: eventPatch, p_call_patch: callPatch, p_insert: !cur, p_expected: expectedFor(ev, cur) });
      if (error) throw new Error(`Could not save call ${k.call_id}: ${error.message}`);
      if (outcome === "ok") break;
      if (attempt < CALL_ATTEMPTS - 1) continue;
      // Still changing after the tries: nothing was written; what would have been applied waits for a curator instead.
      for (const d of changes) d.auto = false;
      problems.push({ row: 0, key: k.call_id, problem: "the catalogue changed while this call was being imported; its changes wait in the Diff tab" });
    }
    if (queuedMove) continue;
    // A call or event that changed or was merged during the tries: whatever was worked out waits for a curator.
    if (!ev || ev.merged_into) {
      for (const d of changes) d.auto = false;
      problems.push({ row: 0, key: k.call_id, problem: "the catalogue changed while this call was being imported; its changes wait in the Diff tab" });
    }
    kept.push(...keptHere);
    // Every queued change remembers the event it was compared against (Codex audit, finding 15). If the call has
    // moved to another event by the time a curator approves it, the database publishes nothing.
    for (const d of changes) d.eventId = ev0.id;
    items.push(...changes);
    for (const d of changes) { if (d.auto) auto++; else pending++; }
  }

  // --- expire rows the sheet no longer lists (sheet syncs only) ----------------------------
  let expired = 0;
  if (opts.kind === "google_sheet" && opts.sourceId && input.events && !columnProblems.some((p) => p.startsWith("events tab:")) && eventRowsValid) {
    const { data: n, error } = await db.rpc("expire_events_missing", { p_run: runId, p_source: opts.sourceId, p_present_keys: eventKeys });
    if (error) throw new Error(`Could not expire missing catalogue events: ${error.message}`);
    expired = Number(n ?? 0);
  }
  // A2-M31: the cleanup and the closing writes are checked. A run whose cleanup failed is partly finished, and says so.
  const incomplete: string[] = [];
  const pastResult = await db.rpc("expire_past_events");
  if (pastResult?.error) incomplete.push(`past events were not expired: ${pastResult.error.message}`);
  const staleResult = await db.rpc("mark_stale_calls");
  if (staleResult?.error) incomplete.push(`stale calls were not marked: ${staleResult.error.message}`);

  // --- diff items and the run row --------------------------------------------------
  if (items.length) {
    const rows = items.map((i) => ({ run_id: runId, entity: i.entity, record_key: i.key, field: i.field, before: i.before === undefined ? null : i.before, after: i.after === undefined ? null : i.after, call_before: i.callBefore ?? null, event_id: i.eventId ?? null, confidence: i.confidence, status: i.auto ? "auto" : "pending", decided_at: i.auto ? now.toISOString() : null }));
    for (let i = 0; i < rows.length; i += 500) {
      // Without the change list the Diff tab would say "Nothing waiting" while changes are in fact unreviewed.
      const { error } = await db.from("import_diffs").insert(rows.slice(i, i + 500));
      if (error) throw new Error(`Could not save the list of changes for review: ${error.message}`);
    }
  }
  const summary = summarize(items, [...eventKeys, ...organizers.map((o) => o.external_id), ...calls.map((k) => k.call_id)], [], problems.length);
  summary.expired = expired;
  const reconciliation: Reconciliation = { imported: summary.new, changed: summary.changed, kept: kept.length, retired, expired, skipped: problems.length, failedCleanup: incomplete.length };
  const runUpdate = await db.from("crawler_runs").update({ finished_at: now.toISOString(), rows_total: summary.total, rows_new: summary.new, rows_changed: summary.changed, rows_unchanged: summary.unchanged, rows_expired: expired, rows_error: problems.length,
    report: { problems: problems.slice(0, 200), columnProblems, ignoredColumns, notes: notes.slice(0, 200), incomplete, pending, auto, kept: kept.slice(0, 200), reconciliation } }).eq("id", runId);
  if (runUpdate?.error) incomplete.push(`the run report was not saved: ${runUpdate.error.message}`);
  if (opts.sourceId) {
    const status = incomplete.length ? `partly finished: ${incomplete.join("; ")}`.slice(0, 300) : columnProblems.length ? "synced with column problems" : "synced";
    const sourceUpdate = await db.from("import_sources").update({ last_synced_at: now.toISOString(), last_status: status }).eq("id", opts.sourceId);
    if (sourceUpdate?.error) incomplete.push(`the source status was not saved: ${sourceUpdate.error.message}`);
  }
  return { runId, summary, problems, columnProblems, ignoredColumns, notes, incomplete, pending, auto, expired, reconciliation };
}

const CALL_ATTEMPTS = 3;
const MERGE_HOPS = 10;

// The values this import compared before it worked out its changes, for the database to check under its lock
// (apply_call_import, p_expected): the event columns a call can change, the event's overrides, and the call's own columns.
function expectedFor(ev: any, call: any | null) {
  const event = Object.fromEntries(Object.values(CALL_EVENT_FIELDS).map((column) => [column, ev[column] ?? null]));
  const callColumns = Object.keys(CALL_EVENT_FIELDS).filter((field) => !EVENT_ONLY_CALL_FIELDS.includes(field));
  return {
    event,
    overrides: ev.curated_overrides ?? {},
    ...(call ? { call: Object.fromEntries(callColumns.map((column) => [column, call[column] ?? null])) } : {}),
  };
}

async function readEventAndCall(db: SupabaseClient, eventId: string, callId: string) {
  const [{ data: ev, error: eventError }, { data: call, error: callError }] = await Promise.all([
    db.from("events").select("*").eq("id", eventId).maybeSingle(),
    db.from("application_calls").select("*").eq("call_id", callId).maybeSingle(),
  ]);
  if (eventError) throw new Error(`Could not read the event for call ${callId}: ${eventError.message}`);
  if (callError) throw new Error(`Could not read call ${callId}: ${callError.message}`);
  return { ev: (ev ?? null) as any, call: (call ?? null) as any };
}

// The event a call row is about. A call that names a merged duplicate goes to the event that was kept (A2-M27), unless
// this same import has a call for that event itself: then the duplicate's call is ignored, with a note.
async function eventForCall(db: SupabaseClient, k: CallRecord, all: CallRecord[]): Promise<{ ev: any | null; note?: string; problem?: string }> {
  const { data, error } = await db.from("events").select("*").eq("tedx_event_id", k.tedx_event_id).maybeSingle();
  if (error) throw new Error(`Could not read the event for call ${k.call_id}: ${error.message}`);
  let ev = data as any;
  if (!ev) return { ev: null, problem: "call refers to an event that is not in the catalogue" };
  if (!ev.merged_into) return { ev };
  const first = ev;
  const seen = new Set<string>([ev.id]);
  for (let hop = 0; ev?.merged_into && hop < MERGE_HOPS; hop++) {
    if (seen.has(ev.merged_into)) return { ev: null, note: `${k.call_id}: ignored. The event ${k.tedx_event_id} was merged in a circle, so the call was left alone.` };
    seen.add(ev.merged_into);
    const next = await db.from("events").select("*").eq("id", ev.merged_into).maybeSingle();
    if (next.error) throw new Error(`Could not read the event for call ${k.call_id}: ${next.error.message}`);
    ev = next.data as any;
  }
  if (!ev || ev.merged_into) return { ev: null, note: `${k.call_id}: ignored. The event ${k.tedx_event_id} was merged into an event that could not be found, so the call was left alone.` };
  if (all.some((o) => o !== k && o.tedx_event_id === ev.tedx_event_id)) return { ev: null, note: `${k.call_id}: ignored. The event ${k.tedx_event_id} was merged into ${ev.tedx_event_id}, and this sheet has its own call for ${ev.tedx_event_id}.` };
  return { ev, note: `${k.call_id}: the event ${first.tedx_event_id} was merged into ${ev.tedx_event_id}, so the call was filed under ${ev.tedx_event_id}.` };
}

// The row for a NEW event. Defaults for cells the sheet left blank are given here and only here: an event that is
// already in the catalogue is changed field by field from its diff, never from this row (ASTRA-8).
function newEventRow(e: EventRecord, orgs: Map<string, string>, runId: string, now: Date) {
  return {
    tedx_event_id: e.tedx_event_id, name: e.name, name_key: e.name_key, event_url: e.event_url, event_type: e.event_type ?? "other", status_label: e.status_label,
    event_date: e.event_date, end_date: e.end_date, raw_date: e.raw_date, timezone: e.timezone, city: e.city, region: e.region, country_code: e.country_code, venue: e.venue,
    lat: e.lat, lng: e.lng, theme: e.theme, organizer_id: e.organizer_external_id ? orgs.get(e.organizer_external_id) ?? null : null, organizer_website_url: e.organizer_website_url,
    social_links: e.social_links ?? {}, source_urls: e.source_urls ?? [], confidence: e.confidence, needs_review: e.needs_review ?? false, expired: e.expired ?? false,
    crawler_run_id: runId, last_seen_at: now.toISOString(),
  };
}
const CALL_EVENT_FIELDS: Partial<Record<keyof CallRecord, string>> = {
  call_status: "application_status", deadline: "application_deadline",
  application_form_url: "form_url", video_required: "pitch_video_required", slot_lengths: "talk_length_target",
  form_type: "form_type", call_opens_on: "call_opens_on", status_evidence: "status_evidence",
  status_source_url: "status_source_url", status_seen_at: "status_seen_at", deadline_timezone: "deadline_timezone",
  deadline_timezone_status: "deadline_timezone_status", deadline_raw: "deadline_raw", criteria_snippet: "criteria_snippet",
  ai_policy: "ai_policy", ai_policy_snippet: "ai_policy_snippet", ai_policy_source_url: "ai_policy_source_url",
  past_speakers_url: "past_speakers_url",
};
// Call fields that have no column on the call row: they are kept on the event only.
const EVENT_ONLY_CALL_FIELDS = ["deadline_timezone_status"];

function callEventPatch(fields: Record<string, unknown>, now: string) {
  const patch = Object.fromEntries(Object.entries(fields).flatMap(([field, value]) => {
    const column = CALL_EVENT_FIELDS[field as keyof CallRecord];
    return column ? [[column, value]] : [];
  }));
  if ("call_status" in fields && !patch.status_seen_at) patch.status_seen_at = now;
  return patch;
}

// Accept or reject one pending diff item (S8.3 Diff tab). Accepting applies that one field now.
export async function decideDiff(db: SupabaseClient, diffId: number, accept: boolean, actorId: string) {
  const { data, error } = await db.rpc("decide_import_diff", {
    p_diff: diffId, p_accept: accept, p_actor: actorId,
  });
  if (error) return { ok: false, message: "Could not save the decision. Try again." };
  if (data === "conflict") return { ok: false, message: "The catalogue changed after this item was queued. Run the import again to review the latest change." };
  if (data !== "ok") return { ok: false, message: "That change was already decided." };
  return { ok: true };
}
