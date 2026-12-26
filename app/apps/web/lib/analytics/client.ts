import type { PostHogConfig } from "posthog-js";
import { scrubCapturedEvent } from "@/lib/analytics/events";

// How the browser analytics SDK is started (components/analytics/PageViews.tsx). Deliberately minimal for a
// product that holds people's unpublished ideas: no session recording, no automatic capture of clicks or text,
// nothing stored in the browser (memory only, so no cookie banner is needed), and every address the SDK adds on
// its own reduced to a path with ids replaced (scrubCapturedEvent) before an event is sent.
export function posthogClientOptions(): Partial<PostHogConfig> {
  return {
    api_host: process.env.NEXT_PUBLIC_POSTHOG_HOST ?? "https://us.i.posthog.com",
    autocapture: false,
    capture_pageview: false,
    capture_pageleave: false,
    disable_session_recording: true,
    persistence: "memory",
    person_profiles: "identified_only",
    before_send: (event) => scrubCapturedEvent(event),
  };
}
