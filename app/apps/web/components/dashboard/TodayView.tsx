import { Card, DeadlineChip, StatusBadge } from "@onebigtalk/ui";
import type { JourneyStage, NextAction } from "@/lib/journey/recommender";
import { pillarProgress, summarizePath, upNext, type PipelineGroup, type ReadinessItem, type UpNextItem } from "@/lib/journey/progress";
import { WeekControls } from "@/components/today/WeekControls";
import { CelebrationBanner } from "@/components/celebrations/CelebrationBanner";
import { ErrorNote } from "@/components/ui/ErrorNote";
import { GuidedHint } from "@/components/ui/GuidedHint";
import type { Celebration } from "@/lib/phase2b-client";
import { NextStepCard } from "./NextStep";
import { PathStrip } from "./PathMeter";
import { SectionHeader } from "./SectionHeader";
import { UpNext } from "./UpNext";
import { PillarCards } from "./PillarCards";
import { ResumeCard } from "./ResumeCard";
import { StageCards } from "./StageCards";
import type { WorkspaceView } from "@/lib/workspace/types";
import { ReadinessList } from "./ReadinessList";
import { EmptyAction } from "./EmptyAction";
import { RowLink } from "./links";
import Link from "next/link";
import { overdueLine } from "@/lib/journey/deadlines";

export interface DeadlineRow {
  id: string;
  name: string;
  deadline: string;
  deadlineTime: string | null;
  timezone: string | null;
  timezoneStatus: "stated" | "inferred" | "unknown";
  // When a curator last verified the deadline. null when no verification date is recorded: the chip then says
  // "verification date unknown" instead of calling the deadline verified today (Codex audit, finding 34).
  verifiedAt: string | null;
}

export interface TodayViewProps {
  talkId: string;
  action: NextAction;
  stages: JourneyStage[];
  celebrations: Celebration[];
  week: { completed: number; target: number; paused: boolean; message: string };
  deadlines: DeadlineRow[];
  deadlinesHidden: boolean;
  overdueCount?: number; // unsent applications whose deadline has passed (A1-M9)
  deadlinesError?: boolean;
  // P1-L2: the member cannot see deadline dates (free plan, or a paused plan). The panel says so instead of promising
  // deadlines that will never appear. "paused" points to /me/plan to resume, "plans" to /pricing.
  // P2-M6: paid reviews that came back and have not been opened. The card goes away once the member reads one.
  reviewsReady?: { count: number; firstId: string } | null;
  deadlinesLocked?: "plans" | "paused";
  // Part of the member's progress (journey, last week, access) could not be read, so what is shown may be
  // incomplete. Said at the top of the page, above the next step it may have affected (finding 33).
  loadError?: boolean;
  savedTargetsCount: number; // target_list rows only (Review #10)
  // The saved-target count could not be read. 0 then means "unknown", not "none": the deadlines panel must not
  // send a member who has saved events off to find new ones (finding 57).
  savedTargetsError?: boolean;
  trackedEvents: number;
  pipeline: PipelineGroup[];
  applicationsCount: number;
  readiness: ReadinessItem[] | null; // null hides the card
  // The five-stage workspace (switch on, facts readable). Absent or null: the page is exactly as it was.
  workspace?: WorkspaceView | null;
}

// "Up next" previews the stages after this one. On a wide screen it sits in a row of three above the panels. On a
// phone the same three cards stack, and above the panels they pushed This Week and Deadlines a full screen down
// (finding 55). So it is placed twice and shown once: above the panels from the lg breakpoint up, and after
// Deadlines below it. The hidden copy is display: none, so it is out of the tab order and the reading order too.
function UpNextSection({ items, slot }: { items: UpNextItem[]; slot: "wide" | "narrow" }) {
  if (items.length === 0) return null;
  return (
    <section
      data-up-next-slot={slot}
      className={slot === "wide" ? "hidden flex-col gap-3 lg:flex" : "flex flex-col gap-2 sm:gap-3 lg:hidden"}
    >
      <SectionHeader title="Up next" note="After this step" />
      <UpNext items={items} />
    </section>
  );
}

export function TodayView(p: TodayViewProps) {
  const summary = summarizePath(p.stages);
  const next = upNext(p.stages);
  return (
    <div className="flex flex-col gap-4 sm:gap-6" data-dashboard="today">
      <section className="flex flex-col gap-3 sm:gap-4">
        <h1 className="t-page-title">Today</h1>
        {p.loadError && (
          <p role="alert" data-today-load-error className="rounded-[var(--radius)] border border-[var(--border)] bg-[var(--surface-2)] p-3 t-compact text-[var(--danger-text)]">
            Some of your progress could not be loaded right now, so this page may be incomplete. Your work is saved. Refresh the page in a moment before acting on the next step.
          </p>
        )}
        {p.reviewsReady && (
          <Card data-panel="review-ready">
            <h2 className="t-section">{p.reviewsReady.count === 1 ? "Your review is ready to read" : `Your ${p.reviewsReady.count} reviews are ready to read`}</h2>
            <p className="t-compact text-[var(--text-secondary)]">A coach has sent back the written notes you paid for.</p>
            <RowLink href={`/reviews#review-${p.reviewsReady.firstId}`}>Read your review</RowLink>
          </Card>
        )}
        {p.workspace && <ResumeCard view={p.workspace} saved={!p.loadError} />}
        <NextStepCard action={p.action} />
        <PathStrip stages={p.stages} summary={summary} />
        <CelebrationBanner talkId={p.talkId} items={p.celebrations} />
        <GuidedHint title="How Today works">
          One next action, picked from where you are on your path. Do that, and the rest of the page keeps track of your week, deadlines and applications.
        </GuidedHint>
      </section>

      <UpNextSection items={next} slot="wide" />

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
              <ErrorNote>Could not load your upcoming deadlines right now. Refresh in a moment.</ErrorNote>
            ) : p.deadlinesLocked ? (
              p.deadlinesLocked === "paused" ? (
                <EmptyAction href="/me/plan" action="Resume your plan">
                  Deadline dates are shown to members. They come back when your plan is resumed.
                </EmptyAction>
              ) : (
                <EmptyAction href="/pricing" action="See the plans">
                  Deadline dates are shown to members.
                </EmptyAction>
              )
            ) : p.deadlines.length === 0 ? (
              p.savedTargetsError ? (
                <EmptyAction href="/find/targets" action="Open Saved events">
                  No open deadlines to show. Your saved events could not be counted right now, so open Saved events to check them.
                </EmptyAction>
              ) : p.savedTargetsCount > 0 ? (
                <EmptyAction href="/find/targets" action="Open Saved events">
                  Deadlines show here once you start an application. You have {p.savedTargetsCount} saved{" "}
                  {p.savedTargetsCount === 1 ? "event" : "events"}.
                </EmptyAction>
              ) : p.applicationsCount > 0 ? (
                <EmptyAction href="/find/applications" action="Open Applications">
                  No open deadlines right now. You have {p.applicationsCount}{" "}
                  {p.applicationsCount === 1 ? "application" : "applications"}.
                </EmptyAction>
              ) : (
                <EmptyAction href="/find/events" action="Find events">
                  No deadlines to watch yet. They appear here once you start an application.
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
            {!p.deadlinesError && !p.deadlinesLocked && (p.overdueCount ?? 0) > 0 && (
              <p className="mt-3 t-compact" data-overdue>
                <Link href="/find/applications" className="inline-flex min-h-11 items-center text-[var(--text-secondary)] underline">{overdueLine(p.overdueCount ?? 0)}</Link>
              </p>
            )}
          </Card>

          <UpNextSection items={next} slot="narrow" />

          <Card data-panel="pipeline">
            <h2 className="t-label mb-3 text-[var(--text-muted)]">YOUR APPLICATIONS</h2>
            {p.applicationsCount === 0 ? (
              <EmptyAction href="/find/applications?log=1" action="Already applied somewhere? Log it.">
                No applications yet. When you have picked an event, your applications show here.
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
          <SectionHeader title="Your workspace" note={p.workspace ? "Five stages, one talk" : "Four parts, one talk"} />
          {p.workspace ? <StageCards stages={p.workspace.stages} memberAccess={p.workspace.memberAccess} /> : <PillarCards items={pillarProgress(p.stages)} />}
          <RowLink href="/journey/checklist">Print my checklist</RowLink>
        </section>
      </div>
    </div>
  );
}
