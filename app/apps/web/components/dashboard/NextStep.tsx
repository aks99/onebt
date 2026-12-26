import Link from "next/link";
import { Card } from "@onebigtalk/ui";
import type { NextAction } from "@/lib/journey/recommender";
import { NotNow, type NotNowTarget } from "./NotNow";

// A step the workspace put in front of the usual one can be put off. The page adds the target; without it nothing changes.
export type ActionWithNotNow = NextAction & { notNow?: NotNowTarget };

const about = (n: number) => `About ${n} ${n === 1 ? "minute" : "minutes"}`;

// The one primary action on Today and Journey. The stage red fill lives here and nowhere else on those pages.
function NextStepLink({ href, tour = false }: { href: string; tour?: boolean }) {
  return (
    <Link
      href={href}
      data-next-step-link
      data-tour={tour ? "first-task" : undefined}
      className="inline-flex h-11 shrink-0 items-center gap-2 rounded-[var(--radius)] bg-[var(--primary)] px-5 font-medium text-[var(--primary-foreground)]"
    >
      Start this step<span aria-hidden="true" data-arrow>→</span>
    </Link>
  );
}

export function NextStepCard({ action }: { action: ActionWithNotNow }) {
  return (
    <Card data-tour="next-step" data-next-step="card" className="flex flex-col gap-3 border-[var(--border-strong)]">
      <div className="flex items-center justify-between">
        <span className="t-label text-[var(--text-muted)]">YOUR NEXT STEP</span>
        <span className="t-metadata tabular text-[var(--text-muted)]">{about(action.minutes)}</span>
      </div>
      <h2 className="t-title" data-tour="next-step-title">{action.title}</h2>
      <p className="t-body text-[var(--text-secondary)]">Why now: {action.reason}</p>
      <div className="flex flex-wrap items-center gap-3">
        <NextStepLink href={action.href} tour />
        {action.alt && (
          <Link
            href={action.alt.href}
            className="inline-flex min-h-11 items-center gap-1 t-compact text-[var(--text-secondary)] underline underline-offset-2"
          >
            Or: {action.alt.title} ({about(action.alt.minutes).toLowerCase()})<span aria-hidden="true" data-arrow>→</span>
          </Link>
        )}
        {action.notNow && <NotNow {...action.notNow} />}
      </div>
    </Card>
  );
}

export function NextStepBar({ action }: { action: ActionWithNotNow }) {
  return (
    <Card
      data-next-step="bar"
      className="flex flex-col gap-3 border-[var(--border-strong)] sm:flex-row sm:items-center sm:justify-between"
    >
      <div className="flex min-w-0 flex-col gap-1">
        <div className="flex items-center gap-3">
          <span className="t-label text-[var(--text-muted)]">YOUR NEXT STEP</span>
          <span className="t-metadata tabular text-[var(--text-muted)]">{about(action.minutes)}</span>
        </div>
        <h2 className="t-section">{action.title}</h2>
      </div>
      {action.notNow ? (
        <div className="flex flex-wrap items-center gap-3">
          <NextStepLink href={action.href} />
          <NotNow {...action.notNow} />
        </div>
      ) : (
        <NextStepLink href={action.href} />
      )}
    </Card>
  );
}
