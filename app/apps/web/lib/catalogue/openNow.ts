// Shared by the Event Finder page (server) and the event cards (browser), so it lives outside both.
// A2-M25: the same event-date rule as the Finder, the public preview and the opening alerts: an event whose date has
// passed is not an open call, whatever its status says.
export function callIsOpenNow(ev: { expired?: boolean | null; application_status: string; application_deadline?: string | null; event_date?: string | null }, today = new Date().toISOString().slice(0, 10)): boolean {
  return !ev.expired && ["open", "rolling"].includes(ev.application_status) && (!ev.application_deadline || ev.application_deadline >= today) && (!ev.event_date || ev.event_date >= today);
}

// Whether Start application is offered at all: not for an event that is over, closed, invitation-only or by nomination.
// A call that is only announced, or whose deadline has just passed, can still be started (the card also offers a watch).
// The card, the Saved events row and the server action all read this one rule.
export function callTakesApplications(ev: { expired?: boolean | null; application_status: string }): boolean {
  return !ev.expired && !["invitation_only", "nomination", "closed"].includes(ev.application_status);
}
