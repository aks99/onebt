import { redirect } from "next/navigation";
import { currentUser, supabaseServer } from "@/lib/supabase/server";
import { currentTalk } from "@/lib/talks";
import { safeSelect } from "@/lib/phase2-server";
import { lockedIdeaText } from "@/lib/phase2b-server";

export const dynamic = "force-dynamic";
import { OneSheetBuilder } from "@/components/find/OneSheetBuilder";
import type { OneSheetContent } from "@/lib/phase2b-client";

export default async function OneSheetPage() {
  const user = await currentUser();
  if (!user) redirect("/login?next=/find/one-sheet");
  const talk = await currentTalk(user.id);
  if (!talk) redirect("/onboarding");
  const sb = await supabaseServer();
  const [row, idea, stages, prof] = await Promise.all([
    safeSelect<any>(sb.from("speaker_one_sheets").select("content").eq("talk_id", talk.id).limit(1).maybeSingle()),
    lockedIdeaText(sb, talk.id),
    safeSelect<any[]>(sb.from("prior_stages").select("organization, topic, year, city").eq("user_id", user.id).order("year", { ascending: false, nullsFirst: false }).limit(8)),
    safeSelect<any>(sb.from("profiles").select("display_name").eq("user_id", user.id).maybeSingle()),
  ]);
  const saved = (row?.content ?? {}) as Partial<OneSheetContent>;
  const content: OneSheetContent = {
    speaker_name: saved.speaker_name ?? prof?.display_name ?? "", headline: saved.headline ?? talk.title ?? "", locked_idea: saved.locked_idea ?? idea,
    bio: saved.bio ?? "", talk_takeaways: saved.talk_takeaways ?? [],
    prior_stages: saved.prior_stages ?? (stages ?? []).map((s) => [s.organization, s.topic, s.year, s.city].filter(Boolean).join(", ")),
    contact_email: saved.contact_email ?? user.email ?? "", contact_website: saved.contact_website ?? "", location: saved.location ?? "",
  };
  return <OneSheetBuilder talkId={talk.id} initial={content} neverSaved={!row} />;
}
