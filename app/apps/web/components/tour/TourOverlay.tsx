"use client";
import { useRef } from "react";
import { TOUR_DIALOG_LABEL } from "@/lib/tour/copy";
import type { TourOverlayProps } from "@/lib/tour/types";

export function TourOverlay({
  layout,
  moving,
  instant,
  onGlideEnd,
  children,
}: TourOverlayProps) {
  const holeRef = useRef<HTMLDivElement | null>(null);

  const holeStyle: React.CSSProperties = layout.hole
    ? {
        top: `${layout.hole.top}px`,
        left: `${layout.hole.left}px`,
        width: `${layout.hole.width}px`,
        height: `${layout.hole.height}px`,
      }
    : {
        top: `${layout.card.top}px`,
        left: `${layout.card.left}px`,
        width: "0px",
        height: "0px",
      };

  const handleTransitionEnd = (e: React.TransitionEvent<HTMLDivElement>) => {
    if (!holeRef.current || e.target !== holeRef.current) return;
    onGlideEnd();
  };

  return (
    <div
      className="obt-tour"
      role="dialog"
      aria-modal="true"
      aria-label={TOUR_DIALOG_LABEL}
      data-moving={moving ? "" : undefined}
      data-instant={instant ? "" : undefined}
    >
      <div
        ref={holeRef}
        className="obt-tour-hole"
        aria-hidden="true"
        data-none={layout.hole ? undefined : ""}
        style={holeStyle}
        onTransitionEnd={handleTransitionEnd}
      />
      {children}
    </div>
  );
}
