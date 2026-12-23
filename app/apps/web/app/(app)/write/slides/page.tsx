import { redirect } from "next/navigation";
import { currentUser, supabaseServer } from "@/lib/supabase/server";
import { currentTalk } from "@/lib/talks";
import { latestScriptText, safeSelect } from "@/lib/phase2-server";
import { SlidesRedact } from "@/components/write/SlidesRedact";
import type { ChecklistItem } from "@/lib/phase2-client";

export const dynamic = "force-dynamic";

export default async function SlidesPage() {
  const user = await currentUser();
  if (!user) redirect("/login?next=/write/slides");
  const talk = await currentTalk(user.id);
  if (!talk) redirect("/onboarding");
  const sb = await supabaseServer();
  const [row, text] = await Promise.all([
    safeSelect<any>(sb.from("slides_checklists").select("*").eq("talk_id", talk.id).limit(1).maybeSingle()),
    latestScriptText(sb, talk.id),
  ]);
  return <SlidesRedact talkId={talk.id} initialItems={(row?.items as ChecklistItem[] | undefined) ?? null} initialNotes={row?.notes ?? ""} scriptText={text} />;
}
