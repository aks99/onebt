"use client";
import { useEffect } from "react";
import { Button } from "@onebigtalk/ui";
import { TOUR_PREVIEW_LABEL } from "@/lib/tour/copy";
import { clampStepIndex } from "@/lib/tour/state";
import { useTour } from "./context";

// Client preview trigger for /dev/screens. Keeps the page force-static by reading URL params in an effect.
// Keeps preview query parameters intact so each card has a stable screenshot URL.

export function parsePreviewStep(search: string): { open: boolean; index: number } {
  const params = new URLSearchParams(search);
  if (params.get("tour") !== "1") return { open: false, index: 0 };
  const raw = params.get("step");
  if (raw === null || !/^-?\d+$/.test(raw.trim())) return { open: true, index: 0 };
  return { open: true, index: clampStepIndex(Number.parseInt(raw.trim(), 10)) };
}

export function TourPreviewControls() {
  const { requestStart } = useTour();

  useEffect(() => {
    if (typeof window === "undefined") return;
    const { open, index } = parsePreviewStep(window.location.search);
    if (!open) return;
    return requestStart({ kind: "preview", index });
  }, [requestStart]);

  return (
    <Button
      type="button"
      variant="secondary"
      size="sm"
      onClick={() => requestStart({ kind: "preview", index: 0 })}
    >
      {TOUR_PREVIEW_LABEL}
    </Button>
  );
}
