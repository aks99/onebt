// Which application is "the current one" for an event (A2-M13). The database allows one application per event per
// cycle year, so an earlier year's application must not stop a member starting this year's. Finder, event detail and
// Saved events all decide Start application versus Open application here.

export interface CycleApp { id: string; status: string; cycle_year: number | null; created_at: string | null; applied_at?: string | null }

const DAY = 86_400_000;
const NOT_CARRIED = ["declined", "withdrawn", "reapply"];

/** This year's (UTC), or last year's when it is recent (183 days) and still going: not declined, withdrawn or reapply. */
export function isCurrentApplication(a: CycleApp, now: Date = new Date()): boolean {
  const year = now.getUTCFullYear();
  if (a.cycle_year === year) return true;
  if (a.cycle_year !== year - 1) return false;
  if (NOT_CARRIED.includes(a.status)) return false;
  // The day it was sent when there is one: an application from last spring that is logged here today is not this cycle's.
  const from = a.applied_at ?? a.created_at;
  const made = from ? new Date(from).getTime() : NaN;
  return Number.isFinite(made) && now.getTime() - made <= 183 * DAY;
}

/** The current application (this year's first, then the newest) and the earlier ones, newest year first. */
export function splitApplications<T extends CycleApp>(apps: T[], now: Date = new Date()): { current: T | null; earlier: T[] } {
  const year = now.getUTCFullYear();
  const byNewest = [...apps].sort((a, b) => (b.cycle_year ?? 0) - (a.cycle_year ?? 0) || String(b.created_at ?? "").localeCompare(String(a.created_at ?? "")));
  const current = byNewest.find((a) => a.cycle_year === year && isCurrentApplication(a, now)) ?? byNewest.find((a) => isCurrentApplication(a, now)) ?? null;
  return { current, earlier: byNewest.filter((a) => a !== current) };
}

/** "Earlier: 2025, declined" */
export function earlierLabel(a: { cycle_year: number | null; status: string }): string {
  return `Earlier: ${a.cycle_year ?? "year unknown"}, ${a.status.replace(/_/g, " ")}`;
}
export interface EarlierLink { id: string; label: string }
export const earlierLinks = (earlier: CycleApp[]): EarlierLink[] => earlier.map((a) => ({ id: a.id, label: earlierLabel(a) }));

/** Groups a member's applications by event and splits each group. */
export function applicationsByEvent<T extends CycleApp & { event_id: string | null }>(apps: T[], now: Date = new Date()): Map<string, { current: T | null; earlier: T[] }> {
  const groups = new Map<string, T[]>();
  for (const a of apps) if (a.event_id) groups.set(a.event_id, [...(groups.get(a.event_id) ?? []), a]);
  return new Map([...groups].map(([id, list]) => [id, splitApplications(list, now)]));
}
