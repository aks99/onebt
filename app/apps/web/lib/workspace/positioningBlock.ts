import type { SupabaseClient } from "@supabase/supabase-js";
import { DEFAULT_MAX_INPUT_CHARS, inputChars } from "@/lib/ai/runAiAction";
import { actionSpec } from "@onebigtalk/prompts";
import { positioningText } from "./positioning";
import type { SentenceRow } from "./types";

// The saved sentences and core stories as context for the Pitch Pack and the bio rewrite (plan 5.1). Both are actions
// free members use too, so this may only ever add: never a failure, and never a request that is suddenly too large.

/** Empty with the workspace switch off, with nothing saved and when a read fails (the new tables may not be there yet). */
export async function positioningBlock(sb: SupabaseClient, talkId: string): Promise<string> {
  try {
    const flag = await sb.from("feature_flags").select("enabled").eq("key", "workspace_v2").maybeSingle();
    if (flag.error || !flag.data?.enabled) return "";
    const [sentences, stories] = await Promise.all([
      sb.from("talk_sentences").select("key, sentence, complete").eq("talk_id", talkId).limit(6),
      sb.from("story_bank").select("title, takeaway").eq("talk_id", talkId).not("story_type", "is", null).order("created_at", { ascending: true }).limit(3),
    ]);
    return positioningText(sentences.error ? [] : ((sentences.data ?? []) as SentenceRow[]), stories.error ? [] : ((stories.data ?? []) as { title?: string; takeaway?: string }[]));
  } catch { return ""; }
}

/** The variables with the block added to `profile`: whole lines from the top, as many as the action's size limit allows. */
export function withPositioning<T extends { profile: string }>(action: string, vars: T, block: string): T {
  if (!block) return vars;
  let room = (actionSpec(action).maxInputChars ?? DEFAULT_MAX_INPUT_CHARS) - inputChars(vars);
  const kept: string[] = [];
  for (const line of block.split("\n")) { room -= line.length + 1; if (room < 0) break; kept.push(line); }
  // A heading with nothing under it (the block's own, or the one above the stories) says nothing.
  while (kept.length && kept[kept.length - 1].endsWith(":")) kept.pop();
  return kept.length > 1 ? { ...vars, profile: `${vars.profile}\n${kept.join("\n")}` } : vars;
}
