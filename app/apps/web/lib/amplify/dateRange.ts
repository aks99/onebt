// The expected upload window is stored as a PostgreSQL daterange. PostgreSQL always hands a daterange back in its
// canonical form, with the end EXCLUDED: 1 to 10 January is "[2027-01-01,2027-01-11)". The screen shows and saves
// inclusive dates, so the bounds have to be read, not just the two dates (ASTRA-40): taking the second date as it
// stands moved the window one day later on every save.

const DAY = /^\d{4}-\d{2}-\d{2}$/;

function shift(iso: string, days: number): string {
  const d = new Date(`${iso}T00:00:00Z`);
  d.setUTCDate(d.getUTCDate() + days);
  return d.toISOString().slice(0, 10);
}

export interface InclusiveDates { start: string | null; end: string | null }

/** Reads a daterange as inclusive calendar dates. Null for "empty", a missing value or anything that is not a daterange. */
export function parseDateRange(raw: string | null | undefined): InclusiveDates | null {
  const m = String(raw ?? "").trim().match(/^([\[(])\s*"?([^",]*)"?\s*,\s*"?([^",]*)"?\s*([\])])$/);
  if (!m) return null;
  const [, open, lower, upper, close] = m;
  if ((lower && !DAY.test(lower)) || (upper && !DAY.test(upper))) return null;
  if ([lower, upper].some((day) => day && Number.isNaN(Date.parse(`${day}T00:00:00Z`)))) return null;
  const start = lower ? (open === "(" ? shift(lower, 1) : lower) : null;
  const end = upper ? (close === ")" ? shift(upper, -1) : upper) : null;
  if (start && end && end < start) return null;
  return start || end ? { start, end } : null;
}

/** The same dates as daterange text with both ends included, as set_publication builds it. */
export function formatDateRange(start: string, end: string | null = null): string {
  return `[${start},${end ?? start}]`;
}
