// Where a member lands when onboarding ends (decision 1C). Server-safe and pure: no window, no clock.
// Accounts created at or after this instant land on /today. Earlier accounts keep /journey.
// Full UTC instant, for example 2027-01-05T00:00:00Z. Set once before release and never moved.
// Until set to a valid UTC instant, every account safely falls back to /journey.
export const TOUR_TODAY_LANDING_SINCE = "SET-IN-STEP-0";

export type OnboardingLanding = "/today" | "/journey";

function parseInstant(value: string | null | undefined): number {
  if (!value) return Number.NaN;
  const trimmed = value.trim().replace(/(\.\d{3})\d+/, "$1");
  return Date.parse(trimmed);
}

export function postOnboardingLanding(
  createdAt: string | null | undefined,
  since: string = TOUR_TODAY_LANDING_SINCE,
): OnboardingLanding {
  const created = parseInstant(createdAt);
  const cutoff = parseInstant(since);
  return Number.isFinite(created) && Number.isFinite(cutoff) && created >= cutoff ? "/today" : "/journey";
}
