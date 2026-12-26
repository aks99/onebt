import { ErrorNote } from "@/components/ui/ErrorNote";
import { redirect } from "next/navigation";
import { currentUser, supabaseServer } from "@/lib/supabase/server";
import { currentTalk } from "@/lib/talks";
import { ArticlePitches } from "@/components/amplify/ArticlePitches";
import { requireFlag } from "@/lib/feature-flags";

export const dynamic = "force-dynamic";

export default async function PitchesPage() {
  await requireFlag(["article_pitches"]);
  const user = await currentUser();
  if (!user) redirect("/login?next=/amplify/pitches");
  const talk = await currentTalk(user.id);
  if (!talk) redirect("/onboarding");
  const sb = await supabaseServer();
  const { data: row, error } = await sb.from("pitch_articles").select("*").eq("talk_id", talk.id).eq("user_id", user.id).limit(1).maybeSingle();
  if (error) return <ErrorNote>Could not load your article and pitches. Reload the page and try again.</ErrorNote>;
  return <ArticlePitches talkId={talk.id} initialTitle={row?.article_title ?? ""} initialBody={row?.article_body ?? ""} initialPitches={row?.podcast_pitches ?? []} updatedAt={row ? (row.updated_at ?? undefined) : null} />;
}
