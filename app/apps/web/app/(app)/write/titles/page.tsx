import { ErrorNote } from "@/components/ui/ErrorNote";
import { redirect } from "next/navigation";
import { currentUser, supabaseServer } from "@/lib/supabase/server";
import { currentTalk } from "@/lib/talks";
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
  const [{ data: row, error }, idea] = await Promise.all([
    sb.from("title_workshops").select("candidates, winner_title, winner_catchphrase, updated_at").eq("talk_id", talk.id).eq("user_id", user.id).maybeSingle(),
    lockedIdeaText(sb, talk.id),
  ]);
  if (error) return <ErrorNote>Could not load your title workshop. Reload the page and try again.</ErrorNote>;
  const winner = row?.winner_title ? { title: String(row.winner_title), catchphrase: String(row.winner_catchphrase ?? "") } : null;
  return <TitleWorkshop key={talk.id} talkId={talk.id} updatedAt={row?.updated_at ?? null} lockedIdea={idea} initialCandidates={(row?.candidates as TitleCandidate[] | undefined) ?? []} initialWinner={winner} />;
}
