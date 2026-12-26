"use server";
import { revalidatePath } from "next/cache";
import { currentUser, supabaseServer } from "@/lib/supabase/server";
import { currentTalk } from "@/lib/talks";
import { attemptToken, complianceNotice, runActionForUser, profileText } from "@/lib/ai/server";
import { SPARK_PACK_LIMIT_MESSAGE } from "@/lib/ai/runAiAction";
import type { ActionResult } from "@/app/(app)/find/idea-lab/actions";
import { normalizePackFields } from "@/lib/pipeline/formMapper";
import { LIMITS, LIMIT_LABELS, checkLength } from "@/lib/pipeline/limits";
import { PLAN_PAUSED, pausedSentence, readPlanState } from "@/lib/access";
import { TALK_TRY_AGAIN, isTalkLoadError } from "@/lib/pipeline/talkLoad";
import type { SupabaseClient } from "@supabase/supabase-js";
import { fieldFor, recordFieldVersion } from "@/lib/workspace/fields";
import { positioningBlock, withPositioning } from "@/lib/workspace/positioningBlock";
import type { FieldSource } from "@/lib/workspace/types";

// Pitch Studio actions (6.4, 13.5). The pack is generated only from the locked idea, its expansion, the
// profile, the Prior Stages log and a writing sample. Edits are the member's words; regenerating makes a
// new version; any field can go back to the AI text. The pitch video is filmed on the member's own device;
// the kit here is a script, a checklist and a typed self-review. Nothing is uploaded.

async function me() {
  const user = await currentUser();
  if (!user) throw new Error("NOT_AUTHENTICATED");
  return { user, sb: await supabaseServer() };
}

// Versions of the eight prose boxes (plan 4.4). A failed record never fails a save.
const proseKey = (key: string) => (fieldFor(`pitch.${key}`) ? `pitch.${key}` : null);
const versionSource = (s: unknown): FieldSource => (s === "llm" ? "system" : "member");
async function recordVersions(sb: SupabaseClient, userId: string, talkId: unknown, key: string, steps: { value: unknown; source: FieldSource }[]) {
  const fieldKey = proseKey(key);
  if (!fieldKey || typeof talkId !== "string") return;
  for (const st of steps) {
    if (typeof st.value !== "string" || !st.value.trim()) continue;
    try { await recordFieldVersion(sb, { userId, talkId, fieldKey, value: st.value, source: st.source }); } catch { /* a version that is not recorded must not fail the save */ }
  }
}

function bump() { revalidatePath("/find/pitch"); revalidatePath("/today"); }

export interface PackFields { titles?: string[]; one_sentence?: string; idea_statement?: string; why_now?: string; why_you?: string; accomplishment?: string; bio_150?: string; bio_250?: string; youtube_bio?: string; pitch_video_script_90s?: string; links?: string; experience_summary?: string; needs_source?: string[] }

// The attempt is the pack this one would replace (ASTRA-11): if the pack is generated but cannot be saved, a retry
// sees the same latest pack, gets the saved result back and is not charged again; once the new pack is saved, the
// next click is a new generation. The free plan includes one pack (ASTRA-14): refused here before any model work,
// and again in the database when the usage is reserved.
export async function generatePack(steer?: string): Promise<ActionResult<{ version: number; flags: number; notice: string | null }>> {
  const { user, sb } = await me();
  let talk: Awaited<ReturnType<typeof currentTalk>>;
  try { talk = await currentTalk(user.id); } catch (e) { if (isTalkLoadError(e)) return TALK_TRY_AGAIN; throw e; }
  if (!talk) return { ok: false, code: "NO_TALK", message: "Finish onboarding first." };
  const [{ data: idea }, { data: profile }, { data: stages }, { data: sample }, { data: prev }, { data: access, error: accessError }, { count: packs, error: packsError }] = await Promise.all([
    sb.from("ideas").select("*").eq("talk_id", talk.id).eq("status", "locked").maybeSingle(),
    sb.from("profiles").select("display_name, expertise_line, city, country_code, segment").eq("user_id", user.id).maybeSingle(),
    sb.from("prior_stages").select("*").eq("user_id", user.id).order("year", { ascending: false }),
    sb.from("writing_samples").select("text").eq("user_id", user.id).order("created_at", { ascending: false }).limit(1).maybeSingle(),
    sb.from("pitch_packs").select("id, fields, field_sources").eq("talk_id", talk.id).order("version", { ascending: false }).limit(1).maybeSingle(),
    sb.rpc("has_member_access", { p_user: user.id }),
    sb.from("pitch_packs").select("id", { count: "exact", head: true }).eq("user_id", user.id),
  ]);
  const planReadFailed = { ok: false, code: "TRY_AGAIN", message: "We could not check your plan. Nothing was sent or charged. Try again." } as const;
  if (accessError || packsError) return planReadFailed;
  if (!access) {
    const plan = await readPlanState(sb, user.id).catch(() => null);
    if (!plan) return planReadFailed;
    if (plan.paused) return { ok: false, code: PLAN_PAUSED, message: pausedSentence(plan.pausedUntil) };
    if (prev || (packs ?? 0) > 0) return { ok: false, code: "SPARK_PACK_LIMIT", message: SPARK_PACK_LIMIT_MESSAGE };
  }
  if (!idea) return { ok: false, code: "IDEA_NOT_LOCKED", message: "Lock your idea first. The Pitch Pack is written from it." };
  const { data: expansion } = await sb.from("idea_expansions").select("*").eq("idea_id", idea.id).order("created_at", { ascending: false }).limit(1).maybeSingle();
  const stagesText = (stages ?? []).length ? (stages ?? []).map((r: any) => `${r.month ? `${r.month}/` : ""}${r.year ?? ""}, ${r.city ?? ""}, ${r.organization}, audience ${r.audience_size ?? "unknown"}, topic: ${r.topic}${r.result_line ? `, result: ${r.result_line}` : ""}`).join("\n") : "none";
  const ideaJson = JSON.stringify({ title_working: idea.title_working, throughline: idea.throughline, belief_challenged: idea.belief_challenged, antagonist: idea.antagonist, evidence_notes: idea.evidence_notes, audience_action: idea.audience_action, why_this_speaker: idea.why_this_speaker, talk_type: idea.talk_type });
  const positioning = await positioningBlock(sb, talk.id);
  const r = await runActionForUser<PackFields>("pitch_pack", {
    talkId: talk.id, attempt: attemptToken([prev?.id]), idempotencyKey: `pitch-pack:${talk.id}`,
    vars: withPositioning("pitch_pack", { idea_json: ideaJson, expansion_json: expansion ? JSON.stringify({ thesis: expansion.thesis, why_it_matters: expansion.why_it_matters, key_points: expansion.key_points, story_candidates: expansion.story_candidates, contrast: expansion.contrast }) : "none", profile: profileText(profile) + (steer ? `\nSteer from the speaker: ${steer.slice(0, 300)}` : ""), prior_stages: stagesText, voice_sample: sample?.text?.slice(0, 3000) ?? "none provided" }, positioning),
  });
  if (!r.ok) return r;
  // The model returns the video script as three timed parts; the pack stores it as one text.
  const aiFields = normalizePackFields(r.result.output as Record<string, unknown>) as PackFields;
  const fields: PackFields = { ...aiFields };
  // Member-owned fields carry over from the previous version (their words stay theirs).
  const prevFields = (prev?.fields as PackFields | undefined) ?? {};
  if (prevFields.links) fields.links = prevFields.links;
  const { data: v } = await sb.rpc("next_pitch_pack_version", { p_talk: talk.id });
  const version = Number(v ?? 1);
  const sources = Object.fromEntries(Object.keys(fields).map((k) => [k, k === "links" ? "user" : "llm"]));
  // A2-M11: no pitch_kit here. The database carries the newest saved kit into the new version when the insert has none,
  // and an empty one sent from here would replace it.
  const { error } = await sb.from("pitch_packs").insert({ user_id: user.id, talk_id: talk.id, version, fields, ai_fields: aiFields, field_sources: sources, stale: false });
  if (error) return { ok: false, code: "SAVE_FAILED", message: "Generated but not saved. Try again; you were charged once." };
  // The new prose is recorded as our system's version, and the member's own text it replaces is kept first. In parallel, and
  // a failure here changes nothing for the member.
  const prevSources = ((prev as { field_sources?: Record<string, string> } | null)?.field_sources ?? {}) as Record<string, string>;
  const prevText = normalizePackFields(prevFields) as Record<string, unknown>;
  await Promise.all(PROSE_KEYS.map((k) => recordVersions(sb, user.id, talk.id, k, [
    ...(prevSources[k] === "user" ? [{ value: prevText[k], source: "member" as FieldSource }] : []),
    { value: (aiFields as Record<string, unknown>)[k], source: "system" as FieldSource },
  ])));
  bump();
  return { ok: true, data: { version, flags: r.result.flags.length, notice: complianceNotice(r.result) } };
}

const PROSE_KEYS = ["one_sentence", "idea_statement", "why_now", "why_you", "accomplishment", "bio_150", "bio_250", "youtube_bio"];
const EDITABLE_PACK_KEYS = new Set<keyof PackFields>(["titles", "one_sentence", "idea_statement", "why_now", "why_you", "accomplishment", "bio_150", "bio_250", "youtube_bio", "pitch_video_script_90s", "links", "experience_summary"]);
const CONFLICT_MSG = "Another tab just updated this pack. Please try saving again.";

const SOURCE_TO_STORED: Record<string, "user" | "llm"> = { member: "user", system: "llm", polish: "llm" };

// `source` says whose words these are: "member" (typed, the default), "system" (a version put back) or "polish" (a suggestion
// the member accepted). Anything else is refused, never taken as the member's own.
export async function updatePackField(packId: string, key: keyof PackFields, value: string | string[], source: FieldSource = "member"): Promise<ActionResult> {
  const { user, sb } = await me();
  if (typeof source !== "string" || !Object.hasOwn(SOURCE_TO_STORED, source)) return { ok: false, code: "BAD_INPUT", message: "That did not look right. Reload the page and try again." };
  if (!EDITABLE_PACK_KEYS.has(key)) return { ok: false, code: "BAD_FIELD", message: "That field cannot be edited." };
  // A2-M9: a part over its limit is refused, never cut.
  const asText = Array.isArray(value) ? value.join("\n") : String(value ?? "");
  const long = checkLength(asText, LIMITS.packField, LIMIT_LABELS.packField);
  if (!long.ok) return long;
  const cleanValue = key === "titles" ? (Array.isArray(value) ? value.slice(0, 5) : String(value).split("\n").map((s) => s.trim()).filter(Boolean).slice(0, 5)) : String(value);
  for (let attempt = 0; attempt < 3; attempt++) {
    const { data: pack } = await sb.from("pitch_packs").select("fields, field_sources, updated_at, talk_id").eq("id", packId).eq("user_id", user.id).maybeSingle();
    if (!pack) return { ok: false, code: "NOT_FOUND", message: "That pack is not here." };
    const fields = { ...normalizePackFields(pack.fields as PackFields), [key]: cleanValue };
    const before = normalizePackFields(pack.fields as PackFields)[key];
    const sources = { ...(pack.field_sources as Record<string, string>), [key]: SOURCE_TO_STORED[source] };
    const { data: updated, error } = await sb.from("pitch_packs").update({ fields, field_sources: sources }).eq("id", packId).eq("user_id", user.id).eq("updated_at", pack.updated_at).select("id").maybeSingle();
    if (error) return { ok: false, code: "SAVE_FAILED", message: "Could not save." };
    if (updated) {
      // The text this replaces is kept first, with its own source, so the first edit loses nothing.
      const was = typeof before === "string" && before !== cleanValue ? [{ value: before, source: versionSource((pack.field_sources as Record<string, string> | null)?.[key]) }] : [];
      await recordVersions(sb, user.id, (pack as { talk_id?: unknown }).talk_id, key, [...was, { value: cleanValue, source }]);
      bump();
      return { ok: true };
    }
  }
  return { ok: false, code: "CONFLICT", message: CONFLICT_MSG };
}

export async function resetPackField(packId: string, key: keyof PackFields): Promise<ActionResult> {
  const { user, sb } = await me();
  if (!EDITABLE_PACK_KEYS.has(key)) return { ok: false, code: "BAD_FIELD", message: "That field cannot be reset." };
  for (let attempt = 0; attempt < 3; attempt++) {
    const { data: pack } = await sb.from("pitch_packs").select("fields, ai_fields, field_sources, updated_at, talk_id").eq("id", packId).eq("user_id", user.id).maybeSingle();
    if (!pack) return { ok: false, code: "NOT_FOUND", message: "That pack is not here." };
    const ai = normalizePackFields(pack.ai_fields as PackFields)[key];
    if (ai === undefined) return { ok: false, code: "NO_AI_VERSION", message: "There is no version from OneBigTalk for this field." };
    const { data: updated, error } = await sb.from("pitch_packs").update({ fields: { ...normalizePackFields(pack.fields as PackFields), [key]: ai }, field_sources: { ...(pack.field_sources as Record<string, string>), [key]: "llm" } }).eq("id", packId).eq("user_id", user.id).eq("updated_at", pack.updated_at).select("id").maybeSingle();
    if (error) return { ok: false, code: "SAVE_FAILED", message: "Could not reset." };
    if (updated) {
      const before = normalizePackFields(pack.fields as PackFields)[key];
      await recordVersions(sb, user.id, (pack as { talk_id?: unknown }).talk_id, key, [
        ...(typeof before === "string" && before !== ai ? [{ value: before, source: versionSource((pack.field_sources as Record<string, string> | null)?.[key]) }] : []),
        { value: ai, source: "system" as FieldSource },
      ]);
      bump();
      return { ok: true };
    }
  }
  return { ok: false, code: "CONFLICT", message: CONFLICT_MSG };
}

// F1.4.2 text-only kit: the chosen length, the shot checklist ticks and the typed self-review after filming.
// A2-M10: `linkPasted` is what is in the link box. An empty box means the member cleared it on purpose, so the link is
// removed. Text that is not a whole link yet (a half-pasted address) never replaces the stored link: it is kept, the other
// kit parts still save, and the member is told the link is not saved yet. Left out (undefined) also keeps the stored link.
const LINK_PATTERN = /^https?:\/\/\S+$/i;
const LINK_NOT_SAVED_MESSAGE = "Not saved yet: paste the whole link, starting with http:// or https://. Your link from before is kept, and your other changes were saved.";
export async function savePitchKit(packId: string, kit: { lengthSeconds: 60 | 90 | 120 | 180; checklist: Record<string, boolean>; selfReview: Record<string, string>; linkPasted?: string }): Promise<ActionResult> {
  const { user, sb } = await me();
  const typed = typeof kit.linkPasted === "string" ? kit.linkPasted.trim() : undefined;
  for (const [k, v] of Object.entries(kit.selfReview ?? {})) {
    const long = checkLength(String(v ?? ""), LIMITS.selfReview, `Your self-review answer "${SELF_REVIEW_NAMES[k] ?? k}"`);
    if (!long.ok) return long;
  }
  const linkValid = typed !== undefined && typed !== "" && LINK_PATTERN.test(typed);
  let link: string | null;
  if (typed === "") link = null;
  else if (linkValid) link = typed!;
  else {
    const { data: stored, error: readError } = await sb.from("pitch_packs").select("pitch_kit").eq("id", packId).eq("user_id", user.id).maybeSingle();
    if (readError) return { ok: false, code: "SAVE_FAILED", message: "Could not save." };
    if (!stored) return { ok: false, code: "NOT_FOUND", message: "That pack is not here." };
    link = ((stored.pitch_kit as { link?: string | null } | null)?.link) ?? null;
  }
  const { data, error } = await sb.from("pitch_packs").update({ pitch_kit: { length_seconds: kit.lengthSeconds, checklist: kit.checklist, self_review: Object.fromEntries(Object.entries(kit.selfReview ?? {}).map(([k, v]) => [k, String(v)])), link, saved_at: new Date().toISOString() } }).eq("id", packId).eq("user_id", user.id).select("id").maybeSingle();
  if (error) return { ok: false, code: "SAVE_FAILED", message: "Could not save." };
  if (!data) return { ok: false, code: "NOT_FOUND", message: "That pack is not here." };
  bump();
  if (typed && !linkValid) return { ok: false, code: "LINK_NOT_VALID", message: LINK_NOT_SAVED_MESSAGE };
  return { ok: true };
}
const SELF_REVIEW_NAMES: Record<string, string> = { first_sentence: "Did I state the idea in the first sentence?", under_time: "Did I finish under time?", three_beats: "Idea, why it matters, why me", redo: "One thing I would redo" };

export async function saveWritingSample(text: string): Promise<ActionResult> {
  const { user, sb } = await me();
  const t = text.trim();
  if (t.length < 200) return { ok: false, code: "TOO_SHORT", message: "A writing sample needs at least 200 characters so the pack can sound like you." };
  const { error } = await sb.from("writing_samples").insert({ user_id: user.id, text: t.slice(0, 20000), source: "pasted" });
  if (error) return { ok: false, code: "SAVE_FAILED", message: "Could not save the sample." };
  bump();
  return { ok: true };
}
