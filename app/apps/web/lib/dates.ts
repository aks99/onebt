// Readable dates for the staff screens only ("23 Dec 2026"). Member and public screens use the US helpers in
// @onebigtalk/ui (usDate and the rest) instead.
// Everything is formatted in UTC so the server and the browser print the same text, and a calendar day
// ("2026-12-23") is never shifted by the reader's time zone. Times say "UTC" so nobody has to guess.

const DAY = /^\d{4}-\d{2}-\d{2}$/;
const STAMP = /^\d{4}-\d{2}-\d{2}[T ]\d{2}:\d{2}(:\d{2}(\.\d+)?)?(Z|[+-]\d{2}(:?\d{2})?)?$/;

function parse(v: string | Date | null | undefined): Date | null {
  if (v === null || v === undefined || v === "") return null;
  const d = v instanceof Date ? v : new Date(DAY.test(v) ? `${v}T00:00:00Z` : v);
  return Number.isNaN(d.getTime()) ? null : d;
}

/** "23 Dec 2026". Returns the input unchanged when it is not a date, and "" when there is none. */
export function readableDate(v: string | Date | null | undefined): string {
  const d = parse(v);
  if (!d) return typeof v === "string" ? v : "";
  return d.toLocaleDateString("en-GB", { day: "numeric", month: "short", year: "numeric", timeZone: "UTC" });
}

/** "23 Dec 2026, 10:47 UTC". */
export function readableDateTime(v: string | Date | null | undefined): string {
  const d = parse(v);
  if (!d) return typeof v === "string" ? v : "";
  return `${readableDate(d)}, ${d.toLocaleTimeString("en-GB", { hour: "2-digit", minute: "2-digit", hour12: false, timeZone: "UTC" })} UTC`;
}

/** A stored value for display: calendar days and timestamps become readable, anything else is left alone. */
export function readableValue(v: unknown): string {
  if (v === null || v === undefined) return "";
  if (typeof v === "string") return DAY.test(v) ? readableDate(v) : STAMP.test(v) ? readableDateTime(v) : v;
  return typeof v === "object" ? JSON.stringify(v) : String(v);
}

/** The label of an import run, without the default "upload 2026-12-23" / "sheet 2026-12-23" that only repeats the run's date. */
export function runLabel(label: string | null | undefined): string {
  const l = (label ?? "").trim();
  return /^(upload|sheet) \d{4}-\d{2}-\d{2}$/.test(l) ? "" : l;
}

/** "Mon, Jan 4": a due date is a day, shown without a time. It is due to the end of that day (UTC). */
export function dueDayLabel(v: string | Date | null | undefined): string {
  const d = parse(typeof v === "string" ? v.slice(0, 10) : v);
  if (!d) return typeof v === "string" ? v : "";
  return d.toLocaleDateString("en-US", { weekday: "short", month: "short", day: "numeric", timeZone: "UTC" });
}
