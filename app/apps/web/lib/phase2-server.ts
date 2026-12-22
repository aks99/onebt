import { supabaseServer } from "@/lib/supabase/server";
import { scriptText, type ScriptDoc } from "@/lib/write/rules";

// Server-only loaders for the Phase 2A pages. Tables added by the Phase 2A migration may not exist yet,
// so every read here degrades to a null/empty value instead of throwing.
type Sb = Awaited<ReturnType<typeof supabaseServer>>;

export async function safeSelect<T = any>(q: PromiseLike<{ data: any; error: any }>): Promise<T | null> {
  try { const { data, error } = await q; return error ? null : (data as T) ?? null; } catch { return null; }
}

// Locked script text, else the latest version, else "".
export async function latestScriptText(sb: Sb, talkId: string): Promise<string> {
  const script = await safeSelect<any>(sb.from("scripts").select("id, locked_version_id").eq("talk_id", talkId).limit(1).maybeSingle());
  if (!script) return "";
  const vs = await safeSelect<any[]>(sb.from("script_versions").select("id, version, doc").eq("script_id", script.id).order("version", { ascending: false }));
  const v = (vs ?? []).find((x) => x.id === script.locked_version_id) ?? (vs ?? [])[0];
  try { return v?.doc ? scriptText(v.doc as ScriptDoc) : ""; } catch { return ""; }
}
export async function lockedScript(sb: Sb, talkId: string): Promise<{ text: string; locked: boolean }> {
  const script = await safeSelect<any>(sb.from("scripts").select("id, locked_version_id").eq("talk_id", talkId).limit(1).maybeSingle());
  const text = await latestScriptText(sb, talkId);
  return { text, locked: !!script?.locked_version_id };
}
