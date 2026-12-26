"use client";
import { stepForPath } from "@/lib/workspace/steps";

// First thing in <main> on a screen that is a step: which step it is and why it matters. Not a heading: the page's own
// h1 follows. Nothing on a screen that is not a step. Chrome, so it does not print.
export function StepKicker({ path }: { path: string }) {
  const step = stepForPath(path);
  if (!step) return null;
  return (
    <div data-step-kicker className="mb-4 print:hidden">
      <p className="flex flex-wrap items-center gap-2">
        <span className="t-label text-[var(--accent-text)]">{step.kicker}</span>
        <span className="t-metadata tabular rounded-[var(--radius)] border border-[var(--border)] px-1.5 text-[var(--text-secondary)]">{step.code}</span>
      </p>
      <p className="t-lede mt-1 text-[var(--text-secondary)]">{step.promise}</p>
    </div>
  );
}
