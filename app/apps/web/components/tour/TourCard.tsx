"use client";
import { Button } from "@onebigtalk/ui";
import { TOUR_BACK_LABEL, TOUR_SKIP_LABEL } from "@/lib/tour/copy";
import type { TourCardProps } from "@/lib/tour/types";

interface PositionedTourCardProps extends TourCardProps {
  top?: number;
  left?: number;
}

export function TourCard({
  step,
  maxWidth,
  maxHeight,
  top,
  left,
  onPrimary,
  onBack,
  onSkip,
  primaryRef,
  scrollerRef,
  liveText,
}: PositionedTourCardProps) {
  const safeMaxW = Math.max(0, maxWidth);
  const safeMaxH = Math.max(0, maxHeight);
  const style: React.CSSProperties = {
    width: `${Math.min(370, safeMaxW)}px`,
    maxWidth: `${safeMaxW}px`,
    maxHeight: `${safeMaxH}px`,
  };
  if (typeof top === "number" && Number.isFinite(top)) style.top = `${top}px`;
  if (typeof left === "number" && Number.isFinite(left)) style.left = `${left}px`;

  return (
    <div className="obt-tour-card" style={style}>
      <div className="obt-tour-text" ref={scrollerRef}>
        <p className="obt-tour-label">{step.label}</p>
        <h2 className="t-title mt-1">{step.title}</h2>
        <div className="mt-2 flex flex-col gap-1">
          {step.lines.map((line, i) => (
            <p key={i} className="t-compact text-[var(--text-secondary)]">
              {line}
            </p>
          ))}
          {step.emphasis && <p className="t-compact obt-tour-next">{step.emphasis}</p>}
        </div>
      </div>

      <div className="obt-tour-foot">
        <div className="flex flex-wrap items-center justify-end gap-2">
          {step.showSkip && (
            <button
              type="button"
              onClick={onSkip}
              className="mr-auto inline-flex min-h-11 items-center t-compact text-[var(--text-secondary)] underline underline-offset-2 hover:text-[var(--text)]"
            >
              {TOUR_SKIP_LABEL}
            </button>
          )}
          {step.showBack && (
            <Button type="button" variant="secondary" size="sm" onClick={onBack}>
              {TOUR_BACK_LABEL}
            </Button>
          )}
          <Button type="button" variant="primary" size="sm" ref={primaryRef} onClick={onPrimary}>
            {step.primary}
          </Button>
        </div>

        <div className="obt-tour-dots" aria-hidden="true">
          {Array.from({ length: step.dotsTotal }, (_, i) => (
            <i
              key={i}
              data-on={i < step.dotsOn ? "" : undefined}
              data-now={i === step.dotsNow ? "" : undefined}
            />
          ))}
        </div>
      </div>

      <p className="sr-only" role="status" aria-live="polite" aria-atomic="true">
        {liveText}
      </p>
    </div>
  );
}
