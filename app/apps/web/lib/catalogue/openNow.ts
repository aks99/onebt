// Shared by the Event Finder page (server) and the event cards (browser), so it lives outside both.
// A2-M25: the same event-date rule as the Finder, the public preview and the opening alerts: an event whose date has
// passed is not an open call, whatever its status says.
export function callIsOpenNow(ev: { expired?: boolean | null; application_status: string; application_deadline?: string | null; event_date?: string | null }, today = new Date().toISOString().slice(0, 10)): boolean {
  return !ev.expired && ["open", "rolling"].includes(ev.application_status) && (!ev.application_deadline || ev.application_deadline >= today) && (!ev.event_date || ev.event_date >= today);
}
