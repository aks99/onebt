// The product events (blueprint 12.10 and 14.3). Names are fixed here so the funnel reads the same everywhere.
// Properties are small facts only: ids of actions, plan names, counts, yes or no. Never a member's words.
export type EventName =
  | "signed_up" | "profile_saved" | "onboarding_completed"
  | "idea_locked" | "brief_saved" | "outline_finalized" | "script_drafted" | "script_locked"
  | "event_tracked" | "application_ready" | "application_sent" | "outcome_logged"
  | "run_logged" | "drill_completed"
  | "plan_upgraded" | "plan_ended" | "addon_purchased"
  | "ai_action"
  | "tour_started" | "tour_step_viewed" | "tour_skipped" | "tour_completed";

// Fixed union for tour_completed handoff destination so analytics never carries free text or UUIDs.
// Note: client PostHog runs with persistence: "memory" and no identify(), so client tour events
// stay unlinked to server user-ID events across full reloads by design.
export type TourDestination =
  | "idea_lab"
  | "events"
  | "targets"
  | "applications"
  | "pitch"
  | "prior_stages"
  | "brief"
  | "outline"
  | "script"
  | "memorize"
  | "drill"
  | "timer"
  | "launch"
  | "today"
  | "other";

export function tourDestFromHref(href: string | null | undefined): TourDestination {
  if (!href) return "today";
  const p = href.split(/[?#]/)[0] || "/";
  if (p.startsWith("/find/idea-lab")) return "idea_lab";
  if (p.startsWith("/find/events")) return "events";
  if (p.startsWith("/find/targets")) return "targets";
  if (p.startsWith("/find/applications")) return "applications";
  if (p.startsWith("/find/pitch")) return "pitch";
  if (p.startsWith("/find/prior-stages")) return "prior_stages";
  if (p.startsWith("/write/brief")) return "brief";
  if (p.startsWith("/write/outline")) return "outline";
  if (p.startsWith("/write/script")) return "script";
  if (p.startsWith("/deliver/memorize")) return "memorize";
  if (p.startsWith("/deliver/drill")) return "drill";
  if (p.startsWith("/deliver/timer")) return "timer";
  if (p.startsWith("/amplify/launch")) return "launch";
  if (p === "/today") return "today";
  return "other";
}

// Keeps a property only when it is a number, a boolean or a short plain string. Long text, objects and
// arrays are dropped, so a member's brief, script or application can never reach the analytics service
// even if a caller passes one by mistake.
export function safeProps(props: Record<string, unknown> = {}): Record<string, string | number | boolean> {
  const out: Record<string, string | number | boolean> = {};
  for (const [k, v] of Object.entries(props)) {
    if (typeof v === "number" && Number.isFinite(v)) out[k] = v;
    else if (typeof v === "boolean") out[k] = v;
    else if (typeof v === "string" && v.length <= 64 && !/[\r\n@]/.test(v)) out[k] = v;
  }
  return out;
}

// Page addresses sent to analytics carry the path only: no query string (the login page puts an email
// address there), no fragment, and ids replaced by a placeholder.
export function safePath(pathname: string): string {
  return (pathname.split(/[?#]/)[0] || "/")
    .replace(/[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}/gi, ":id")
    .replace(/\/[0-9a-f]{24,}(?=\/|\.|$)/gi, "/:token");
}
