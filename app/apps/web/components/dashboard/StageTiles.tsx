import { cx } from "@onebigtalk/ui";
import type { JourneyStage, Stage } from "@/lib/journey/recommender";
import { STAGE_HREF } from "@/lib/journey/progress";
import { LinkCard } from "./links";

// Review #9: hereStage is Stage | null so a completed journey (allDone === true)
// never marks Amplify as "you are here" or aria-current="step".
export function StageTiles({ stages, hereStage }: { stages: JourneyStage[]; hereStage: Stage | null }) {
  return (
    <ol className="grid grid-cols-2 gap-3 lg:grid-cols-4" aria-label="Seven stages">
      {stages.map((s, i) => {
        const isHere = hereStage !== null && s.stage === hereStage;
        return (
          <li key={s.stage}>
            <LinkCard
              href={STAGE_HREF[s.stage]}
              current={isHere}
              aria-current={isHere ? "step" : undefined}
              data-stage={s.stage}
              data-state={s.state}
            >
              <span
                aria-hidden="true"
                className={cx(
                  "mb-1 flex h-8 w-8 shrink-0 items-center justify-center rounded-full border text-[13px] font-medium",
                  s.state === "done"
                    ? "border-[var(--accent-solid)] bg-[var(--accent-solid)] text-[var(--accent-foreground)]"
                    : s.state === "in_progress"
                      ? "border-[var(--text)] bg-[var(--surface)] text-[var(--text)]"
                      : "border-[var(--border)] bg-transparent text-[var(--text-muted)]",
                )}
              >
                {s.state === "done" ? "✓" : i + 1}
              </span>
              <span className={cx("t-body font-medium", s.state === "locked" && "text-[var(--text-secondary)]")}>
                {s.label}
              </span>
              <span className="t-metadata text-[var(--text-muted)]">{s.note}</span>
              {isHere && <span className="t-metadata text-[var(--accent-text)]">you are here</span>}
              <span className="sr-only">
                {s.state === "done" ? "done" : s.state === "in_progress" ? "in progress" : "later"}
              </span>
            </LinkCard>
          </li>
        );
      })}
    </ol>
  );
}
