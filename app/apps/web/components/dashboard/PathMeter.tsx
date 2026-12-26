import { cx } from "@onebigtalk/ui";
import type { JourneyStage } from "@/lib/journey/recommender";
import { STAGE_PLAIN, stagesDoneText, type PathSummary } from "@/lib/journey/progress";
import { LinkCard } from "./links";

export function PathMeter({ stages, summary }: { stages: JourneyStage[]; summary: PathSummary }) {
  return (
    <span data-path-meter className="inline-flex flex-wrap items-center gap-x-3 gap-y-1">
      <span aria-hidden="true" className="flex gap-1">
        {stages.map((s, i) => {
          const kind =
            s.state === "done"
              ? "done"
              : !summary.allDone && i === summary.hereIndex
                ? "here"
                : "later";
          return (
            <span
              key={s.stage}
              data-seg={kind}
              className={cx(
                "block h-1.5 w-5 rounded-full border",
                kind === "done"
                  ? "border-[var(--accent-outline)] bg-[var(--accent-solid)]"
                  : kind === "here"
                    ? "border-[var(--text)] bg-[var(--text)]"
                    : "border-[var(--border-strong)] bg-transparent",
              )}
            />
          );
        })}
      </span>
      <span data-progress="path" className="t-metadata tabular text-[var(--text-secondary)]">
        {stagesDoneText(summary.done, summary.total)}
      </span>
    </span>
  );
}

// Today: how far along the path, as one compact whole-card link to Journey (Review #11).
export function PathStrip({ stages, summary }: { stages: JourneyStage[]; summary: PathSummary }) {
  return (
    <LinkCard href="/journey" compact data-path-strip>
      <span className="flex flex-wrap items-center gap-x-3 gap-y-1">
        <PathMeter stages={stages} summary={summary} />
        {!summary.allDone && summary.here && (
          <span className="t-compact text-[var(--text-secondary)]">You are on Step {summary.hereIndex + 1} of {summary.total}: {STAGE_PLAIN[summary.here.stage]}</span>
        )}
        <span className="t-compact font-medium sm:ml-auto">See your journey</span>
      </span>
    </LinkCard>
  );
}
