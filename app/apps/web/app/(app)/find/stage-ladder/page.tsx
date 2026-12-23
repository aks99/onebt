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
  const [row, idea, stages] = await Promise.all([
    safeSelect<any>(sb.from("stage_ladder_plans").select("steps").eq("talk_id", talk.id).limit(1).maybeSingle()),
    lockedIdeaText(sb, talk.id),
    safeSelect<any[]>(sb.from("prior_stages").select("organization, topic, year").eq("user_id", user.id)),
  ]);
  const prior = (stages ?? []).map((s) => [s.organization, s.topic, s.year].filter(Boolean).join(", "));
  return <StageLadder talkId={talk.id} lockedIdea={idea} priorStages={prior} initial={(row?.steps as StageLadderStep[] | undefined) ?? []} />;
}
