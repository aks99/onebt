import Link from "next/link";
import { redirect } from "next/navigation";
import { Card, DeadlineChip, StatusBadge, type PipelineStatus } from "@onebigtalk/ui";
import { currentUser, supabaseServer } from "@/lib/supabase/server";
import { currentTalk, loadJourneyState, mondayIso } from "@/lib/talks";
import { briefReady, nextBestAction, weekMessage } from "@/lib/journey/recommender";
import { WeekControls } from "@/components/today/WeekControls";
import { CelebrationBanner } from "@/components/celebrations/CelebrationBanner";
import { GuidedHint } from "@/components/ui/GuidedHint";
import { safeSelect } from "@/lib/phase2-server";
import { computeActiveCelebrations } from "@/lib/phase2b-client";
import { currentRole } from "@/lib/roles";

export const dynamic = "force-dynamic";

// S2.1 Today: one next action, this week, deadlines, pipeline, readiness. Each block reads its own data
// so one failure does not blank the page. Phone-first: a single column that becomes two on md.
export default async function TodayPage() {
  const user = await currentUser();
  if (!user) redirect("/login?next=/today");
  const talk = await currentTalk(user.id);
  if (!talk) {
    const role = await currentRole();
    if (role?.role === "admin") redirect("/admin");
    if (role?.role === "curator") redirect("/curate");
    redirect("/onboarding");
  }
  const sb = await supabaseServer();
  const [journeyState, deadlines, lastWeek, access, sparkFree] = await Promise.all([
    loadJourneyState(user.id, talk),
    sb.from("applications").select("id, status, event_name_manual, events:tracked_catalogue_events(name, application_deadline, deadline_time, deadline_timezone, deadline_timezone_status, last_verified_at, city)")
      .eq("talk_id", talk.id).in("status", ["planned", "researching", "drafting", "ready"]).not("events.application_deadline", "is", null),
    sb.from("week_commitments").select("completed, target, paused").eq("user_id", user.id).eq("week_start", mondayIso(new Date(Date.now() - 7 * 86400000))).maybeSingle(),
    sb.rpc("has_member_access", { p_user: user.id }),
    sb.rpc("is_spark_free", { p_user: user.id }),
  ]);
  const { input, hadError: journeyError } = journeyState;
  const deadlinesError = !!deadlines.error || !!sparkFree.error;
  const hideDeadlines = !!access.error || access.data !== true;
  const suppressDeadlines = !!sparkFree.error || sparkFree.data !== false;
  const dismissals = await safeSelect<{ milestone_key: string }[]>(sb.from("celebration_dismissals").select("milestone_key").eq("talk_id", talk.id));
  const celebrations = computeActiveCelebrations({ ideaLocked: input.ideaLocked, applicationsCount: input.applications.filter((a) => !!a.appliedAt).length, scriptLocked: input.scriptLocked, talkPublished: input.published, dismissedKeys: (dismissals ?? []).map((d) => d.milestone_key) });
  const action = nextBestAction(input);
  const missedLastWeek = !lastWeek.error && !!lastWeek.data && !lastWeek.data.paused && lastWeek.data.completed < lastWeek.data.target;
  const upcoming = (suppressDeadlines || deadlines.error ? [] : (deadlines.data ?? []) as any[])
    .filter((a) => a.events?.application_deadline)
    .sort((a, b) => String(a.events.application_deadline).localeCompare(String(b.events.application_deadline)))
    .slice(0, 3);
  const counts = countBy(input.applications.map((a) => a.status));
  const coreStatuses: PipelineStatus[] = ["planned", "applied", "follow_up_due", "interview", "accepted", "declined"];
  const allStatuses: PipelineStatus[] = [
    "planned", "researching", "drafting", "ready",
    "applied", "follow_up_due", "interview",
    "accepted", "declined", "withdrawn", "reapply",
  ];
  const visiblePipelineStatuses = allStatuses.filter((st) => (counts[st] ?? 0) > 0 || coreStatuses.includes(st));
  const inWrite = ["write", "rehearse", "perform", "amplify"].includes(input.stage) || input.path !== "apply";

  return (
    <div className="grid gap-4 md:grid-cols-[minmax(0,2fr)_minmax(0,1fr)]">
      <section className="flex flex-col gap-4 md:col-span-2">
        <h1 className="t-page-title">Today</h1>
        {(journeyError || lastWeek.error || access.error) && (
          <p role="alert" className="rounded-[var(--radius)] border border-[var(--border)] bg-[var(--surface-2)] p-3 t-compact text-[var(--danger-text)]">
            Some of your progress could not be loaded right now. Refresh the page in a moment if anything looks incomplete.
          </p>
        )}
        <CelebrationBanner talkId={talk.id} items={celebrations} />
        <GuidedHint title="How Today works">One next action, picked from where you are on your path. Do that, and the rest of the page keeps track of your week, deadlines and pipeline.</GuidedHint>
        <Card className="flex flex-col gap-3 border-[var(--border-strong)]">
          <div className="flex items-center justify-between"><span className="t-label text-[var(--text-muted)]">NEXT</span><span className="t-metadata tabular text-[var(--text-muted)]">{action.minutes} min</span></div>
          <h2 className="t-title">{action.title}</h2>
          <p className="t-body text-[var(--text-secondary)]">{action.reason}</p>
          <div className="flex flex-wrap items-center gap-3">
            <Link href={action.href} className="inline-flex h-11 items-center rounded-[var(--radius)] bg-[var(--primary)] px-5 font-medium text-[var(--primary-foreground)]">Start</Link>
            {action.alt && <Link href={action.alt.href} className="inline-flex min-h-11 items-center t-compact text-[var(--text-secondary)] underline underline-offset-2">or: {action.alt.title} ({action.alt.minutes} min)</Link>}
          </div>
        </Card>
      </section>

      <section className="flex flex-col gap-4">
        <Card>
          <h2 className="t-label mb-3 text-[var(--text-muted)]">THIS WEEK</h2>
          <WeekControls completed={input.weekCompleted} target={input.weekTarget} paused={input.weekPaused} message={weekMessage(input, missedLastWeek)} />
        </Card>

        <Card>
          <h2 className="t-label mb-3 text-[var(--text-muted)]">DEADLINES</h2>
          {deadlinesError ? (
            <p role="alert" className="t-compact text-[var(--danger-text)]">Deadlines could not be loaded right now. Refresh the page in a moment.</p>
          ) : upcoming.length === 0 ? (
            input.trackedEvents > 0
              ? <p className="t-compact text-[var(--text-secondary)]">Deadlines show here once you start an application. You have {input.trackedEvents} saved {input.trackedEvents === 1 ? "event" : "events"}: <Link className="underline" href="/find/targets">open Targets</Link>.</p>
              : <p className="t-compact text-[var(--text-secondary)]">No open deadlines tracked yet. <Link className="underline" href="/find/events">Find events</Link>.</p>
          ) : (
            <ul className="flex flex-col gap-2">
              {upcoming.map((a) => (
                <li key={a.id} className="flex flex-col gap-1">
                  <Link href={`/find/applications/${a.id}`} className="t-body font-medium">{a.events?.name ?? a.event_name_manual}</Link>
                  <DeadlineChip deadline={a.events.application_deadline} deadlineTime={a.events.deadline_time} organizerTimezone={a.events.deadline_timezone}
                    timezoneStatus={a.events.deadline_timezone_status ?? "unknown"} verifiedAt={a.events.last_verified_at ?? null} sourceType="curator" hidden={hideDeadlines} />
                </li>
              ))}
            </ul>
          )}
        </Card>
      </section>

      <section className="flex flex-col gap-4">
        <Card>
          <h2 className="t-label mb-3 text-[var(--text-muted)]">PIPELINE</h2>
          {input.applications.length === 0 ? (
            <p className="t-compact text-[var(--text-secondary)]">No applications yet. <Link className="underline" href="/find/applications?log=1">Already applied somewhere? Log it.</Link></p>
          ) : (
            <ul className="flex flex-wrap gap-2">
              {visiblePipelineStatuses.map((status) => (
                <li key={status} className="flex items-center gap-1 t-compact"><StatusBadge status={status} /><span className="tabular">{counts[status] ?? 0}</span></li>
              ))}
            </ul>
          )}
        </Card>

        {/* A member who arrived with the talk already published has no brief, script or beats here; an all-empty checklist would read as work still owed. */}
        {inWrite && !(input.path === "published" && input.briefChars === 0 && !input.scriptLocked && input.beatsTotal === 0) && (
          <Card>
            <h2 className="t-label mb-3 text-[var(--text-muted)]">READINESS</h2>
            <ul className="grid grid-cols-1 gap-1 t-compact sm:grid-cols-2">
              <Ready ok={briefReady(input)} label={input.briefChars >= 500 && !input.briefSaved ? "brief not saved yet" : `brief ${Math.min(input.briefChars, 500)}/500`} />
              <Ready ok={input.outlineFinal} label="outline final" />
              <Ready ok={input.scriptLocked} label="script locked" />
              <Ready ok={input.fitToTime === true} label={input.fitToTime === null ? (input.scriptLocked ? "fit to time: locked script not timed yet" : "fit to time: no run yet") : input.fitToTime ? "last run under the slot" : "last run over the slot"} />
              <Ready ok={input.beatsTotal > 0 && input.beatsMastered >= input.beatsTotal} label={`beats mastered ${input.beatsMastered}/${input.beatsTotal}`} />
            </ul>
          </Card>
        )}
      </section>
    </div>
  );
}

function Ready({ ok, label }: { ok: boolean; label: string }) {
  return <li className="flex items-center gap-2"><span aria-hidden className={ok ? "text-[var(--success-text)]" : "text-[var(--text-muted)]"}>{ok ? "✓" : "○"}</span><span className={ok ? undefined : "text-[var(--text-secondary)]"}>{label}</span><span className="sr-only">{ok ? "done" : "not yet"}</span></li>;
}

function countBy(list: string[]) {
  return list.reduce<Record<string, number>>((acc, k) => { acc[k] = (acc[k] ?? 0) + 1; return acc; }, {});
}
