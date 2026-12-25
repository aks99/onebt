// Search text turned into a pattern that is safe inside PostgREST's or() syntax (A2-L5, A2-M29).
//
// Inside or(...) a comma, a bracket, a quote, a backslash, a percent sign and an asterisk all have a meaning, so they
// are dropped. Every other character that is not a letter, a digit or a space becomes `_`, the one-character wildcard
// of ilike. That way "O'Brien", "O’Brien" and "Coca-Cola" find the stored names whatever punctuation they hold, and
// nothing typed by the member can change the filter.
export function searchPattern(raw: string | undefined | null, max = 100): string | null {
  const kept = String(raw ?? "").replace(/[%*,()"\\]/g, "").trim().slice(0, max).trim();
  if (!/[\p{L}\p{N}]/u.test(kept)) return null;
  return kept.replace(/[^\p{L}\p{N} ]/gu, "_");
}

/** The .or() text for the Event Finder search: name or theme. */
export function eventSearchFilter(raw: string | undefined | null): string | null {
  const p = searchPattern(raw);
  return p ? `name.ilike.%${p}%,theme.ilike.%${p}%` : null;
}

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
/** The .or() text for the organizer removal screen: name, domain, external id, or the whole id. */
export function organizerSearchFilter(raw: string | undefined | null): string | null {
  const p = searchPattern(raw);
  if (!p) return null;
  const id = String(raw ?? "").trim();
  return [`name.ilike.%${p}%`, `website_domain.ilike.%${p}%`, `external_id.ilike.%${p}%`, ...(UUID.test(id) ? [`id.eq.${id}`] : [])].join(",");
}

export const ORGANIZER_PAGE_SIZE = 50;
/** Page numbers start at 1. A missing, broken or huge value is page 1. */
export function pageNumber(raw: string | undefined | null): number {
  const n = Number(raw);
  return Number.isInteger(n) && n >= 1 && n <= 100000 ? n : 1;
}
