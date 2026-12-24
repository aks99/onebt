// Exact app paths for screens deferred until after launch.
// Keeps unknown nested routes returning 404 instead of matching only the final segment.
export const DEFERRED_PATHS = new Set([
  "deliver/prompter",
  "deliver/runs",
  "deliver/plan",
  "deliver/event-day",
  "deliver/nerves",
  "deliver/readiness",
  "deliver/audiences",
]);

export function isDeferredRoute(segments: string[]): boolean {
  if (segments.length !== 2) return false;
  return DEFERRED_PATHS.has(segments.join("/"));
}
