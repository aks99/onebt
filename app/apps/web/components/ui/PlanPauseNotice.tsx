import Link from "next/link";
import { pausedSentence, RESUME_HREF } from "@/lib/access";

// The plan could not be read: neither "free" nor "paused" is known, so the draft button beside it waits for a reload.
export function PlanUnknownNotice() {
  return <p role="status" className="t-compact text-[var(--text-secondary)]">We could not check your plan just now, so this button is off. Reload the page to try again.</p>;
}

export function PlanPauseNotice({ until }: { until: string | null }) {
  return (
    <p role="status" className="t-compact text-[var(--text-secondary)]">
      {pausedSentence(until)} <Link href={RESUME_HREF} className="underline underline-offset-2">Resume your plan</Link>
    </p>
  );
}
