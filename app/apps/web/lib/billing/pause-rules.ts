// The pause rules the screens and the server share: one, two or three months, once in 365 days, and on a six- or
// twelve-month plan never over the renewal day (P1-H1). Pure, with nothing from the server, so the Plan page buttons can
// use them. claim_subscription_pause (migration 0038) applies the same rules.

export const PAUSE_MONTHS = [1, 2, 3] as const;
export type PauseMonths = (typeof PAUSE_MONTHS)[number];
export const PAUSE_EVERY_DAYS = 365;

export const pauseDate = (d: Date | string) => new Date(d).toLocaleDateString("en-US", { day: "numeric", month: "long", year: "numeric", timeZone: "UTC" });

/** The same day of the month, n months on; the last day of the month when it has no such day (30 Nov + 3 is 28 Feb). */
export function addMonths(from: Date, n: number): Date {
  const d = new Date(from);
  d.setUTCDate(1); d.setUTCMonth(d.getUTCMonth() + n);
  const last = new Date(Date.UTC(d.getUTCFullYear(), d.getUTCMonth() + 1, 0)).getUTCDate();
  d.setUTCDate(Math.min(from.getUTCDate(), last));
  return d;
}

/** When the member may pause again, or null when they can now. The database applies the same rule. */
export function nextPauseAt(lastPausedAt: string | null | undefined, now = new Date()): Date | null {
  if (!lastPausedAt) return null;
  const next = new Date(new Date(lastPausedAt).getTime() + PAUSE_EVERY_DAYS * 86400000);
  return next > now ? next : null;
}

/**
 * P1-H1. Stripe voids every invoice raised during a pause. On a monthly plan that is the month that was locked. On a six-
 * or twelve-month plan it is the whole next period, so there a pause has to be over a day before the renewal. A prepaid
 * plan whose renewal day is not known cannot be paused.
 */
export function pauseCoversRenewal(period: string | null | undefined, renewsAt: string | null | undefined, resumesAt: Date): boolean {
  if (period === "monthly") return false;
  return !renewsAt || new Date(renewsAt).getTime() <= resumesAt.getTime() + 86400000;
}

/** The lengths a member can choose today. */
export const pauseChoices = (period: string | null | undefined, renewsAt: string | null | undefined, now = new Date()): PauseMonths[] =>
  PAUSE_MONTHS.filter((m) => !pauseCoversRenewal(period, renewsAt, addMonths(now, m)));

export const isPaused = (pausedUntil: string | null | undefined, now = new Date()) => !!pausedUntil && new Date(pausedUntil) > now;

/** The end of a pause in words; a pause set without an end (see PAUSED_WITHOUT_END) has no date to show. */
export const pausedUntilText = (pausedUntil: string) => (new Date(pausedUntil).getUTCFullYear() >= 9999 ? "until you resume it" : `until ${pauseDate(pausedUntil)}`);
