"use client";
import { cx } from "@onebigtalk/ui";

// One bar for the rail and the resume card, so the number is the same everywhere. The words come with it: the line is
// the bar's text value, so a screen reader hears what the eye reads. `compact` keeps the bar and its text value but
// leaves the visible line out, for a place that already prints its own sentence.
export function progressLine(percent: number, done: number, total: number): string {
  return `${percent}% done · ${done} of ${total} completed`;
}

export function ProgressBar({ percent, done, total, compact = false }: { percent: number; done: number; total: number; compact?: boolean }) {
  const value = Math.max(0, Math.min(100, Math.round(percent)));
  const line = progressLine(value, done, total);
  return (
    <div data-progress className="flex flex-col gap-1.5">
      {!compact && <p className="t-compact text-[var(--text-secondary)]">{line}</p>}
      <div role="progressbar" aria-label="Workspace progress" aria-valuemin={0} aria-valuemax={100} aria-valuenow={value} aria-valuetext={line}
        className={cx("w-full overflow-hidden rounded-full bg-[var(--surface-2)] shadow-[inset_0_0_0_1px_var(--border-subtle)]", compact ? "h-1.5" : "h-2")}>
        <div className="h-full rounded-full bg-[var(--accent-solid)]" style={{ width: `${value}%` }} />
      </div>
    </div>
  );
}
