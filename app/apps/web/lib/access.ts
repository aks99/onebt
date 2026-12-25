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
