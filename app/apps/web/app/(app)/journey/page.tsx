import { redirect } from "next/navigation";
import { currentUser, supabaseServer } from "@/lib/supabase/server";
import { currentTalk } from "@/lib/talks";
import { journeyStateFor, notNowFor, workspaceForPage } from "@/lib/workspace/load";
import { JourneyView } from "@/components/dashboard/JourneyView";
import { safeSelect } from "@/lib/phase2-server";
import { computeActiveCelebrations } from "@/lib/phase2b-client";
import { usDateShort } from "@onebigtalk/ui";
import { computeJourney, nextBestAction } from "@/lib/journey/recommender";
import { TalkEventDate } from "@/components/journey/TalkEventDate";

export const dynamic = "force-dynamic";

const MILESTONE_LABEL: Record<string, string> = {
  idea_locked: "Idea locked", first_application_sent: "First application sent", acceptance_logged: "Acceptance logged",
  outline_finalized: "Outline finalized", script_locked: "Script locked", first_run_under_time: "First run under time", talk_published: "Talk published",
};

// S2.2 Journey: thin loader passing derived dashboard data to JourneyView.
export default async function JourneyPage() {
  const user = await currentUser();
  if (!user) redirect("/login?next=/journey");
  const talk = await currentTalk(user.id);
  if (!talk) redirect("/onboarding");
  const sb = await supabaseServer();
  const [{ input }, milestones] = await Promise.all([
    journeyStateFor(user.id, talk),
    sb.from("milestones").select("key, earned_at").eq("talk_id", talk.id).order("earned_at"),
  ]);
  const dismissals = await safeSelect<{ milestone_key: string }[]>(sb.from("celebration_dismissals").select("milestone_key").eq("talk_id", talk.id));
  const celebrations = computeActiveCelebrations({ ideaLocked: input.ideaLocked, applicationsCount: input.applications.filter((a) => !!a.appliedAt).length, scriptLocked: input.scriptLocked, talkPublished: input.published, dismissedKeys: (dismissals ?? []).map((d) => d.milestone_key) });
  // Same rule as Today: the workspace's action when it is on and readable, otherwise nextBestAction(input).
  const workspace = await workspaceForPage(user.id, talk);
  const action = workspace ? notNowFor(workspace.action, workspace.view) : nextBestAction(input);
  const stages = computeJourney(input);
  // usDateShort reads date-only values as calendar days in UTC, so the day never slips.
  const fmt = usDateShort;
  const milestoneEmpty = input.path === "published"
    ? { text: "Your talk is already out. Milestones you earn from here on are listed here.", href: "/amplify/launch", action: "Open the launch plan" }
    : { text: "Your first milestone is a locked idea. It is earned, not ticked.", href: "/find/idea-lab", action: "Open the Idea Lab" };

  // P2-M3: the date matters once the member is accepted (stage Write or later) or the talk already has an event.
  // The recommender reads the talk's date from step 5 on, and step 6 can only finish with one.
  const showDate = !!talk.event_id || !!talk.event_date || ["write", "rehearse", "perform", "amplify"].includes(talk.stage) || input.applications.some((a) => a.status === "accepted");
  return (
    <div className="flex flex-col gap-6">
    <JourneyView
      talkId={talk.id}
      action={action}
      stages={stages}
      celebrations={celebrations}
      milestoneEmpty={milestoneEmpty}
      milestones={(milestones.data ?? []).map((m) => ({ key: m.key, label: MILESTONE_LABEL[m.key] ?? m.key, date: fmt(m.earned_at) }))}
      applications={input.applications.map((a) => ({
        id: a.id,
        line: `${a.eventName}: ${a.status.replace(/_/g, " ")}${a.appliedAt ? `, applied ${fmt(a.appliedAt)}` : ""}${a.followUpAt && a.status === "applied" ? `, follow-up ${fmt(a.followUpAt)}` : ""}`,
      }))}
    />
    {showDate && <TalkEventDate talkId={talk.id} date={talk.event_date} />}
    </div>
  );
}
