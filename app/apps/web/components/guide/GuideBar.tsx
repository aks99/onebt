import Link from "next/link";
import { guideFor } from "@/lib/journey/guide";

// One line under the navigation, in Guided mode: the step this screen belongs to, the screen, and what comes next.
// It is a <nav>, so the print styles hide it with the rest of the navigation.
// Long labels wrap instead of running off a 320px screen or an extra large size.
const linkClass = "inline-flex min-w-0 items-center break-words underline underline-offset-2 pointer-coarse:min-h-11";
// On a phone the bar is two short rows: the step, then Next. The rest stays in the reading order for a screen reader
// and shows again from 640px. A screen with no step keeps "You are on" in view, since it is all the bar says.
const phoneHidden = "max-sm:sr-only";
const Dot = () => <span aria-hidden="true" className="hidden sm:inline">·</span>;

export function GuideBar({ path }: { path: string }) {
  const g = guideFor(path);
  if (!g) return null;
  return (
    <nav aria-label="Where you are" data-guide-bar className="border-b border-[var(--border-subtle)] bg-[var(--surface-2)]">
      <div className="mx-auto flex w-full max-w-[var(--content-max)] flex-col gap-y-1 px-4 py-2 t-compact sm:flex-row sm:flex-wrap sm:items-center sm:gap-x-3 md:pl-[calc(var(--rail)+24px)] md:pr-6">
        {g.step && <><span data-guide="step" className="min-w-0 break-words font-medium">Step {g.step.number} of 7: {g.step.plain}</span><Dot /></>}
        <span data-guide="here" className={`min-w-0 break-words text-[var(--text-secondary)] ${g.step ? phoneHidden : ""}`}>You are on: <strong className="font-medium text-[var(--text)]">{g.screen}</strong>{g.extra ? " (extra tool)" : ""}</span>
        {g.note && <><Dot /><span data-guide="note" className={`min-w-0 break-words text-[var(--text-secondary)] ${phoneHidden}`}>{g.note}</span></>}
        {/* One line for both links on a phone; from 640px the wrapper disappears and they sit in the row. */}
        {(g.next || g.back) && (
          <span className="flex flex-wrap items-center justify-between gap-x-4 sm:contents">
            {g.next && <><Dot /><Link data-guide="next" href={g.next.href} className={linkClass}>Next: {g.next.label}</Link></>}
            {g.back && <Link data-guide="back" href="/today" className={`${linkClass} sm:ml-auto`}>Back to Today</Link>}
          </span>
        )}
      </div>
    </nav>
  );
}
