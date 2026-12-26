import Link from "next/link";
import { pausedSentence, RESUME_HREF } from "@/lib/access";

export function PlanPauseNotice({ until }: { until: string | null }) {
  return (
    <p role="status" className="t-compact text-[var(--text-secondary)]">
      {pausedSentence(until)} <Link href={RESUME_HREF} className="underline underline-offset-2">Resume your plan</Link>
    </p>
  );
}
