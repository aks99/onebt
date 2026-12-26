import type { StageView, StepView } from "@/lib/workspace/types";
import { stepByKey } from "@/lib/workspace/steps";
import { LinkCard } from "./links";

// The first unfinished step the member can use, else the first step of the stage. Without membership a members-only step
// is passed over, because it would only open a page that cannot save.
export function stageTarget(stage: StageView, memberAccess: boolean): StepView | undefined {
  const open = stage.steps.filter((s) => counts(s) && s.state !== "done");
  return open.find((s) => memberAccess || !s.membersOnly) ?? open[0] ?? stage.steps[0];
}

// Links such as the journey map and What's new are not counted in the progress, so they are not "steps left" either.
const counts = (s: StepView) => stepByKey(s.key).counted;
const left = (n: number) => (n === 0 ? "All steps done" : `${n} ${n === 1 ? "step" : "steps"} left`);

export function StageCards({ stages, memberAccess = true }: { stages: StageView[]; memberAccess?: boolean }) {
  return (
    <ul className="grid gap-2.5 sm:grid-cols-2 sm:gap-3 lg:grid-cols-1" aria-label="Your workspace">
      {stages.map((st) => {
        const target = stageTarget(st, memberAccess);
        const remaining = st.steps.filter((s) => counts(s) && s.state !== "done").length;
        return (
          <li key={st.key}>
            <LinkCard href={target?.href ?? "/today"} data-stage={st.key}>
              <span className="t-body font-medium">{st.number}. {st.label}</span>
              <span className="t-compact text-[var(--text-secondary)]">{st.percent}% done · {left(remaining)}</span>
              {target && remaining > 0 && <span className="t-metadata text-[var(--text-muted)]">Next here: {target.label}</span>}
            </LinkCard>
          </li>
        );
      })}
    </ul>
  );
}
