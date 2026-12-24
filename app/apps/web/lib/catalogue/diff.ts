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

// A call's member-facing facts are stored twice: on the call row and, published, on its event. The incoming row is
// compared with both, each on its own (ASTRA-26). If the two have drifted apart (an earlier import updated the event
// and failed on the call), a value that matches the event but not the call is still a change, so the call is
// repaired instead of staying stale for ever. `before` is what the event holds and `callBefore` what the call holds:
// the approval step checks both before it writes.
// eventValues: the event's value for each field in eventFields, keyed by the call field name.
export function diffCall(key: string, incoming: CallRecord, eventValues: Record<string, unknown>, call: Record<string, unknown> | null, eventFields: readonly string[], eventOnlyFields: readonly string[] = []): DiffItem[] {
  const items: DiffItem[] = [];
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
    const item: DiffItem = { entity: "call", key, field, before, after, confidence, auto: autoFor(field, verified, confidence, before, after) };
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
