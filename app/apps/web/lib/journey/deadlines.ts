// Which application deadlines Today lists. Past dates are not "upcoming": left in, three old ones pushed a coming
// deadline off the list (A1-M9). The day itself still counts as upcoming: a deadline today is the most urgent one.

export interface DeadlineSource { events?: { application_deadline?: string | null } | null }

/** Rows with a deadline on or after `todayIso` (UTC date, YYYY-MM-DD), soonest first, at most `limit`; plus how many unsent ones are past. */
export function selectDeadlines<T extends DeadlineSource>(rows: T[], todayIso: string, limit = 3): { upcoming: T[]; overdueCount: number } {
  const day = (r: T) => String(r.events?.application_deadline ?? "").slice(0, 10);
  const dated = rows.filter((r) => day(r));
  const upcoming = dated.filter((r) => day(r) >= todayIso).sort((a, b) => String(a.events!.application_deadline).localeCompare(String(b.events!.application_deadline))).slice(0, limit);
  return { upcoming, overdueCount: dated.filter((r) => day(r) < todayIso).length };
}

/** The calm line under the list. Empty when nothing is overdue. */
export function overdueLine(count: number): string {
  if (count <= 0) return "";
  return `${count === 1 ? "1 application has a deadline that has passed." : `${count} applications have a deadline that has passed.`} Open ${count === 1 ? "it" : "them"} to update or park ${count === 1 ? "it" : "them"}.`;
}
