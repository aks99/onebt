"use server";
import { revalidatePath } from "next/cache";
import { complianceNotice, generationId, profileText, replacingAttempt } from "@/lib/ai/server";
import { GENERIC_ERROR } from "@/lib/ui/copy";
import { renderDossier, type Answers } from "@/lib/find/interview";
import type { ActionResult } from "@/app/(app)/find/idea-lab/actions";
import { memberForAction } from "@/lib/workspace/access";
import { recordFieldVersion } from "@/lib/workspace/fields";
import { runMemberGeneration } from "@/lib/workspace/generate";
import { SENTENCE_KEYS, TEMPLATES, compose, isComplete, validateParts } from "@/lib/workspace/sentences";
import type { FieldSource, SentenceKey } from "@/lib/workspace/types";

// Save and suggest for the six fill-in sentences (plan 5.1). Every argument comes from the browser, so each is checked
// for its type first. The saved sentence is always made here from the blanks: the browser's copy is never trusted.

const fail = (code: string, message: string): { ok: false; code: string; message: string } => ({ ok: false, code, message });
const BAD_INPUT = fail("BAD_INPUT", "That did not look right. Reload the page and try again.");
const TRY_AGAIN = fail("TRY_AGAIN", GENERIC_ERROR);
const MAX_SENTENCE = 1200;
const SOURCES: readonly string[] = ["system", "member", "polish"];
const keyOf = (k: unknown): SentenceKey | null => (typeof k === "string" && (SENTENCE_KEYS as string[]).includes(k) ? (k as SentenceKey) : null);
const isRecord = (v: unknown): v is Record<string, unknown> => !!v && typeof v === "object" && !Array.isArray(v);

function revalidateSentences() {
  for (const path of ["/find/promise", "/today", "/find/pitch", "/write/brief", "/find/avatar"]) revalidatePath(path);
}

export async function saveSentence(talkId: string, key: string, value: { parts: Record<string, string>; sentence: string; mode: "builder" | "freeform"; source: FieldSource }): Promise<ActionResult> {
  try {
    const k = keyOf(key);
    if (!k || !isRecord(value)) return BAD_INPUT;
    const { parts, sentence, mode, source } = value as Record<string, unknown>;
    if ((mode !== "builder" && mode !== "freeform") || typeof sentence !== "string" || !SOURCES.includes(source as string)) return BAD_INPUT;
    if (parts !== undefined && parts !== null && !isRecord(parts)) return BAD_INPUT;
    const me = await memberForAction(talkId);
    if (!me.ok) return me;

    // The party version has no blanks, so it is always the member's own words.
    const spec = TEMPLATES[k];
    const kind: "builder" | "freeform" = spec.freeformOnly ? "freeform" : mode;
    const clean = validateParts(k, parts ?? {});
    if (kind === "builder" && !Object.keys(clean).length) {
      // Clearing the last blank can clear a builder draft. An empty builder cannot replace freeform wording.
      const { error } = await me.sb.from("talk_sentences").update({ parts: {}, sentence: "", complete: false, source })
        .eq("talk_id", me.talk.id).eq("user_id", me.userId).eq("key", k).eq("mode", "builder").neq("parts", "{}");
      if (error) return fail("SAVE_FAILED", "Not saved. Your text is still on the page. Try again.");
      revalidateSentences();
      return { ok: true };
    }
    let text: string;
    if (kind === "builder") text = compose(k, clean);
    else {
      if (sentence.length > MAX_SENTENCE) return fail("TOO_LONG", `That is longer than ${MAX_SENTENCE} characters. Shorten it; nothing was cut.`);
      text = sentence;
    }
    const complete = isComplete(k, clean, kind, text);
    const { data, error } = await me.sb.from("talk_sentences").upsert(
      { talk_id: me.talk.id, user_id: me.userId, key: k, parts: clean, sentence: text, mode: kind, source, complete },
      { onConflict: "talk_id,key" }).select("key");
    if (error || !Array.isArray(data) || data.length === 0) return fail("SAVE_FAILED", "Not saved. Your text is still on the page. Try again.");
    // A sentence with bracketed blanks is not a version worth going back to. A failed record never fails the save.
    if (complete || kind === "freeform") await recordFieldVersion(me.sb, { userId: me.userId, talkId: me.talk.id, fieldKey: `sentence.${k}`, value: text, source: source as FieldSource });
    revalidateSentences();
    return { ok: true };
  } catch { return TRY_AGAIN; }
}

export async function suggestSentence(talkId: string, key: string, partsTyped: Record<string, string>, replaces?: string):
  Promise<ActionResult<{ parts: Record<string, string>; notes: string[]; generation: string; notice: string | null }>> {
  try {
    const k = keyOf(key);
    if (!k || !isRecord(partsTyped) || (replaces !== undefined && replaces !== null && typeof replaces !== "string")) return BAD_INPUT;
    const me = await memberForAction(talkId);
    if (!me.ok) return me;
    const spec = TEMPLATES[k];
    if (spec.freeformOnly || spec.slots.length === 0) return fail("NOT_OFFERED", "This one has no blanks to suggest for. Write it in your own words.");

    const tid = me.talk.id;
    const [idea, dossier, profile] = await Promise.all([
      me.sb.from("ideas").select("title_working, throughline, belief_challenged, antagonist, evidence_notes, audience_action, why_this_speaker, talk_type").eq("talk_id", tid).eq("user_id", me.userId).eq("status", "locked").maybeSingle(),
      me.sb.from("idea_dossiers").select("answers, pasted_material").eq("talk_id", tid).eq("user_id", me.userId).order("updated_at", { ascending: false }).limit(1).maybeSingle(),
      me.sb.from("profiles").select("display_name, expertise_line, city, country_code, segment").eq("user_id", me.userId).maybeSingle(),
    ]);
    if (idea.error || dossier.error || profile.error) return fail("TRY_AGAIN", "We could not load your idea just now. Nothing was sent or charged. Try again.");
    if (!idea.data) return fail("IDEA_NOT_LOCKED", "Lock your idea first. The suggestions are written from it.");

    // Bound context before JSON encoding. Remove control characters so they cannot expand into long escape sequences.
    const capIdea = (value: unknown) => typeof value === "string" ? value.replace(/[\s\p{Cc}\p{Cs}]+/gu, " ").trim().slice(0, 180) : "";
    const ideaContext = Object.fromEntries(Object.entries(idea.data).map(([field, value]) => [field, capIdea(value)]));
    const typed = validateParts(k, partsTyped);
    const d = dossier.data as { answers?: Answers; pasted_material?: string | null } | null;
    const r = await runMemberGeneration<{ parts: { blank: string; text: string }[]; notes: string[] }>("sentence_suggest", {
      talkId: tid, attempt: replacingAttempt(replaces), idempotencyKey: `sentence-suggest:${tid}:${k}`,
      vars: {
        sentence_key: k,
        blanks_json: JSON.stringify(spec.slots.map((s) => ({ blank: s.id, before: s.before, placeholder: s.placeholder, max_chars: s.maxChars, ...(s.options ? { options: s.options } : {}) }))),
        parts_json: JSON.stringify(typed, (_, value) => typeof value === "string" ? value.replace(/[\p{Cc}\p{Cs}]/gu, " ") : value),
        idea_json: JSON.stringify(ideaContext),
        dossier: d ? renderDossier((d.answers as Answers) ?? {}, d.pasted_material ?? null).slice(0, 6000) : "none provided",
        profile: profileText(profile.data).slice(0, 800),
      },
    });
    if (!r.ok) return { ok: false, code: r.code, message: r.message, detail: r.detail };

    const out = r.result.output;
    const map: Record<string, string> = {};
    for (const p of Array.isArray(out?.parts) ? out.parts : []) if (p && typeof p.blank === "string" && typeof p.text === "string" && !(p.blank in map)) map[p.blank] = p.text;
    const notes = (Array.isArray(out?.notes) ? out.notes : []).filter((n): n is string => typeof n === "string" && !!n.trim()).slice(0, 5).map((n) => n.slice(0, 300));
    return { ok: true, data: { parts: validateParts(k, map), notes, generation: generationId(r.result, replaces), notice: complianceNotice(r.result) } };
  } catch { return TRY_AGAIN; }
}
