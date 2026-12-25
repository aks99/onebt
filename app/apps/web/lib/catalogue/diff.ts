import { CLEAR, type CallRecord, type EventRecord, type OrganizerRecord } from "./normalize";

export { CLEAR };

// Field-level diff between what the sheet says and what the catalogue holds (S8.3 Diff tab).
// Rules (6.2 F1.2.16, 12.5): a row the owner marked curator_verified publishes directly; other rows and
// changes wait in the verify queue; a row missing from the sheet is expired, never deleted; a status
// is a fact with a source, never set by a model.

export type Entity = "event" | "organizer" | "call";
// eventId: for a call, the catalogue event it belonged to when this change was worked out. A queued change is applied
// only while the call is still on that event.
export interface DiffItem { entity: Entity; key: string; field: string; before: unknown; after: unknown; callBefore?: [unknown]; confidence: number | null; auto: boolean; eventId?: string | null }
export interface RunSummary { total: number; new: number; changed: number; unchanged: number; expired: number; errors: number }

// The link to the organizer (organizer_id) is diffed too, in import.ts, once the organizer the row names is resolved.
export const EVENT_FIELDS: (keyof EventRecord)[] = ["name", "name_key", "event_url", "event_type", "status_label", "event_date", "end_date", "raw_date", "timezone", "city", "region", "country_code", "venue", "lat", "lng", "theme", "organizer_website_url", "social_links", "source_urls", "confidence", "needs_review", "expired", "curator_verified"];
export const ORGANIZER_FIELDS: (keyof OrganizerRecord)[] = ["name", "website_domain", "website_url", "city", "country_code", "instagram", "linkedin_page", "facebook_page", "x_handle", "youtube_channel", "licensee_name", "confidence", "needs_review"];
export const CALL_FIELDS: (keyof CallRecord)[] = ["edition_year", "call_status", "call_opens_on", "ai_policy", "ai_policy_snippet", "ai_policy_source_url", "status_evidence", "status_source_url", "status_seen_at", "application_form_url", "form_type", "deadline", "deadline_timezone", "deadline_timezone_status", "deadline_raw", "criteria_snippet", "slot_lengths", "video_required", "requirements_notes", "past_speakers_url", "confidence", "needs_review"];

export const AUTO_ACCEPT_CONFIDENCE = 0.8;

function same(a: unknown, b: unknown) {
  if (a === b) return true;
  if (a == null && b == null) return true;
  if (a == null || b == null) return false;
  if (typeof a === "object" || typeof b === "object") return JSON.stringify(a) === JSON.stringify(b);
  return String(a) === String(b);
}

// Nothing: no value, an empty text, an empty list or an empty object.
export function isEmptyValue(v: unknown): boolean {
  if (v == null) return true;
  if (typeof v === "string") return v.trim() === "";
  if (Array.isArray(v)) return v.length === 0;
  if (typeof v === "object") return Object.keys(v as object).length === 0;
  return false;
}
// What "__clear__" leaves in a column that cannot be empty in the database. Every other column becomes empty (null).
const CLEARED_VALUE: Record<string, unknown> = { event_type: "other", social_links: {}, source_urls: [], needs_review: false, expired: false, curator_verified: false };

// A change is auto-applied when the row is curator-verified, or when its confidence is high and the field is
// not a status or deadline (those two always wait for a person unless the row is verified). A change that would
// replace something with nothing (an empty list, an empty object, an empty text) is destructive: it waits for a
// person too, unless the row is verified (ASTRA-8).
export function autoFor(field: string, verified: boolean, confidence: number | null, before?: unknown, after?: unknown) {
  if (verified) return true;
  if (field === "call_status" || field === "deadline" || field === "application_status" || field === "application_deadline") return false;
  if (isEmptyValue(after) && !isEmptyValue(before)) return false;
  return (confidence ?? 0) >= AUTO_ACCEPT_CONFIDENCE;
}

export function diffRecords<T extends Record<string, unknown>>(entity: Entity, key: string, incoming: T, current: T | null, fields: (keyof T)[], verified: boolean): DiffItem[] {
  const items: DiffItem[] = [];
  const confidence = (incoming.confidence as number | null) ?? null;
  if (!current) {
    items.push({ entity, key, field: "*", before: null, after: "new", confidence, auto: verified || (confidence ?? 0) >= AUTO_ACCEPT_CONFIDENCE });
    return items;
  }
  const cleared = new Set(Array.isArray(incoming.cleared) ? (incoming.cleared as string[]) : []);
  for (const f of fields) {
    const after = incoming[f]; const before = current[f];
    if (cleared.has(String(f))) {
      // The sheet asks to empty this field. That is never applied on its own, verified row or not: a person confirms it.
      const empty = CLEARED_VALUE[String(f)] ?? null;
      if (!isEmptyValue(before) && !same(before, empty)) items.push({ entity, key, field: String(f), before, after: empty, confidence, auto: false });
      continue;
    }
    if (after === null || after === undefined) continue;          // the sheet leaving a cell blank never erases a fact
    if (same(before, after)) continue;
    items.push({ entity, key, field: String(f), before: before ?? null, after, confidence, auto: autoFor(String(f), verified, confidence, before, after) });
  }
  return items;
}

// P2-M5. What a curator set, or an organizer's approved update brought, is kept on the event per column
// (events.curated_overrides, migration 0038). The sheet is not told about it, so its row keeps the older value.
//   value   what was set. It counts only while the event still holds it
//   sheet   a sheet value a curator refused since then
export type Override = { value: unknown; by?: string; at?: string; sheet?: unknown };
export type Overrides = Record<string, Override>;
// Call fields that say more about one of the overridden facts. The sheet's wording of an old deadline, or its evidence for
// an old status, is as old as the fact.
const FOLLOWS: Record<string, string> = { deadline_raw: "deadline", status_seen_at: "call_status", status_evidence: "call_status", status_source_url: "call_status" };
export interface KeptField { key: string; field: string; kept: unknown; sheet: unknown; by: string }

// A call's member-facing facts are stored twice: on the call row and, published, on its event. The incoming row is
// compared with both, each on its own (ASTRA-26). If the two have drifted apart (an earlier import updated the event
// and failed on the call), a value that matches the event but not the call is still a change, so the call is
// repaired instead of staying stale for ever. `before` is what the event holds and `callBefore` what the call holds:
// the approval step checks both before it writes.
// eventValues: the event's value for each field in eventFields, keyed by the call field name.
// overrides: what a person set, keyed by the call field name. While the sheet says what it said before, such a field is
// left alone (and listed in `kept`). When the sheet says something new, a curator decides, verified row or not. When the
// sheet has caught up, the call is brought in line at once, and the database lets go of the override.
export function diffCall(key: string, incoming: CallRecord, eventValues: Record<string, unknown>, call: Record<string, unknown> | null, eventFields: readonly string[], eventOnlyFields: readonly string[] = [], overrides: Overrides = {}, kept: KeptField[] = []): DiffItem[] {
  const items: DiffItem[] = [];
  // A call that a person opened and nobody checked for two weeks is shown as stale: that is still their value, waiting for
  // another look, and no reason to go back to what the sheet said before.
  const held = (field: string): Override | null => {
    const o = overrides[field];
    return o && (same(o.value, eventValues[field]) || (field === "call_status" && eventValues[field] === "stale")) ? o : null;
  };
  const confidence = incoming.confidence ?? null;
  const verified = incoming.curator_verified === true;
  if (!call) items.push({ entity: "call", key, field: "*", before: null, after: "new", confidence, auto: verified || (confidence ?? 0) >= AUTO_ACCEPT_CONFIDENCE });
  for (const f of CALL_FIELDS) {
    const field = String(f);
    const after = (incoming as unknown as Record<string, unknown>)[field];
    if (after === null || after === undefined) continue;          // a blank cell never erases a fact
    const onEvent = eventFields.includes(field);
    const onCall = !!call && !eventOnlyFields.includes(field);
    const differsFromEvent = onEvent && !same(eventValues[field], after);
    const differsFromCall = onCall ? !same(call![field], after) : !onEvent;   // a new call: its own fields are all new
    if (!differsFromEvent && !differsFromCall) continue;
    const before = onEvent ? eventValues[field] ?? null : call?.[field] ?? null;
    const override = held(field);
    if (override && differsFromEvent && ((call && same(call[field], after)) || (override.sheet !== undefined && same(override.sheet, after)))) {
      kept.push({ key, field, kept: override.value, sheet: after, by: override.by ?? "curator" });
      continue;
    }
    // The detail behind an overridden fact waits with it: it is taken only when the sheet's fact is the one shown.
    const parent = FOLLOWS[field];
    const parentAfter = parent ? (incoming as unknown as Record<string, unknown>)[parent] : null;
    if (parent && held(parent) && differsFromEvent && !same(parentAfter ?? null, eventValues[parent] ?? null)) continue;
    const settled = !!override && (!differsFromEvent || same(override.value, after));
    const item: DiffItem = { entity: "call", key, field, before, after, confidence, auto: settled || (!override && autoFor(field, verified, confidence, before, after)) };
    if (onEvent && onCall) item.callBefore = [call![field] ?? null];
    items.push(item);
  }
  return items;
}

// A record that is new in this run is counted once, as new. Its field-level items (a new call also lists what it
// would change on the published event) are for review, not a second count (ASTRA-44).
export function summarize(items: DiffItem[], incomingKeys: string[], expiredKeys: string[], errors: number): RunSummary {
  const newKeys = new Set(items.filter((i) => i.field === "*").map((i) => `${i.entity}:${i.key}`));
  const keysWithChange = new Set(items.filter((i) => i.field !== "*").map((i) => `${i.entity}:${i.key}`).filter((k) => !newKeys.has(k)));
  const total = incomingKeys.length;
  return { total, new: newKeys.size, changed: keysWithChange.size, unchanged: Math.max(0, total - newKeys.size - keysWithChange.size), expired: expiredKeys.length, errors };
}

// Rows present in the catalogue from this source and absent from the sheet are expired (never deleted).
export function missingKeys(currentKeys: string[], incomingKeys: string[]) {
  const have = new Set(incomingKeys);
  return currentKeys.filter((k) => !have.has(k));
}
