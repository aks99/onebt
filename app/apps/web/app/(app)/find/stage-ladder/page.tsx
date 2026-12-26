import { ErrorNote } from "@/components/ui/ErrorNote";
import { redirect } from "next/navigation";
import { currentUser, supabaseServer } from "@/lib/supabase/server";
import { currentTalk } from "@/lib/talks";
import { safeSelect } from "@/lib/phase2-server";
import { lockedIdeaText } from "@/lib/phase2b-server";
import { requireFlag } from "@/lib/feature-flags";

export const dynamic = "force-dynamic";
import { StageLadder } from "@/components/find/StageLadder";
import type { StageLadderStep } from "@/lib/phase2b-client";

export default async function StageLadderPage() {
  await requireFlag(["stage_ladder"]);
  const user = await currentUser();
  if (!user) redirect("/login?next=/find/stage-ladder");
  const talk = await currentTalk(user.id);
  if (!talk) redirect("/onboarding");
  const sb = await supabaseServer();
  const [{ data: row, error }, idea, stages] = await Promise.all([
    sb.from("stage_ladder_plans").select("steps, updated_at").eq("talk_id", talk.id).eq("user_id", user.id).maybeSingle(),
    lockedIdeaText(sb, talk.id),
    safeSelect<any[]>(sb.from("prior_stages").select("organization, topic, year").eq("user_id", user.id)),
  ]);
  if (error) return <ErrorNote>Could not load your stage ladder. Reload the page and try again.</ErrorNote>;
  const prior = (stages ?? []).map((s) => [s.organization, s.topic, s.year].filter(Boolean).join(", "));
  return <StageLadder key={talk.id} talkId={talk.id} updatedAt={row?.updated_at ?? null} lockedIdea={idea} priorStages={prior} initial={(row?.steps as StageLadderStep[] | undefined) ?? []} />;
}
