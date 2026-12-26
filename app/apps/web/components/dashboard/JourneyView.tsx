import { Card } from "@onebigtalk/ui";
import type { JourneyStage, NextAction } from "@/lib/journey/recommender";
import { summarizePath } from "@/lib/journey/progress";
import { CelebrationBanner } from "@/components/celebrations/CelebrationBanner";
import type { Celebration } from "@/lib/phase2b-client";
import { NextStepBar } from "./NextStep";
import { PathMeter } from "./PathMeter";
import { SectionHeader } from "./SectionHeader";
import { StageTiles } from "./StageTiles";
import { EmptyAction } from "./EmptyAction";
import { RowLink } from "./links";

export interface JourneyApplicationRow {
  id?: string;
  line: string;
}

export interface JourneyViewProps {
  talkId: string;
  action: NextAction;
  stages: JourneyStage[];
  celebrations: Celebration[];
  milestones: { key: string; label: string; date: string }[];
  milestoneEmpty: { text: string; href: string; action: string };
  applications: JourneyApplicationRow[];
}

export function JourneyView(p: JourneyViewProps) {
  const summary = summarizePath(p.stages);
  return (
    <div className="flex flex-col gap-6" data-dashboard="journey">
      <section className="flex flex-col gap-4">
        <h1 className="t-page-title">Your journey: 7 steps</h1>
        <NextStepBar action={p.action} />
        <CelebrationBanner talkId={p.talkId} items={p.celebrations} />
      </section>

      <section className="flex flex-col gap-3">
        <SectionHeader title="Your 7 steps">
          <PathMeter stages={p.stages} summary={summary} />
        </SectionHeader>
        <StageTiles stages={p.stages} hereStage={summary.allDone || !summary.here ? null : summary.here.stage} />
        <RowLink href="/journey/checklist">Print my checklist</RowLink>
      </section>

      <div className="grid gap-4 lg:grid-cols-2">
        <Card data-panel="milestones">
          <h2 className="t-section mb-2">Milestones</h2>
          {p.milestones.length === 0 ? (
            <EmptyAction href={p.milestoneEmpty.href} action={p.milestoneEmpty.action}>
              {p.milestoneEmpty.text}
            </EmptyAction>
          ) : (
            <ul className="flex flex-col gap-1 t-compact">
              {p.milestones.map((m) => (
                <li key={m.key}>
                  {m.label} <span className="text-[var(--text-muted)]">({m.date})</span>
                </li>
              ))}
            </ul>
          )}
        </Card>

        <Card data-panel="applications">
          <h2 className="t-section mb-2">Applications</h2>
          {p.applications.length === 0 ? (
            <EmptyAction href="/find/applications?log=1" action="Log one I already sent">
              You have not applied anywhere yet. That is normal at this point.
            </EmptyAction>
          ) : (
            <>
              <ul className="flex flex-col t-compact">
                {p.applications.map((a, i) => (
                  <li key={a.id ?? i}>
                    <RowLink href={a.id ? `/find/applications/${a.id}` : "/find/applications"} className="t-compact">
                      {a.line}
                    </RowLink>
                  </li>
                ))}
              </ul>
              <RowLink href="/find/applications?log=1" className="mt-2 t-compact font-medium">
                Log one I already sent
              </RowLink>
            </>
          )}
        </Card>
      </div>
    </div>
  );
}
