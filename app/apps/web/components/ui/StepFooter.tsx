import Link from "next/link";

// The foot of every screen on the main path: the way back on the left, the one next step on the right.
// `verbatim` shows the label as it is, without "Next: " in front.
export interface StepFooterProps {
  back?: { href: string; label: string };
  next?: { href: string; label: string; verbatim?: boolean };
  lead?: string;
}
export function StepFooter({ back, next, lead = "Finished here?" }: StepFooterProps) {
  if (!back && !next) return null;
  return (
    <nav aria-label="Next step" data-step-footer className="mt-6 flex flex-col gap-3 border-t border-[var(--border)] pt-4 sm:flex-row sm:items-center sm:justify-between">
      {back ? <Link href={back.href} className="inline-flex min-h-11 items-center self-start t-body underline underline-offset-2">← Back: {back.label}</Link> : <span className="hidden sm:block" />}
      {next && (
        <div className="flex flex-col gap-2 sm:flex-row sm:items-center sm:gap-3">
          <span className="t-body text-[var(--text-secondary)]">{lead}</span>
          <Link href={next.href} className="inline-flex min-h-11 items-center justify-center rounded-[var(--radius)] bg-[var(--primary)] px-4 py-2 text-center t-body font-[500]! text-[var(--primary-foreground)] hover:bg-[var(--primary-hover)]">{next.verbatim ? next.label : `Next: ${next.label}`}</Link>
        </div>
      )}
    </nav>
  );
}
