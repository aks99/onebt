import type { JourneyStage, Stage } from "@/lib/journey/recommender";
import { cx } from "@onebigtalk/ui";
import { STAGE_HREF, STAGE_PLAIN } from "@/lib/journey/progress";
import { LinkCard } from "./links";

// Review #9: hereStage is Stage | null so a completed journey (allDone === true)
// never marks Amplify as "you are here" or aria-current="step".
export function StageTiles({ stages, hereStage }: { stages: JourneyStage[]; hereStage: Stage | null }) {
  return (
    <ol className="grid grid-cols-2 gap-3 lg:grid-cols-4" aria-label="Your 7 steps">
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
              <span className="t-label flex items-center gap-2 text-[var(--text-secondary)]">
                Step {i + 1}
                {s.state === "done" && <span className="font-medium text-[var(--success-text)]"><span aria-hidden="true">✓ </span>Done</span>}
              </span>
              <span className={cx("t-body font-medium", s.state === "locked" && "text-[var(--text-secondary)]")}>
                {s.label}
              </span>
              <span className="t-compact text-[var(--text-secondary)]">{STAGE_PLAIN[s.stage]}</span>
              <span className="t-metadata text-[var(--text-muted)]">{s.note}</span>
              {isHere && <span className="t-compact font-[500]! text-[var(--accent-text)]">You are here</span>}
              {s.state !== "done" && <span className="sr-only">{s.state === "in_progress" ? "in progress" : "later"}</span>}
            </LinkCard>
          </li>
        );
      })}
    </ol>
  );
}
