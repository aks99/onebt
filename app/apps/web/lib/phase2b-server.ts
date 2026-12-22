import { safeSelect } from "@/lib/phase2-server";
import { supabaseServer } from "@/lib/supabase/server";

type Sb = Awaited<ReturnType<typeof supabaseServer>>;
// The talk's locked idea as one line of text ("" if none yet).
export async function lockedIdeaText(sb: Sb, talkId: string): Promise<string> {
  const idea = await safeSelect<any>(sb.from("ideas").select("title_working, throughline, belief_challenged").eq("talk_id", talkId).eq("status", "locked").limit(1).maybeSingle());
  return idea ? [idea.title_working, idea.throughline, idea.belief_challenged].filter(Boolean).join(". ") : "";
}
export async function cohortRows(sb: Sb) {
  return (await safeSelect<any[]>(sb.rpc("cohort_stats_summary"))) ?? [];
}
