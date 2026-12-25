// The pause rules the screens and the server share: one, two or three months, once in 365 days. Pure, with nothing from
// the server, so the Plan page buttons can use them. claim_subscription_pause (migration 0037) applies the same rules.

export const PAUSE_MONTHS = [1, 2, 3] as const;
export type PauseMonths = (typeof PAUSE_MONTHS)[number];
export const PAUSE_EVERY_DAYS = 365;

export const pauseDate = (d: Date | string) => new Date(d).toLocaleDateString("en-GB", { day: "numeric", month: "long", year: "numeric", timeZone: "UTC" });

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

export const isPaused = (pausedUntil: string | null | undefined, now = new Date()) => !!pausedUntil && new Date(pausedUntil) > now;

/** The end of a pause in words; a pause set without an end (see PAUSED_WITHOUT_END) has no date to show. */
export const pausedUntilText = (pausedUntil: string) => (new Date(pausedUntil).getUTCFullYear() >= 9999 ? "until you resume it" : `until ${pauseDate(pausedUntil)}`);
