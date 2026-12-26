"use client";
import { useId } from "react";

// The member's own writing surface: a paper box with a label, so it is clear which words are theirs.
export function YourTurn({ label = "YOUR TURN", hint, children }: { label?: string; hint?: string; children: React.ReactNode }) {
  const id = useId();
  return (
    <section aria-labelledby={`${id}-l`} className="paper flex flex-col gap-2 rounded-[var(--radius)] border border-[var(--border)] p-3 sm:p-4">
      <p id={`${id}-l`} className="t-label tracking-wide text-[var(--text-secondary)]">{label}</p>
      {hint && <p className="t-compact text-[var(--text-secondary)]">{hint}</p>}
      {children}
    </section>
  );
}
