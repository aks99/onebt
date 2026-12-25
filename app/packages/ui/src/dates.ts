// The dates members and the public read, in US form ("Dec 23, 2026"). Everything is formatted in UTC so the server and
// the browser print the same text and a calendar day never slips. Text that is not a date comes back as it was given.
// Staff screens use lib/dates.ts in the web app instead.

type DateInput = string | Date | null | undefined;

function us(v: DateInput, options: Intl.DateTimeFormatOptions): string {
  if (v === null || v === undefined || v === "") return "";
  const d = v instanceof Date ? v : new Date(/^\d{4}-\d{2}-\d{2}$/.test(v) ? `${v}T00:00:00Z` : v);
  if (Number.isNaN(d.getTime()) || (typeof v === "string" && !/^\d{4}-\d{2}-\d{2}/.test(v))) return typeof v === "string" ? v : "";
  return d.toLocaleDateString("en-US", { ...options, timeZone: "UTC" });
}

/** "Dec 23, 2026" */
export const usDate = (v: DateInput) => us(v, { month: "short", day: "numeric", year: "numeric" });
/** "Dec 23" */
export const usDateShort = (v: DateInput) => us(v, { month: "short", day: "numeric" });
/** "December 23, 2026" */
export const usDateLong = (v: DateInput) => us(v, { month: "long", day: "numeric", year: "numeric" });
/** "December 23" */
export const usDayLong = (v: DateInput) => us(v, { month: "long", day: "numeric" });
/** "Dec 2026" */
export const usMonthYear = (v: DateInput) => us(v, { month: "short", year: "numeric" });
/** "December 2026" */
export const usMonthYearLong = (v: DateInput) => us(v, { month: "long", year: "numeric" });
/** "Wed, Dec 23" */
export const usWeekdayDate = (v: DateInput) => us(v, { weekday: "short", month: "short", day: "numeric" });
