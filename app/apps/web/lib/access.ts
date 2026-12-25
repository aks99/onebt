import { isPaused, pausedUntilText } from "@/lib/billing/pause-rules";
// The access states that keep a signed-in account out of the member screens (user_roles.access). The database treats
// everything but "active" as inactive and hides the member's rows, so the middleware and the member layout have to
// stop the same accounts: one that slips through reads as a member with no talk and is sent round onboarding, where
// nothing can be saved (Fable audit, L3). Each state has its own explanation on /login?access=<state>.
export const INACTIVE_ACCESS = ["invited", "paused", "removed"] as const;
export type InactiveAccess = (typeof INACTIVE_ACCESS)[number];
export function inactiveAccess(access: string | null | undefined): InactiveAccess | null {
  return INACTIVE_ACCESS.find((a) => a === access) ?? null;
}

// What an admin can set. "invited" is not one of them: nothing in the product takes an account from invited to active,
// so setting it only locked the member out.
export const SETTABLE_ACCESS = ["active", "paused", "removed"] as const;
export type SettableAccess = (typeof SETTABLE_ACCESS)[number];

// ---------------------------------------------------------------------------------------------------------------
// A paused plan (P1-M1). has_member_access is false while a plan is paused but has_paid_plan stays true, so every
// screen that reads "no member access" as "show the plans" showed price buttons to a member who already has a plan
// (checkout then answered ALREADY_MEMBER). One place says what a paused member sees instead: the date and a way back.

export const PLAN_PAUSED = "PLAN_PAUSED";
export const RESUME_HREF = "/me/plan";

export interface PlanState { paid: boolean; paused: boolean; pausedUntil: string | null }
export const NO_PLAN_STATE: PlanState = { paid: false, paused: false, pausedUntil: null };

/** The plain sentence for a paused plan. A pause set without an end has no date (pausedUntilText says so). */
export function pausedSentence(pausedUntil: string | null | undefined): string {
  return pausedUntil ? `Your plan is paused ${pausedUntilText(pausedUntil)}.` : "Your plan is paused.";
}

/** Reads the member's plan state: the one helper pages use to pass the paused state to Gate and the Deadlines panel. */
export async function readPlanState(
  sb: { rpc: (fn: string, args: Record<string, unknown>) => PromiseLike<{ data: unknown; error?: unknown }>; from: (t: string) => any },
  userId: string,
): Promise<PlanState> {
  const [{ data: paid, error: e1 }, { data: m, error: e2 }] = await Promise.all([
    sb.rpc("has_paid_plan", { p_user: userId }),
    sb.from("memberships").select("paused_until").eq("user_id", userId).maybeSingle() as PromiseLike<{ data: { paused_until?: string | null } | null; error?: unknown }>,
  ]);
  // A read that failed is not "not paused": the caller decides what to show when the state is unknown.
  if (e1 || e2) throw new Error("The plan state could not be read.");
  const until = m?.paused_until ?? null;
  // Paused only counts for a paid plan: a stale paused_until on a free account is not a pause.
  const paused = !!paid && isPaused(until);
  return { paid: !!paid, paused, pausedUntil: paused ? until : null };
}

/** The first of next month, UTC: when the monthly fair-use limit and the hidden monthly ceiling reset (P2-M8). */
export function nextResetText(now = new Date()): string {
  const d = new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth() + 1, 1));
  return d.toLocaleDateString("en-US", { month: "long", day: "numeric", year: "numeric", timeZone: "UTC" });
}

/** The free plan's one set of ideas, in words (P2-M7). It is one set in total, not one a month, so nothing promises more. */
export function freeIdeasLine(used: boolean) {
  return used ? "Your free plan included one set of ideas. You have used it." : "Your free plan includes one set of ideas.";
}
