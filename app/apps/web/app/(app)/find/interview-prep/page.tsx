import { redirect } from "next/navigation";
import { currentUser, supabaseServer } from "@/lib/supabase/server";
import { currentTalk } from "@/lib/talks";
import { safeSelect } from "@/lib/phase2-server";
import { lockedIdeaText } from "@/lib/phase2b-server";
import { requireFlag } from "@/lib/feature-flags";

export const dynamic = "force-dynamic";
import { InterviewPrep } from "@/components/find/InterviewPrep";
import type { InterviewPrepRow } from "@/lib/phase2b-client";

export default async function InterviewPrepPage() {
  await requireFlag(["interview_prep"]);
  const user = await currentUser();
  if (!user) redirect("/login?next=/find/interview-prep");
  const talk = await currentTalk(user.id);
  if (!talk) redirect("/onboarding");
  const sb = await supabaseServer();
  const [rows, idea] = await Promise.all([
    safeSelect<any[]>(sb.from("interview_preps").select("*").eq("talk_id", talk.id).order("created_at", { ascending: false })),
    lockedIdeaText(sb, talk.id),
  ]);
  return <InterviewPrep key={talk.id + ":" + idea} talkId={talk.id} lockedIdea={idea} initial={(rows ?? []) as InterviewPrepRow[]} />;
}
