"use client";
import { useEffect } from "react";
import { usePathname } from "next/navigation";
import posthog from "posthog-js";
import { safePath } from "@/lib/analytics/events";

// Page views for the public funnel and the app (PostHog). Deliberately minimal for a product that holds
// people's unpublished ideas: no session recording, no automatic capture of clicks or text, nothing stored
// in the browser (memory only, so no cookie banner is needed), and addresses reduced to the path.
let started = false;

export function PageViews() {
  const pathname = usePathname();
  useEffect(() => {
    const key = process.env.NEXT_PUBLIC_POSTHOG_KEY;
    if (!key) return;
    if (!started) {
      posthog.init(key, {
        api_host: process.env.NEXT_PUBLIC_POSTHOG_HOST ?? "https://us.i.posthog.com",
        autocapture: false,
        capture_pageview: false,
        capture_pageleave: false,
        disable_session_recording: true,
        persistence: "memory",
        person_profiles: "identified_only",
        before_send: (event) => {
          if (event?.properties) {
            for (const k of ["$current_url", "$referrer", "$initial_current_url", "$initial_referrer", "$pathname"]) {
              const v = event.properties[k];
              if (typeof v === "string") event.properties[k] = v.split(/[?#]/)[0];
            }
          }
          return event;
        },
      });
      started = true;
    }
    posthog.capture("$pageview", { path: safePath(pathname ?? "/") });
  }, [pathname]);
  return null;
}
