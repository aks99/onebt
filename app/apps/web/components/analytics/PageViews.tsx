"use client";
import { useEffect } from "react";
import { usePathname } from "next/navigation";
import posthog from "posthog-js";
import { posthogClientOptions } from "@/lib/analytics/client";
import { safePath } from "@/lib/analytics/events";

// Page views for the public funnel and the app (PostHog). Deliberately minimal for a product that holds
// people's unpublished ideas: no session recording, no automatic capture of clicks or text, nothing stored
// in the browser (memory only, so no cookie banner is needed), and addresses reduced to the path with ids
// replaced. The options, and the scrubbing of every address the SDK adds on its own, live in lib/analytics/client.ts.
let started = false;

export function PageViews() {
  const pathname = usePathname();
  useEffect(() => {
    const key = process.env.NEXT_PUBLIC_POSTHOG_KEY;
    if (!key) return;
    if (!started) {
      posthog.init(key, posthogClientOptions());
      started = true;
    }
    posthog.capture("$pageview", { path: safePath(pathname ?? "/") });
  }, [pathname]);
  return null;
}
