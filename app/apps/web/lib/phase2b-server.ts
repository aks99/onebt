import { safeSelect } from "@/lib/phase2-server";
import { supabaseServer } from "@/lib/supabase/server";

type Sb = Awaited<ReturnType<typeof supabaseServer>>;
// The talk's locked idea as one line of text ("" if none yet).
export async function lockedIdeaText(sb: Sb, talkId: string): Promise<string> {
  const idea = await safeSelect<any>(sb.from("ideas").select("title_working, throughline, belief_challenged").eq("talk_id", talkId).eq("status", "locked").limit(1).maybeSingle());
  return idea ? [idea.title_working, idea.throughline, idea.belief_challenged].filter(Boolean).join(". ") : "";
}
// For member pages: a failed read simply hides the panel there.
export async function cohortRows(sb: Sb) {
  return (await safeSelect<any[]>(sb.rpc("cohort_stats_summary"))) ?? [];
}
// For the admin report, which shows an empty list as "no cohort has reached the reporting threshold": a failed read
// must not look like that, so the failure is returned and the page says the numbers could not be loaded
// (Codex audit, finding 52).
export async function cohortRowsOrError(sb: Sb): Promise<{ rows: any[]; failed: boolean; error: unknown }> {
  try {
    const { data, error } = await sb.rpc("cohort_stats_summary");
    if (error) return { rows: [], failed: true, error };
    return { rows: Array.isArray(data) ? data : [], failed: false, error: null };
  } catch (error) { return { rows: [], failed: true, error }; }
}
