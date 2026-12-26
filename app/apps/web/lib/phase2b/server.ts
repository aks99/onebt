export async function loadUiMode(sb:any,userId:string){const {data}=await sb.from('profiles').select('ui_mode').eq('user_id',userId).maybeSingle();return data?.ui_mode==='expert'?'expert':'guided';}

// The one-sheet as it is exported: the saved copy, with the same prefill the builder shows for a part that has none.
// Null when any read failed, so an export never passes off a missing answer as an empty sheet.
export async function loadOneSheetData(sb: any, userId: string, talkId: string): Promise<Record<string, unknown> | null> {
  const [sheet, talk, stages] = await Promise.all([
    sb.from("speaker_one_sheets").select("content").eq("user_id", userId).eq("talk_id", talkId).maybeSingle(),
    sb.from("talks").select("title,idea_id").eq("user_id", userId).eq("id", talkId).maybeSingle(),
    sb.from("prior_stages").select("organization, topic, year, city").eq("user_id", userId).order("year", { ascending: false, nullsFirst: false }).limit(8),
  ]);
  if (sheet.error || talk.error || stages.error) return null;
  let idea: { title_working?: string | null; throughline?: string | null } | null = null;
  if (talk.data?.idea_id) {
    const r = await sb.from("ideas").select("title_working,throughline").eq("user_id", userId).eq("id", talk.data.idea_id).maybeSingle();
    if (r.error) return null;
    idea = r.data;
  }
  const saved = sheet.data?.content ?? {};
  return {
    ...saved,
    headline: saved.headline ?? talk.data?.title ?? "",
    locked_idea: saved.locked_idea ?? idea?.throughline ?? idea?.title_working ?? "",
    prior_stages: saved.prior_stages ?? (stages.data ?? []).map((x: any) => [x.organization, x.topic, x.year, x.city].filter(Boolean).join(", ")),
  };
}
