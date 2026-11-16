// The product events (blueprint 12.10 and 14.3). Names are fixed here so the funnel reads the same everywhere.
// Properties are small facts only: ids of actions, plan names, counts, yes or no. Never a member's words.
export type EventName =
  | "signed_up" | "profile_saved" | "onboarding_completed"
  | "idea_locked" | "brief_saved" | "outline_finalized" | "script_drafted" | "script_locked"
  | "event_tracked" | "application_ready" | "application_sent" | "outcome_logged"
  | "run_logged" | "drill_completed"
  | "plan_upgraded" | "plan_ended" | "addon_purchased"
  | "ai_action";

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
