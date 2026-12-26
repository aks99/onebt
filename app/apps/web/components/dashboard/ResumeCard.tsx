import Link from "next/link";
import { Card } from "@onebigtalk/ui";
import { ProgressBar } from "@/components/workspace/ProgressBar";
import { stepByKey } from "@/lib/workspace/steps";
import type { WorkspaceView } from "@/lib/workspace/types";

// Where the member stands in the whole workspace, above the one next step. It reads the same view as the rail and the
// bar, so the numbers match. `saved` is false when Today could not read part of the member's progress: it then says
// nothing about being saved. The red fill stays on NextStepCard; this link is a quiet one.
export function ResumeCard({ view, saved = true }: { view: WorkspaceView; saved?: boolean }) {
  const { done, total, percent, next, firstName } = view;
  return (
    <Card data-resume-card className="flex flex-col gap-3">
      <h2 className="t-section">{firstName ? `Welcome back, ${firstName}` : "Welcome back"}</h2>
      {next ? (
        <>
          <p className="t-compact text-[var(--text-secondary)]">{done} of {total} completed{saved ? " · everything's saved" : ""}</p>
          <ProgressBar percent={percent} done={done} total={total} compact />
          <Link href={next.href} className="inline-flex min-h-11 items-center gap-1 self-start t-compact font-medium text-[var(--text-secondary)] underline underline-offset-2">
            Continue: {next.label}<span aria-hidden="true" data-arrow>→</span>
          </Link>
        </>
      ) : (
        <>
          <p className="t-compact text-[var(--text-secondary)]">All {total} steps are complete.{saved ? " Everything's saved." : ""}</p>
          <ProgressBar percent={percent} done={done} total={total} compact />
          <Link href={stepByKey("whats_new").href} className="inline-flex min-h-11 items-center gap-1 self-start t-compact font-medium text-[var(--text-secondary)] underline underline-offset-2">
            What&apos;s new<span aria-hidden="true" data-arrow>→</span>
          </Link>
        </>
      )}
    </Card>
  );
}
