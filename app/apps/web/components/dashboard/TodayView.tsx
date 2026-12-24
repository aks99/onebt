import { Card, DeadlineChip, StatusBadge } from "@onebigtalk/ui";
import type { JourneyStage, NextAction } from "@/lib/journey/recommender";
import { pillarProgress, summarizePath, upNext, type PipelineGroup, type ReadinessItem } from "@/lib/journey/progress";
import { WeekControls } from "@/components/today/WeekControls";
import { CelebrationBanner } from "@/components/celebrations/CelebrationBanner";
import { GuidedHint } from "@/components/ui/GuidedHint";
import type { Celebration } from "@/lib/phase2b-client";
import { NextStepCard } from "./NextStep";
import { PathStrip } from "./PathMeter";
import { SectionHeader } from "./SectionHeader";
import { UpNext } from "./UpNext";
import { PillarCards } from "./PillarCards";
import { ReadinessList } from "./ReadinessList";
import { EmptyAction } from "./EmptyAction";
import { RowLink } from "./links";

export interface DeadlineRow {
  id: string;
  name: string;
  deadline: string;
  deadlineTime: string | null;
  timezone: string | null;
  timezoneStatus: "stated" | "inferred" | "unknown";
  verifiedAt: string;
}

export interface TodayViewProps {
  talkId: string;
  action: NextAction;
  stages: JourneyStage[];
  celebrations: Celebration[];
  week: { completed: number; target: number; paused: boolean; message: string };
  deadlines: DeadlineRow[];
  deadlinesHidden: boolean;
  deadlinesError?: boolean;
  loadError?: boolean;
  savedTargetsCount: number; // target_list rows only (Review #10)
  trackedEvents: number;
  pipeline: PipelineGroup[];
  applicationsCount: number;
  readiness: ReadinessItem[] | null; // null hides the card
}

export function TodayView(p: TodayViewProps) {
  const summary = summarizePath(p.stages);
  const next = upNext(p.stages);
  return (
    <div className="flex flex-col gap-4 sm:gap-6" data-dashboard="today">
      <section className="flex flex-col gap-3 sm:gap-4">
        <h1 className="t-page-title">Today</h1>
        <NextStepCard action={p.action} />
        <PathStrip stages={p.stages} summary={summary} />
        <CelebrationBanner talkId={p.talkId} items={p.celebrations} />
        <GuidedHint title="How Today works">
          One next action, picked from where you are on your path. Do that, and the rest of the page keeps track of your week, deadlines and pipeline.
        </GuidedHint>
      </section>

      {next.length > 0 && (
        <section className="flex flex-col gap-2 sm:gap-3">
          <SectionHeader title="Up next" note="After this step" />
          <UpNext items={next} />
        </section>
      )}

      <div className="grid gap-4 sm:gap-6 lg:grid-cols-[minmax(0,2fr)_minmax(0,1fr)] lg:gap-4">
        <section className="flex min-w-0 flex-col gap-3 sm:gap-4">
          <Card data-tour="this-week" data-panel="this-week">
            <h2 className="t-label mb-3 text-[var(--text-muted)]" data-tour="this-week-title">
              THIS WEEK
            </h2>
            <WeekControls
              completed={p.week.completed}
              target={p.week.target}
              paused={p.week.paused}
              message={p.week.message}
            />
          </Card>

          <Card data-panel="deadlines">
            <h2 className="t-label mb-3 text-[var(--text-muted)]">DEADLINES</h2>
            {p.deadlinesError ? (
              <p role="alert" className="t-compact text-[var(--danger-text)]">Could not load your upcoming deadlines right now. Refresh in a moment.</p>
            ) : p.deadlines.length === 0 ? (
              p.savedTargetsCount > 0 ? (
                <EmptyAction href="/find/targets" action="Open Targets">
                  Deadlines show here once you start an application. You have {p.savedTargetsCount} saved{" "}
                  {p.savedTargetsCount === 1 ? "event" : "events"}.
                </EmptyAction>
              ) : p.applicationsCount > 0 ? (
                <EmptyAction href="/find/applications" action="Open Applications">
                  No open deadlines right now. You have {p.applicationsCount} tracked{" "}
                  {p.applicationsCount === 1 ? "application" : "applications"}.
                </EmptyAction>
              ) : (
                <EmptyAction href="/find/events" action="Find events">
                  No open deadlines tracked yet.
                </EmptyAction>
              )
            ) : (
              <ul className="flex flex-col gap-2">
                {p.deadlines.map((d) => (
                  <li key={d.id} className="flex flex-col gap-1">
                    <RowLink href={`/find/applications/${d.id}`} className="t-body font-medium">
                      {d.name}
                    </RowLink>
                    <DeadlineChip
                      deadline={d.deadline}
                      deadlineTime={d.deadlineTime}
                      organizerTimezone={d.timezone}
                      timezoneStatus={d.timezoneStatus}
                      verifiedAt={d.verifiedAt}
                      sourceType="curator"
                      hidden={p.deadlinesHidden}
                    />
                  </li>
                ))}
              </ul>
            )}
          </Card>

          <Card data-panel="pipeline">
            <h2 className="t-label mb-3 text-[var(--text-muted)]">PIPELINE</h2>
            {p.applicationsCount === 0 ? (
              <EmptyAction href="/find/applications?log=1" action="Already applied somewhere? Log it.">
                No applications yet.
              </EmptyAction>
            ) : (
              <>
                <ul className="flex flex-wrap gap-2">
                  {p.pipeline.map((g) => (
                    <li key={g.label} className="flex items-center gap-1 t-compact">
                      <StatusBadge status={g.status} />
                      <span className="tabular" data-progress={`pipeline-${g.label}`}>{g.count}</span>
                    </li>
                  ))}
                </ul>
                <RowLink href="/find/applications" className="mt-2 t-compact font-medium">
                  Open Applications
                </RowLink>
              </>
            )}
          </Card>

          {p.readiness && (
            <Card data-panel="readiness">
              <h2 className="t-label mb-3 text-[var(--text-muted)]">READINESS</h2>
              <ReadinessList items={p.readiness} />
            </Card>
          )}
        </section>

        <section className="flex min-w-0 flex-col gap-2 sm:gap-3">
          <SectionHeader title="Your workspace" note="Four parts, one talk" />
          <PillarCards items={pillarProgress(p.stages)} />
        </section>
      </div>
    </div>
  );
}
