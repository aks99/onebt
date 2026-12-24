"use client";
import { useEffect, useRef } from "react";
import { stripTourParam } from "@/lib/tour/replay-param";
import type { TourTriggerProps } from "@/lib/tour/types";
import { useTour } from "./context";

// Mounted only by /today. Reads the replay parameter from the live URL once per mount,
// strips it immediately with replaceState(null, "", url), and requests start through TourProvider.
// Review #14: never cache "replay" in modeRef while onboardingComplete is false.

export function TourTrigger({ onboardingComplete }: TourTriggerProps) {
  const { requestStart } = useTour();
  const modeRef = useRef<"auto" | "replay" | null>(null);

  useEffect(() => {
    if (typeof window === "undefined") return;

    if (modeRef.current === null) {
      const { found, url } = stripTourParam(window.location.href);
      if (found) {
        window.history.replaceState(null, "", url);
      }
      modeRef.current = found && onboardingComplete ? "replay" : "auto";
    }

    if (!onboardingComplete) return;
    return requestStart({ kind: modeRef.current });
  }, [onboardingComplete, requestStart]);

  return null;
}
