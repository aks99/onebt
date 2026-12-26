import { isHeldSubscriptionStatus } from "./webhook";

export function preferredSubscription<T extends { status: string }>(rows: T[]): T | null {
  return rows.find((row) => isHeldSubscriptionStatus(row.status)) ?? rows[0] ?? null;
}

export function foundingPriceAvailable(seatsRemaining: number, foundingGrace: boolean): boolean {
  return seatsRemaining > 0 || foundingGrace;
}

export function isFoundingGrace(foundingPrice: boolean, planEndsAt: string | null, now = Date.now()): boolean {
  if (!foundingPrice || !planEndsAt) return false;
  const endedAt = new Date(planEndsAt).getTime();
  const elapsed = now - endedAt;
  return elapsed >= 0 && elapsed <= 30 * 86400000;
}
