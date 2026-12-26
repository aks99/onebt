import { ErrorNote } from "@/components/ui/ErrorNote";
import { redirect } from "next/navigation";
import { currentUser, supabaseServer } from "@/lib/supabase/server";
import { currentTalk } from "@/lib/talks";
import { lockedIdeaText } from "@/lib/phase2b-server";
import { requireFlag } from "@/lib/feature-flags";
import { readPlanState } from "@/lib/access";
import { loadThemeOptions } from "@/lib/workspace/stories";

export const dynamic = "force-dynamic";
// The page hosts a server action that drafts a story card.
export const maxDuration = 60;
import { StoryBank } from "@/components/write/StoryBank";
import type { StoryCard } from "@/lib/phase2b-client";

export default async function StoriesPage() {
  await requireFlag(["story_extract"]);
  const user = await currentUser();
  if (!user) redirect("/login?next=/write/stories");
  const talk = await currentTalk(user.id);
  if (!talk) redirect("/onboarding");
  const sb = await supabaseServer();
  const [{ data: rows, error: rowsError }, idea, flag] = await Promise.all([
    sb.from("story_bank").select("*").eq("talk_id", talk.id).eq("user_id", user.id).order("created_at", { ascending: false }),
    lockedIdeaText(sb, talk.id),
    sb.from("feature_flags").select("enabled").eq("key", "workspace_v2").maybeSingle(),
  ]);
  // An empty bank ("0 of 7") would be untrue after a failed read, and would invite a second copy of each story.
  if (rowsError) return <ErrorNote>Could not load your stories. Reload the page and try again.</ErrorNote>;
  // The core section belongs to the new workspace. A failed membership read leaves it out rather than showing a paying member the plans.
  let core: { access: boolean; plan: Awaited<ReturnType<typeof readPlanState>> | null; themes: string[] } | null = null;
  if (flag.data?.enabled) {
    const { data: access, error } = await sb.rpc("has_paid_member_access", { p_user: user.id });
    if (!error) {
      core = access
        ? { access: true, plan: null, themes: await loadThemeOptions(sb, talk.id) }
        : { access: false, plan: await readPlanState(sb, user.id).catch(() => null), themes: [] };
    }
  }
  return <StoryBank talkId={talk.id} initial={(rows ?? []) as StoryCard[]} lockedIdea={idea} core={core} />;
}
