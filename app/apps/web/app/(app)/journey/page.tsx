import { redirect } from "next/navigation";
import { currentUser, supabaseServer } from "@/lib/supabase/server";
import { currentTalk, loadJourneyInput } from "@/lib/talks";
import { JourneyView } from "@/components/dashboard/JourneyView";
import { safeSelect } from "@/lib/phase2-server";
import { computeActiveCelebrations } from "@/lib/phase2b-client";
import { computeJourney, nextBestAction } from "@/lib/journey/recommender";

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
  const [input, milestones] = await Promise.all([
    loadJourneyInput(user.id, talk),
    sb.from("milestones").select("key, earned_at").eq("talk_id", talk.id).order("earned_at"),
  ]);
  const dismissals = await safeSelect<{ milestone_key: string }[]>(sb.from("celebration_dismissals").select("milestone_key").eq("talk_id", talk.id));
  const celebrations = computeActiveCelebrations({ ideaLocked: input.ideaLocked, applicationsCount: input.applications.filter((a) => !!a.appliedAt).length, scriptLocked: input.scriptLocked, talkPublished: input.published, dismissedKeys: (dismissals ?? []).map((d) => d.milestone_key) });
  const action = nextBestAction(input);
  const stages = computeJourney(input);
  // Date-only values (applied, follow-up) are calendar days: format them in UTC so the day never slips.
  const fmt = (d: string) => /^\d{4}-\d{2}-\d{2}$/.test(d) ? new Date(d + "T00:00:00Z").toLocaleDateString("en-GB", { day: "numeric", month: "short", timeZone: "UTC" }) : new Date(d).toLocaleDateString("en-GB", { day: "numeric", month: "short" });
  const milestoneEmpty = input.path === "published"
    ? { text: "Your talk is already out. Milestones you earn from here on are listed here.", href: "/amplify/launch", action: "Open the launch plan" }
    : { text: "Your first milestone is a locked idea. It is earned, not ticked.", href: "/find/idea-lab", action: "Open the Idea Lab" };

  return (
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
  );
}
