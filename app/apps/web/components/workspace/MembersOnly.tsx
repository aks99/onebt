import { Children } from "react";
import Link from "next/link";
import { RESUME_HREF, pausedSentence, type PlanState } from "@/lib/access";

// What a free member sees in place of a member feature (owner decisions 4A and 2A): what it does, and the way to the plans.
// No price here: /pricing is the one page that states prices. A paused member already has a plan, so they get the way
// back to it instead. Anything they saved while they were a member is passed as children and stays readable.
export function MembersOnly({ title, lead, points, plan, level = 1, children }: {
  title: string; lead: string; points: string[]; plan?: PlanState | null; level?: 1 | 2; children?: React.ReactNode;
}) {
  const Title = level === 1 ? "h1" : "h2";
  const paused = !!plan?.paused;
  return (
    <div data-members-only className="flex flex-col gap-4">
      <Title className={level === 1 ? "t-page-title" : "t-section"}>{title}</Title>
      <section aria-label="Member feature" className="flex flex-col gap-3 rounded-[var(--radius-card)] border border-[var(--border)] bg-[var(--surface)] p-4 sm:p-6">
        <p className="t-label tracking-wide text-[var(--text-secondary)]">{paused ? "YOUR PLAN IS PAUSED" : "PART OF MEMBERSHIP"}</p>
        <p className="t-lede">{lead}</p>
        <ul className="list-disc pl-5 t-body">{points.map((p) => <li key={p}>{p}</li>)}</ul>
        <p className="t-compact text-[var(--text-secondary)]">{paused ? `${pausedSentence(plan?.pausedUntil)} Resume it to use this again.` : "This feature comes with a paid plan."}</p>
        <div>
          <Link href={paused ? RESUME_HREF : "/pricing"} className="inline-flex min-h-11 items-center justify-center rounded-[var(--radius)] bg-[var(--primary)] px-4 py-2 text-center t-body font-[500]! text-[var(--primary-foreground)] hover:bg-[var(--primary-hover)]">{paused ? "Resume your plan" : "See the plans"}</Link>
        </div>
      </section>
      {/* An empty list is not something they saved. */}
      {Children.toArray(children).length > 0 && (
        <section aria-label="What you saved" className="flex flex-col gap-3">
          <p className="t-compact text-[var(--text-secondary)]">What you saved is still yours. You can read and copy it here.</p>
          {children}
        </section>
      )}
    </div>
  );
}
