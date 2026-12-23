import { redirect } from "next/navigation";
import { currentUser, supabaseServer } from "@/lib/supabase/server";
import { currentTalk } from "@/lib/talks";
import { safeSelect } from "@/lib/phase2-server";
import { lockedIdeaText } from "@/lib/phase2b-server";
import { requireFlag } from "@/lib/feature-flags";

export const dynamic = "force-dynamic";
import { TitleWorkshop } from "@/components/write/TitleWorkshop";
import type { TitleCandidate } from "@/lib/phase2b-client";

export default async function TitlesPage() {
  await requireFlag(["title_workshop"]);
  const user = await currentUser();
  if (!user) redirect("/login?next=/write/titles");
  const talk = await currentTalk(user.id);
  if (!talk) redirect("/onboarding");
  const sb = await supabaseServer();
  const [row, idea] = await Promise.all([
    safeSelect<any>(sb.from("title_workshops").select("*").eq("talk_id", talk.id).limit(1).maybeSingle()),
    lockedIdeaText(sb, talk.id),
  ]);
  const winner = row?.winner_title ? { title: String(row.winner_title), catchphrase: String(row.winner_catchphrase ?? "") } : null;
  return <TitleWorkshop talkId={talk.id} lockedIdea={idea} initialCandidates={(row?.candidates as TitleCandidate[] | undefined) ?? []} initialWinner={winner} />;
}
