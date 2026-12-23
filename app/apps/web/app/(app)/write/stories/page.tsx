import { redirect } from "next/navigation";
import { currentUser, supabaseServer } from "@/lib/supabase/server";
import { currentTalk } from "@/lib/talks";
import { safeSelect } from "@/lib/phase2-server";
import { lockedIdeaText } from "@/lib/phase2b-server";
import { requireFlag } from "@/lib/feature-flags";

export const dynamic = "force-dynamic";
import { StoryBank } from "@/components/write/StoryBank";
import type { StoryCard } from "@/lib/phase2b-client";

export default async function StoriesPage() {
  await requireFlag(["story_extract"]);
  const user = await currentUser();
  if (!user) redirect("/login?next=/write/stories");
  const talk = await currentTalk(user.id);
  if (!talk) redirect("/onboarding");
  const sb = await supabaseServer();
  const [rows, idea] = await Promise.all([
    safeSelect<any[]>(sb.from("story_bank").select("*").eq("talk_id", talk.id).order("created_at", { ascending: false })),
    lockedIdeaText(sb, talk.id),
  ]);
  return <StoryBank talkId={talk.id} initial={(rows ?? []) as StoryCard[]} lockedIdea={idea} />;
}
