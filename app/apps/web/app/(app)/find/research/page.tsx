import { ErrorNote } from "@/components/ui/ErrorNote";
import { redirect } from "next/navigation";
import { currentUser, supabaseServer } from "@/lib/supabase/server";
import { currentTalk } from "@/lib/talks";
import { safeSelect } from "@/lib/phase2-server";
import { lockedIdeaText } from "@/lib/phase2b-server";
import { requireFlag } from "@/lib/feature-flags";

export const dynamic = "force-dynamic";
import { OrganizerResearch } from "@/components/find/OrganizerResearch";
import type { OrganizerResearchRow } from "@/lib/phase2b-client";

export default async function ResearchPage() {
  await requireFlag(["event_intel"]);
  const user = await currentUser();
  if (!user) redirect("/login?next=/find/research");
  const talk = await currentTalk(user.id);
  if (!talk) redirect("/onboarding");
  const sb = await supabaseServer();
  const [{ data: rows, error }, apps] = await Promise.all([
    sb.from("organizer_research").select("*").eq("talk_id", talk.id).eq("user_id", user.id).order("created_at", { ascending: false }),
    safeSelect<any[]>(sb.from("applications").select("id, event_name_manual, events:tracked_catalogue_events(name)").eq("talk_id", talk.id)),
  ]);
  if (error) return <ErrorNote>Could not load your research cards. Reload the page and try again.</ErrorNote>;
  const options = (apps ?? []).map((a) => ({ id: a.id as string, name: (a.events?.name ?? a.event_name_manual ?? "Event") as string }));
  return <OrganizerResearch talkId={talk.id} initial={(rows ?? []) as OrganizerResearchRow[]} applications={options} />;
}
