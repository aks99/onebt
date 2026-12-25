import { PostHog } from "posthog-node";
import { after } from "next/server";
import { safeProps, type EventName } from "./events";
import { isPreviewUserId } from "@/lib/preview/gate";

// Server-side product events (PostHog). With no POSTHOG_KEY this does nothing, so development and tests
// need no account. Events carry the member id and small facts only (see safeProps). Nothing here can fail
// a member's action: every error is swallowed.

function client(): PostHog | null {
  const key = process.env.POSTHOG_KEY ?? process.env.NEXT_PUBLIC_POSTHOG_KEY;
  if (!key) return null;
  return new PostHog(key, { host: process.env.POSTHOG_HOST ?? process.env.NEXT_PUBLIC_POSTHOG_HOST ?? "https://us.i.posthog.com", flushAt: 1, flushInterval: 0 });
}

export async function track(event: EventName, userId: string | null, props: Record<string, unknown> = {}): Promise<void> {
  if (isPreviewUserId(userId)) return; // a no-login preview role (lib/preview) is not a member
  const ph = client();
  if (!ph) return;
  try {
    ph.capture({ distinctId: userId ?? "anonymous", event, properties: { ...safeProps(props), source: "server" } });
    await ph.shutdown();
  } catch { /* analytics never breaks the product */ }
}

// Sends the event after the response has gone out, so the member never waits for it.
export function trackLater(event: EventName, userId: string | null, props: Record<string, unknown> = {}): void {
  if (!(process.env.POSTHOG_KEY ?? process.env.NEXT_PUBLIC_POSTHOG_KEY)) return;
  if (isPreviewUserId(userId)) return;
  try { after(() => track(event, userId, props)); }
  catch { void track(event, userId, props); }   // outside a request (a script or a test)
}
