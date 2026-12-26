import { ErrorNote } from "@/components/ui/ErrorNote";
import { redirect } from "next/navigation";
import { currentUser, supabaseServer } from "@/lib/supabase/server";
import { currentTalk } from "@/lib/talks";
import { latestScriptText } from "@/lib/phase2-server";
import { GuidedHint } from "@/components/ui/GuidedHint";
import { requireFlag } from "@/lib/feature-flags";
import { SlidesRedact } from "@/components/write/SlidesRedact";
import type { ChecklistItem } from "@/lib/phase2-client";

export const dynamic = "force-dynamic";

export default async function SlidesPage() {
  await requireFlag(["slides_checklist"]);
  const user = await currentUser();
  if (!user) redirect("/login?next=/write/slides");
  const talk = await currentTalk(user.id);
  if (!talk) redirect("/onboarding");
  const sb = await supabaseServer();
  const [{ data: row, error }, text] = await Promise.all([
    sb.from("slides_checklists").select("*").eq("talk_id", talk.id).eq("user_id", user.id).limit(1).maybeSingle(),
    latestScriptText(sb, talk.id),
  ]);
  if (error) return <ErrorNote>Could not load your slides checklist. Reload the page and try again.</ErrorNote>;
  return (
    <div className="flex flex-col gap-4">
      <GuidedHint title="Slides and redaction" compliance>Slides are optional and text-only here. Remove names, emails and amounts before sharing, and keep TED and TEDx logos off every slide.</GuidedHint>
      <SlidesRedact talkId={talk.id} initialItems={(row?.items as ChecklistItem[] | undefined) ?? null} initialNotes={row?.notes ?? ""} scriptText={text} updatedAt={row ? (row.updated_at ?? undefined) : null} />
    </div>
  );
}
