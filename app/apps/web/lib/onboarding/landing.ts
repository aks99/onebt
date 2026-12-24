// Where a member lands when onboarding ends (decision 1C). Server-safe and pure: no window, no clock.
// Accounts created at or after this instant land on /today. Earlier accounts keep /journey.
// Full UTC instant, for example 2027-01-05T00:00:00Z. Set once before release and never moved.
// Until set to a valid UTC instant, every account safely falls back to /journey.
export const TOUR_TODAY_LANDING_SINCE = "SET-IN-STEP-0";

export type OnboardingLanding = "/today" | "/journey";

// A full ISO-8601 instant: date, "T", time to the second, optional fraction, and a zone.
// The shape is checked here, before Date.parse ever sees the text. Date.parse on its own is lenient: it reads the
// parked placeholder "SET-IN-STEP-0" as 1 January 2000, which would switch the new landing on before launch.
const INSTANT = /^(\d{4})-(\d{2})-(\d{2})T(\d{2}):(\d{2}):(\d{2})(?:\.\d{1,9})?(Z|[+-]\d{2}:\d{2})$/;

function daysInMonth(year: number, month: number): number {
  return new Date(Date.UTC(year, month, 0)).getUTCDate();
}

// Returns the instant in milliseconds, or NaN when the text is not a full, real ISO-8601 instant.
// utcOnly accepts only the UTC zone ("Z" or "+00:00"): the cutoff is always written in UTC.
function parseInstant(value: string | null | undefined, utcOnly: boolean): number {
  if (typeof value !== "string") return Number.NaN;
  const text = value.trim();
  const m = INSTANT.exec(text);
  if (!m) return Number.NaN;
  const [year, month, day, hour, minute, second] = [m[1], m[2], m[3], m[4], m[5], m[6]].map(Number);
  const zone = m[7];
  if (utcOnly && zone !== "Z" && zone !== "+00:00") return Number.NaN;
  if (month < 1 || month > 12 || day < 1 || day > daysInMonth(year, month)) return Number.NaN;
  if (hour > 23 || minute > 59 || second > 59) return Number.NaN;
  if (zone !== "Z" && (Number(zone.slice(1, 3)) > 23 || Number(zone.slice(4, 6)) > 59)) return Number.NaN;
  // Date.parse keeps milliseconds only; account timestamps carry microseconds.
  return Date.parse(text.replace(/(\.\d{3})\d+/, "$1"));
}

export function postOnboardingLanding(
  createdAt: string | null | undefined,
  since: string = TOUR_TODAY_LANDING_SINCE,
): OnboardingLanding {
  const cutoff = parseInstant(since, true);
  if (!Number.isFinite(cutoff)) return "/journey";
  const created = parseInstant(createdAt, false);
  return Number.isFinite(created) && created >= cutoff ? "/today" : "/journey";
}
