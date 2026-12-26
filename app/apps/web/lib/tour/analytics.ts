import posthog from "posthog-js";
import { safeProps } from "@/lib/analytics/events";
import type { TourEventName, TourEventProps } from "@/lib/tour/types";

// Client analytics for the Quick Tour.
// Never sends free text: `id`, `kind`, `how`, and `dest` are fixed unions, and `step` is a number.
// Note: client PostHog initializes with persistence: "memory" and no identify(), so client tour events
// stay unlinked to server user-ID events across full reloads by design.
// The SDK also adds addresses of its own to each event (current page, referrer, session entry page). Those
// are reduced to a path with ids replaced by scrubCapturedEvent in the before_send hook (lib/analytics/client.ts),
// so a tour event never carries the id of an application the member opened earlier in the session.

export function trackTour(event: TourEventName, props: TourEventProps): void {
  if (!process.env.NEXT_PUBLIC_POSTHOG_KEY) return;
  const payload: Record<string, unknown> = {
    step: props.step,
    id: props.id,
    kind: props.kind,
  };
  if (props.how !== undefined) payload.how = props.how;
  if (props.dest !== undefined) payload.dest = props.dest;
  posthog.capture(event, safeProps(payload));
}
