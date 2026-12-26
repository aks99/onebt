import { redirect } from "next/navigation";
import { currentUser, supabaseServer } from "@/lib/supabase/server";
import { currentTalk, mondayIso } from "@/lib/talks";
import { journeyStateFor, notNowFor, workspaceForPage } from "@/lib/workspace/load";
import { computeJourney, nextBestAction, weekMessage } from "@/lib/journey/recommender";
import { pipelineGroups, readinessItems } from "@/lib/journey/progress";
import { TodayView, type DeadlineRow } from "@/components/dashboard/TodayView";
import { TourTrigger } from "@/components/tour";
import { safeSelect } from "@/lib/phase2-server";
import { computeActiveCelebrations } from "@/lib/phase2b-client";
import { currentRole } from "@/lib/roles";
import { selectDeadlines } from "@/lib/journey/deadlines";
import { readPlanState } from "@/lib/access";

export const dynamic = "force-dynamic";

// S2.1 Today: thin loader that passes derived dashboard data to TodayView.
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
  const [journeyState, deadlines, lastWeek, access, sparkFree, targets, ack, planState, unopened] = await Promise.all([
    journeyStateFor(user.id, talk),
    sb.from("applications").select("id, status, event_name_manual, events:tracked_catalogue_events(name, application_deadline, deadline_time, deadline_timezone, deadline_timezone_status, last_verified_at, city)")
      .eq("talk_id", talk.id).in("status", ["planned", "researching", "drafting", "ready"]).not("events.application_deadline", "is", null),
    sb.from("week_commitments").select("completed, target, paused").eq("user_id", user.id).eq("week_start", mondayIso(new Date(Date.now() - 7 * 86400000))).maybeSingle(),
    sb.rpc("has_member_access", { p_user: user.id }),
    sb.rpc("is_spark_free", { p_user: user.id }),
    sb.from("target_list").select("event_id", { count: "exact", head: true }).eq("talk_id", talk.id),
    safeSelect<{ expectation_acknowledged_at: string | null }>(sb.from("profiles").select("expectation_acknowledged_at").eq("user_id", user.id).maybeSingle()),
    readPlanState(sb, user.id).catch(() => null),
    // P2-M6: reviews that came back and have not been read. A database without opened_at yet (migration 0038 not applied)
    // answers with an error, which safeSelect turns into null: no card, nothing else affected.
    safeSelect<{ id: string }[]>(sb.from("reviews").select("id, returned_at, opened_at").eq("user_id", user.id).eq("status", "returned").is("opened_at", null).order("returned_at", { ascending: false })),
  ]);
  const { input, hadError: journeyError } = journeyState;
  const deadlinesError = !!deadlines.error || !!sparkFree.error;
  const hideDeadlines = !!access.error || access.data !== true;
  const suppressDeadlines = !!sparkFree.error || sparkFree.data !== false;
  // P1-L2: without full access the database sends no deadline dates, so the list is always empty. Say that, and for a
  // paused plan say it returns on resume. (A read that failed shows nothing extra; deadlinesError covers the other.)
  const deadlinesLocked: "plans" | "paused" | undefined = deadlinesError ? undefined : planState?.paused ? "paused" : (!access.error && access.data !== true) || sparkFree.data === true ? "plans" : undefined;
  const dismissals = await safeSelect<{ milestone_key: string }[]>(sb.from("celebration_dismissals").select("milestone_key").eq("talk_id", talk.id));
  const celebrations = computeActiveCelebrations({ ideaLocked: input.ideaLocked, applicationsCount: input.applications.filter((a) => !!a.appliedAt).length, scriptLocked: input.scriptLocked, talkPublished: input.published, dismissedKeys: (dismissals ?? []).map((d) => d.milestone_key) });
  // The switch on and the facts readable: the workspace's own action (the one the rail and the bar use). Otherwise today's.
  const workspace = await workspaceForPage(user.id, talk, !access.error && access.data === true);
  const action = workspace ? notNowFor(workspace.action, workspace.view) : nextBestAction(input);
  const stages = computeJourney(input);
  const missedLastWeek = !lastWeek.error && !!lastWeek.data && !lastWeek.data.paused && lastWeek.data.completed < lastWeek.data.target;
  const inWrite = ["write", "rehearse", "perform", "amplify"].includes(input.stage) || input.path !== "apply";
  // A member who arrived with the talk already published has no brief, script or beats here; an all-empty checklist would read as work still owed.
  const showReadiness = inWrite && !(input.path === "published" && input.briefChars === 0 && !input.scriptLocked && input.beatsTotal === 0);
  // Dates before today (UTC) are not upcoming; unsent applications past their deadline are counted apart (A1-M9).
  const picked = selectDeadlines(suppressDeadlines || deadlines.error ? [] : (deadlines.data ?? []) as any[], new Date().toISOString().slice(0, 10));
  const upcoming: DeadlineRow[] = picked.upcoming
    .map((a) => ({
      id: a.id,
      name: a.events?.name ?? a.event_name_manual,
      deadline: a.events.application_deadline,
      deadlineTime: a.events.deadline_time ?? null,
      timezone: a.events.deadline_timezone ?? null,
      timezoneStatus: a.events.deadline_timezone_status ?? "unknown",
      // No recorded verification date stays unknown. It is never filled in with the time of this page load.
      verifiedAt: a.events.last_verified_at ?? null,
    }));
  return (
    <>
      <TourTrigger onboardingComplete={Boolean(ack?.expectation_acknowledged_at)} />
      <TodayView
        talkId={talk.id}
        action={action}
        stages={stages}
        celebrations={celebrations}
        week={{ completed: input.weekCompleted, target: input.weekTarget, paused: input.weekPaused, message: weekMessage(input, missedLastWeek) }}
        deadlines={upcoming}
        overdueCount={hideDeadlines ? 0 : picked.overdueCount}
        deadlinesHidden={hideDeadlines}
        deadlinesError={deadlinesError}
        deadlinesLocked={deadlinesLocked}
        reviewsReady={unopened && unopened.length > 0 ? { count: unopened.length, firstId: unopened[0].id } : null}
        loadError={journeyError || !!lastWeek.error || !!access.error || !!targets.error}
        savedTargetsCount={targets.count ?? 0}
        savedTargetsError={!!targets.error}
        trackedEvents={input.trackedEvents}
        pipeline={pipelineGroups(input.applications)}
        applicationsCount={input.applications.length}
        readiness={showReadiness ? readinessItems(input) : null}
        workspace={workspace?.view ?? null}
      />
    </>
  );
}
