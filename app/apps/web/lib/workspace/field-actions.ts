"use server";
import { revalidatePath } from "next/cache";
import { currentUser, supabaseServer } from "@/lib/supabase/server";
import { complianceNotice, generationId, replacingAttempt } from "@/lib/ai/server";
import { GENERIC_ERROR } from "@/lib/ui/copy";
import { isTalkLoadError } from "@/lib/pipeline/talkLoad";
import type { ActionResult } from "@/app/(app)/find/idea-lab/actions";
import { updateIdeaField } from "@/app/(app)/find/idea-lab/actions";
import { updatePackField, type PackFields } from "@/app/(app)/find/pitch/actions";
import { ideaIdOf } from "./fieldKeys";
import { fieldFor, listFieldVersions, recordFieldVersion } from "./fields";
import { runMemberGeneration } from "./generate";
import { SENTENCE_KEYS, isComplete, wordCount } from "./sentences";
import { workspaceRefusal } from "./switch";
import type { FieldSource, FieldVersion, SentenceKey, StepKey } from "./types";

// Polish, previous versions and "Not now" (plan 4.4). Every argument comes from the browser, so each is checked for its
// type before it is used and a wrong one gets a plain answer. Polish is for those the brand tools are for (access.ts); reading and
// putting back previous versions is open to any active account, because it is the member's own text. All of it is refused
// while the workspace switch is off.

const fail = (code: string, message: string): { ok: false; code: string; message: string } => ({ ok: false, code, message });
const BAD_INPUT = fail("BAD_INPUT", "That did not look right. Reload the page and try again.");
const TRY_AGAIN = fail("TRY_AGAIN", GENERIC_ERROR);
const isId = (v: unknown): v is string => typeof v === "string" && v.length > 0 && v.length <= 64;

/** The caller and their own client, or why not: signed out, or the workspace is switched off. */
async function caller() {
  const user = await currentUser();
  if (!user) return fail("NOT_AUTHENTICATED", "Log in to use this.");
  const sb = await supabaseServer();
  return (await workspaceRefusal(sb)) ?? { ok: true as const, user, sb };
}

const POLISH_MIN = 20, POLISH_MAX = 4000;
type Polished = { text: string; changed: boolean; notes: string[] };

export async function polishField(input: { talkId: string; fieldKey: string; text: string; mode: "grammar" | "stronger"; maxWords?: number; replaces?: string }):
  Promise<ActionResult<{ suggestion: string; changed: boolean; notes: string[]; generation: string; notice: string | null }>> {
  try {
    if (!input || typeof input !== "object") return BAD_INPUT;
    const { talkId, fieldKey, text, mode, maxWords, replaces } = input;
    if (!isId(talkId) || typeof fieldKey !== "string" || typeof text !== "string" || (mode !== "grammar" && mode !== "stronger")) return BAD_INPUT;
    if (replaces !== undefined && replaces !== null && typeof replaces !== "string") return BAD_INPUT;
    const me = await caller();
    if (!me.ok) return me;
    const field = fieldFor(fieldKey);
    if (!field) return fail("BAD_FIELD", "That box cannot be polished.");
    const own = text.trim();
    if (own.length < POLISH_MIN) return fail("TEXT_TOO_SHORT", "Write a little more first. There needs to be at least a sentence to work on.");
    if (own.length > Math.min(POLISH_MAX, field.maxChars)) return fail("TEXT_TOO_LONG", "That is too long to polish in one go. Shorten it and try again.");
    // The browser may only make the limit tighter than the field's own.
    const asked = typeof maxWords === "number" && Number.isFinite(maxWords) && maxWords >= 1 ? Math.floor(maxWords) : null;
    const limit = field.maxWords !== undefined && asked !== null ? Math.min(field.maxWords, asked) : field.maxWords ?? asked;

    // The idea gives "make it stronger" its context: the locked one, or for an idea's own sentence that same idea, so another
    // candidate never colors it. It is read from the member's own row, never from the browser.
    const ideaId = ideaIdOf(fieldKey);
    const mine = me.sb.from("ideas").select("throughline").eq("talk_id", talkId).eq("user_id", me.user.id);
    const { data: idea, error: ideaError } = await (ideaId ? mine.eq("id", ideaId) : mine.eq("status", "locked")).maybeSingle();
    if (ideaId && ideaError) return TRY_AGAIN;
    if (ideaId && !idea) return fail("NOT_FOUND", "That idea is not here.");
    const action = mode === "grammar" ? "polish_grammar" : "polish_stronger";
    const r = await runMemberGeneration<Polished>(action, {
      talkId, attempt: replacingAttempt(replaces), idempotencyKey: `polish:${talkId}:${fieldKey}:${mode}`,
      vars: { field_label: field.label, text: own, max_words: limit ?? wordCount(own), idea_sentence: String((idea as { throughline?: string } | null)?.throughline ?? "") },
    });
    if (!r.ok) return { ok: false, code: r.code, message: r.message, detail: r.detail };

    const out = r.result.output;
    const suggestion = typeof out?.text === "string" ? out.text.trim() : "";
    const notes = (Array.isArray(out?.notes) ? out.notes : []).filter((n): n is string => typeof n === "string" && !!n.trim()).slice(0, 5).map((n) => n.slice(0, 300));
    // A suggestion that is empty, unchanged, longer than the box allows or too long for its field is not offered: the member keeps their own text.
    const unusable = !suggestion || suggestion === own || (limit !== null && wordCount(suggestion) > limit) || suggestion.length > field.maxChars;
    return { ok: true, data: { suggestion: unusable ? own : suggestion, changed: !unusable, notes, generation: generationId(r.result, replaces), notice: complianceNotice(r.result) } };
  } catch (e) {
    return isTalkLoadError(e) ? fail("TRY_AGAIN", "We could not load your talk just now. Nothing was sent or charged. Try again.") : TRY_AGAIN;
  }
}

export async function listVersions(talkId: string, fieldKey: string): Promise<ActionResult<FieldVersion[]>> {
  try {
    if (!isId(talkId) || typeof fieldKey !== "string") return BAD_INPUT;
    const me = await caller();
    if (!me.ok) return me;
    if (!fieldFor(fieldKey)) return fail("BAD_FIELD", "That box has no previous versions.");
    const versions = await listFieldVersions(me.sb, talkId, fieldKey);
    return versions ? { ok: true, data: versions } : TRY_AGAIN;
  } catch { return TRY_AGAIN; }
}

const NOTHING_CHANGED = (what: string) => fail("NOT_RESTORED", `Nothing was put back. ${what}`);
type Sb = Awaited<ReturnType<typeof supabaseServer>>;
type Put = { ok: true } | { ok: false; code: string; message: string };

// Each box is written by its own writer where one exists, so its limits still apply. A write that changed no row is a failure.
async function putBack(sb: Sb, userId: string, talkId: string, fieldKey: string, value: string, source: FieldSource): Promise<Put> {
  const [kind, name] = [fieldKey.slice(0, fieldKey.indexOf(".")), fieldKey.slice(fieldKey.indexOf(".") + 1)];
  if (kind === "sentence") {
    const key = name as SentenceKey;
    if (!SENTENCE_KEYS.includes(key)) return BAD_INPUT;
    if (value.length > 1200) return NOTHING_CHANGED("That version is longer than a saved sentence can be.");
    // Kept as the member's own words: the blanks stay as they are, the text is what comes back.
    const { data: existing, error: readError } = await sb.from("talk_sentences").select("parts").eq("talk_id", talkId).eq("key", key).maybeSingle();
    if (readError) return TRY_AGAIN;
    const parts = (existing as { parts?: Record<string, string> } | null)?.parts ?? {};
    const { data, error } = await sb.from("talk_sentences").upsert(
      { talk_id: talkId, user_id: userId, key, parts, sentence: value, mode: "freeform", source, complete: isComplete(key, parts, "freeform", value) },
      { onConflict: "talk_id,key" }).select("key");
    if (error || !Array.isArray(data) || data.length === 0) return NOTHING_CHANGED("It could not be saved just now. Try again.");
    for (const p of ["/find/promise", "/today", "/find/pitch"]) revalidatePath(p);
    return { ok: true };
  }
  if (kind === "pitch") {
    const { data: pack, error } = await sb.from("pitch_packs").select("id").eq("talk_id", talkId).order("version", { ascending: false }).limit(1).maybeSingle();
    if (error) return TRY_AGAIN;
    if (!pack) return NOTHING_CHANGED("There is no Pitch Pack for this talk any more.");
    const w = await updatePackField((pack as { id: string }).id, name as keyof PackFields, value, source);
    return w.ok ? { ok: true } : { ok: false, code: w.code, message: w.message };
  }
  if (kind === "idea") {
    // The idea writer cuts a sentence to 15 words without saying so. Cutting a version the member chose is not putting it back.
    if (wordCount(value) > 15) return NOTHING_CHANGED("That version is over 15 words, which is the limit for your idea in one sentence.");
    // The key names the idea, so a sentence only ever goes back into the idea it came from.
    const ideaId = ideaIdOf(fieldKey);
    if (!ideaId) return BAD_INPUT;
    const { data: idea, error } = await sb.from("ideas").select("id").eq("id", ideaId).eq("talk_id", talkId).eq("user_id", userId).neq("status", "archived").maybeSingle();
    if (error) return TRY_AGAIN;
    if (!idea) return NOTHING_CHANGED("That idea is not on this talk any more.");
    const w = await updateIdeaField(ideaId, "throughline", value, source === "member" ? "user" : "llm");
    return w.ok ? { ok: true } : { ok: false, code: w.code, message: w.message };
  }
  if (kind === "avatar") {
    if (value.length > 4000) return NOTHING_CHANGED("That version is longer than these notes can be.");
    const { data, error } = await sb.from("audience_avatars").update({ notes: value }).eq("talk_id", talkId).eq("user_id", userId).select("talk_id");
    if (error || !Array.isArray(data) || data.length === 0) return NOTHING_CHANGED("There is no organizer and audience profile for this talk yet, or saving it needs an active membership.");
    revalidatePath("/find/avatar");
    return { ok: true };
  }
  if (kind === "plan") {
    if (value.length > 2000) return NOTHING_CHANGED("That version is longer than this box can be.");
    const { data, error } = await sb.from("stage_plans").update({ where_start: value }).eq("talk_id", talkId).eq("user_id", userId).eq("status", "active").select("id");
    if (error || !Array.isArray(data) || data.length === 0) return NOTHING_CHANGED("There is no active 30-day plan to put it into.");
    revalidatePath("/journey/plan"); revalidatePath("/today");
    return { ok: true };
  }
  return BAD_INPUT;
}

export async function restoreVersion(talkId: string, fieldKey: string, versionId: string): Promise<ActionResult<{ value: string; source: FieldSource }>> {
  try {
    if (!isId(talkId) || typeof fieldKey !== "string" || !isId(versionId)) return BAD_INPUT;
    const me = await caller();
    if (!me.ok) return me;
    if (!fieldFor(fieldKey)) return fail("BAD_FIELD", "That box has no previous versions.");
    // The id, the talk and the box must all match, so a version of another box or another talk is never put back here.
    const { data: version, error } = await me.sb.from("field_versions").select("id, value, source").eq("id", versionId).eq("talk_id", talkId).eq("field_key", fieldKey).maybeSingle();
    if (error) return TRY_AGAIN;
    const v = version as { value?: unknown; source?: unknown } | null;
    if (!v || typeof v.value !== "string") return fail("NOT_FOUND", "That version is not here any more.");
    const source: FieldSource = v.source === "system" || v.source === "polish" ? v.source : "member";
    const put = await putBack(me.sb, me.user.id, talkId, fieldKey, v.value, source);
    if (!put.ok) return put;
    // The put-back text is now the newest version, so the list shows what is in the box.
    await recordFieldVersion(me.sb, { userId: me.user.id, talkId, fieldKey, value: v.value, source });
    return { ok: true, data: { value: v.value, source } };
  } catch { return TRY_AGAIN; }
}

// The steps the next-step rule can put in front of a member (plan 2.3). Journey steps cannot be skipped.
const SKIPPABLE: readonly string[] = ["promise", "stories", "avatar", "pitch", "scorecard", "plan30", "visibility"];

export async function skipStep(talkId: string, step: StepKey, skipped: boolean): Promise<ActionResult> {
  try {
    if (!isId(talkId) || typeof step !== "string" || !SKIPPABLE.includes(step) || typeof skipped !== "boolean") return BAD_INPUT;
    const me = await caller();
    if (!me.ok) return me;
    const { data: talk, error: talkError } = await me.sb.from("talks").select("id").eq("id", talkId).eq("user_id", me.user.id).maybeSingle();
    if (talkError) return TRY_AGAIN;
    if (!talk) return fail("NOT_FOUND", "That talk is not here.");
    const { error } = skipped
      ? await me.sb.from("workspace_step_marks").upsert({ talk_id: talkId, user_id: me.user.id, step_key: step }, { onConflict: "talk_id,step_key" })
      : await me.sb.from("workspace_step_marks").delete().eq("talk_id", talkId).eq("user_id", me.user.id).eq("step_key", step);
    if (error) return fail("SAVE_FAILED", "Could not save that. Try again.");
    revalidatePath("/today"); revalidatePath("/", "layout");
    return { ok: true };
  } catch { return TRY_AGAIN; }
}
