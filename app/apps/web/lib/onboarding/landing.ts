// Where a member lands when onboarding ends (decision 1C). Server-safe and pure: no window, no clock.
// Accounts created at or after this instant land on /today. Earlier accounts keep /journey.
// Full UTC instant, for example 2027-01-05T00:00:00Z. Set once before release and never moved.
// Until set to a valid UTC instant, every account safely falls back to /journey.
export const TOUR_TODAY_LANDING_SINCE = "SET-IN-STEP-0";

export type OnboardingLanding = "/today" | "/journey";

// A full ISO-8601 instant: date, "T", time to the second, optional fraction, and a zone.
// The shape is checked here, before Date.parse ever sees the text. Date.parse on its own is lenient: it reads the
// parked placeholder "SET-IN-STEP-0" as 1 January 2000, which would switch the new landing on before launch.
const INSTANT = /^(\d{4})-(\d{2})-(\d{2})T(\d{2}):(\d{2}):(\d{2})(?:\.(\d{1,9}))?(Z|[+-]\d{2}:\d{2})$/;
const NANOS_PER_MILLI = BigInt(1_000_000);

function daysInMonth(year: number, month: number): number {
  return new Date(Date.UTC(year, month, 0)).getUTCDate();
}

// Returns the instant in nanoseconds since the epoch, or null when the text is not a full, real ISO-8601 instant.
// utcOnly accepts only the UTC zone ("Z" or "+00:00"): the cutoff is always written in UTC.
// Every digit of the fraction counts. Date.parse keeps milliseconds only, and account timestamps carry
// microseconds: compared in milliseconds, an account made a few microseconds before a cutoff such as
// 00:00:00.000500Z would look as if it was made at 00:00:00.000Z on both sides and land on /today. So Date.parse
// reads the instant to the second, and the fraction is added here as a whole number of nanoseconds.
function parseInstant(value: string | null | undefined, utcOnly: boolean): bigint | null {
  if (typeof value !== "string") return null;
  const text = value.trim();
  const m = INSTANT.exec(text);
  if (!m) return null;
  const [year, month, day, hour, minute, second] = [m[1], m[2], m[3], m[4], m[5], m[6]].map(Number);
  const fraction = m[7] ?? "";
  const zone = m[8];
  if (utcOnly && zone !== "Z" && zone !== "+00:00") return null;
  if (month < 1 || month > 12 || day < 1 || day > daysInMonth(year, month)) return null;
  if (hour > 23 || minute > 59 || second > 59) return null;
  if (zone !== "Z" && (Number(zone.slice(1, 3)) > 23 || Number(zone.slice(4, 6)) > 59)) return null;
  const toTheSecond = Date.parse(`${m[1]}-${m[2]}-${m[3]}T${m[4]}:${m[5]}:${m[6]}${zone}`);
  if (!Number.isFinite(toTheSecond)) return null;
  return BigInt(toTheSecond) * NANOS_PER_MILLI + BigInt(fraction.padEnd(9, "0"));
}

export function postOnboardingLanding(
  createdAt: string | null | undefined,
  since: string = TOUR_TODAY_LANDING_SINCE,
): OnboardingLanding {
  const cutoff = parseInstant(since, true);
  if (cutoff === null) return "/journey";
  const created = parseInstant(createdAt, false);
  return created !== null && created >= cutoff ? "/today" : "/journey";
}
