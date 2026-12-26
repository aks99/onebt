import type { SupabaseClient } from "@supabase/supabase-js";
import { reportError } from "@/lib/errors/report";
import { ideaIdOf } from "./fieldKeys";
import { SENTENCE_KEYS, TEMPLATES } from "./sentences";
import type { FieldSource, FieldVersion } from "./types";

// The text boxes that have a polish button and a list of previous versions (plan 4.4). Server side, but not an action:
// the pitch and idea actions import this file to record a version after a save, so it must not import app/ actions.

export interface FieldDef { key: string; label: string; maxWords?: number; maxChars: number }

const PITCH: [string, string, number | undefined][] = [
  ["one_sentence", "Your idea in one sentence", 15], ["idea_statement", "Idea statement", undefined], ["why_now", "Why now", undefined],
  ["why_you", "Why you", undefined], ["accomplishment", "Accomplishment", undefined], ["bio_150", "Bio (150 words)", 150],
  ["bio_250", "Bio (250 words)", 250], ["youtube_bio", "Video channel bio", undefined],
];
const entries: FieldDef[] = [
  ...SENTENCE_KEYS.map((k) => ({ key: `sentence.${k}`, label: TEMPLATES[k].label, maxWords: TEMPLATES[k].maxWords, maxChars: 1200 })),
  ...PITCH.map(([f, label, maxWords]) => ({ key: `pitch.${f}`, label, maxWords, maxChars: 20000 })),
  { key: "avatar.notes", label: "Your notes on the organizer and audience", maxChars: 4000 },
  { key: "plan.where_start", label: "Where you start", maxChars: 2000 },
];
export const FIELD_REGISTRY: Readonly<Record<string, FieldDef>> = Object.freeze(Object.fromEntries(entries.map((f) => [f.key, f])));

/** The field for a key, or null for anything else. The idea sentence has a box per idea (fieldKeys.ts). Safe against "__proto__", "constructor" and friends. */
export function fieldFor(key: unknown): FieldDef | null {
  if (ideaIdOf(key)) return { key: key as string, label: "Your idea in one sentence", maxWords: 15, maxChars: 2000 };
  return typeof key === "string" && Object.hasOwn(FIELD_REGISTRY, key) ? FIELD_REGISTRY[key] : null;
}

const SOURCES: readonly string[] = ["system", "member", "polish"];

/** Saves the new value as the newest version of a box. Skips empty text, an unknown box and a value equal to the
 * newest version. Never throws and never reports failure: a version that could not be recorded must not fail the save. */
export async function recordFieldVersion(sb: SupabaseClient, v: { userId: string; talkId: string; fieldKey: string; value: string; source: FieldSource; llmCallId?: string }): Promise<void> {
  try {
    const field = fieldFor(v?.fieldKey);
    if (!field || typeof v.value !== "string" || !v.value.trim() || v.value.length > 20000 || !SOURCES.includes(v.source)) return;
    const { data: newest, error } = await sb.from("field_versions").select("value").eq("talk_id", v.talkId).eq("field_key", v.fieldKey)
      .order("created_at", { ascending: false }).order("id", { ascending: false }).limit(1).maybeSingle();
    if (error) return;
    if (newest && (newest as { value: string }).value === v.value) return;
    const row: Record<string, unknown> = { talk_id: v.talkId, user_id: v.userId, field_key: v.fieldKey, value: v.value, source: v.source };
    if (v.llmCallId) row.llm_call_id = v.llmCallId;
    await sb.from("field_versions").insert(row);
  } catch (e) { reportError(e, "record_field_version", { field: String(v?.fieldKey ?? "").slice(0, 40) }); }
}

/** The newest 20 versions of one box, newest first. Null when they could not be read (that is not "no versions"). */
export async function listFieldVersions(sb: SupabaseClient, talkId: string, fieldKey: string): Promise<FieldVersion[] | null> {
  if (!fieldFor(fieldKey)) return [];
  try {
    const { data, error } = await sb.from("field_versions").select("id, field_key, value, source, created_at").eq("talk_id", talkId).eq("field_key", fieldKey)
      .order("created_at", { ascending: false }).order("id", { ascending: false }).limit(20);
    if (error || !Array.isArray(data)) return null;
    return (data as FieldVersion[]).slice(0, 20);
  } catch { return null; }
}
