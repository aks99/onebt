"use server";
import { trackLater } from "@/lib/analytics/server";
import { randomUUID } from "node:crypto";
import { revalidatePath } from "next/cache";
import { currentUser, supabaseServer } from "@/lib/supabase/server";
import { currentTalk } from "@/lib/talks";
import { attemptToken, complianceNotice, runActionForUser, profileText } from "@/lib/ai/server";
import { BRIEF_MIN, briefChars, coverage, cutPercent, defaultSections, effectiveWpm, estimateSeconds, jargon, outlineForBudget, quirks, readability, renderBrief, scriptWords, wordBudget, type OutlineDoc, type ScriptDoc, type ScriptRubric, type ScriptSection } from "@/lib/write/rules";
import { SLOT_RANGE, WPM_RANGE, usableLength } from "@/lib/write/length";
import { draftMatchesOutline, draftProgress, nextEmptySection, sectionKey, skeletonFromOutline } from "@/lib/write/draft";
import type { ActionResult } from "@/app/(app)/find/idea-lab/actions";

// WRITE actions (Section 7). The two-step rule is enforced three times: here, in runAiAction's gates and in
// the database (brief minimum, final outline before any script). The AI drafts; the speaker owns.

async function me() {
  const user = await currentUser();
  if (!user) throw new Error("NOT_AUTHENTICATED");
  return { user, sb: await supabaseServer() };
}
function bump() { for (const p of ["/write/brief", "/write/outline", "/write/script", "/write/factcheck", "/today", "/journey"]) revalidatePath(p); }

// --- Idea Brief (F2.0) ------------------------------------------------------------------------
// Autosave keeps a draft row (may be short). Save makes it a real brief (500+ characters, database rule).
export async function saveBrief(talkId: string, answers: Record<string, string>, finalSave: boolean): Promise<ActionResult<{ chars: number; saved: boolean; briefId: string | null }>> {
  const { user, sb } = await me();
  const clean = Object.fromEntries(Object.entries(answers).map(([k, v]) => [k, String(v ?? "").slice(0, 12000)]));
  const chars = briefChars(clean);
  if (finalSave && chars < BRIEF_MIN) return { ok: false, code: "BRIEF_TOO_SHORT", message: `${chars} of ${BRIEF_MIN} characters. The brief is what the outline is written from; a little more, please.` };
  const { data: latest } = await sb.from("idea_briefs").select("id, version, is_draft").eq("talk_id", talkId).eq("user_id", user.id).order("version", { ascending: false }).limit(1).maybeSingle();
  let error; let briefId: string | null = latest?.id ?? null;
  if (latest && (latest.is_draft || !finalSave)) {
    // keep editing the latest row; a saved brief that is edited again becomes a draft until saved again
    ({ error } = await sb.from("idea_briefs").update({ answers: clean, is_draft: !finalSave }).eq("id", latest.id));
  } else {
    const ins = await sb.from("idea_briefs").insert({ user_id: user.id, talk_id: talkId, version: (latest?.version ?? 0) + 1, answers: clean, is_draft: !finalSave }).select("id").maybeSingle();
    error = ins.error; briefId = ins.data?.id ?? null;
  }
  if (error) return { ok: false, code: "SAVE_FAILED", message: /idea_brief_minimum/.test(error.message) ? `${chars} of ${BRIEF_MIN} characters.` : "Could not save. Your text is still in the form." };
  if (finalSave) { await sb.rpc("log_activity", { p_kind: "brief_saved", p_talk: talkId }); trackLater("brief_saved", user.id, { chars }); }
  bump();
  return { ok: true, data: { chars, saved: finalSave, briefId } };
}

export async function briefCompleteness(briefId: string): Promise<ActionResult<{ answers: { key: string; present: boolean; strength: string; ask: string }[]; ready_for_outline: boolean; note: string }>> {
  const { user, sb } = await me();
  const { data: b } = await sb.from("idea_briefs").select("*").eq("id", briefId).eq("user_id", user.id).maybeSingle();
  if (!b) return { ok: false, code: "NOT_FOUND", message: "That brief is not here." };
  const r = await runActionForUser<{ answers: { key: string; present: boolean; strength: string; ask: string }[]; ready_for_outline: boolean; note: string }>("brief_completeness", { talkId: b.talk_id, briefId, idempotencyKey: `brief-completeness:${briefId}`, vars: { char_count: String(b.char_count), brief_json: JSON.stringify(b.answers) } });
  if (!r.ok) return r;
  await sb.from("idea_briefs").update({ completeness: r.result.output }).eq("id", briefId);
  bump();
  return { ok: true, data: r.result.output };
}

// --- Talk length (F2.1) and structure (F2.2) ------------------------------------------------
export async function setTalkLength(talkId: string, slotMinutes: number | null, targetWpm: number | null): Promise<ActionResult<{ slotMinutes: number; targetWpm: number }>> {
  const { user, sb } = await me();
  // P2-L4: an empty or unusable value is left as stored (never saved as the minimum), and the values that are
  // stored come back so the box can show what was really saved.
  const patch: { slot_minutes?: number; target_wpm?: number } = {};
  const slot = usableLength(slotMinutes, SLOT_RANGE), wpm = usableLength(targetWpm, WPM_RANGE);
  if (slot !== null) patch.slot_minutes = slot;
  if (wpm !== null) patch.target_wpm = wpm;
  if (Object.keys(patch).length === 0) {
    const { data: cur } = await sb.from("talks").select("slot_minutes, target_wpm").eq("id", talkId).eq("user_id", user.id).maybeSingle();
    if (!cur) return { ok: false, code: "NOT_FOUND", message: "That talk is not here." };
    return { ok: true, data: { slotMinutes: cur.slot_minutes, targetWpm: cur.target_wpm } };
  }
  const { data, error } = await sb.from("talks").update(patch).eq("id", talkId).eq("user_id", user.id).select("slot_minutes, target_wpm").maybeSingle();
  if (error || !data) return { ok: false, code: "SAVE_FAILED", message: "Could not save." };
  bump();
  revalidatePath("/deliver/timer");
  return { ok: true, data: { slotMinutes: data.slot_minutes, targetWpm: data.target_wpm } };
}

// One outline per talk (the database has a unique index on talk_id). The write is a single upsert, so two first
// requests at the same moment end on the same row instead of making two outlines (ASTRA-22).
export async function setStructure(talkId: string, template: string): Promise<ActionResult<{ outlineId: string }>> {
  const { user, sb } = await me();
  const { data: brief } = await sb.from("idea_briefs").select("id").eq("talk_id", talkId).eq("user_id", user.id).eq("is_draft", false).order("version", { ascending: false }).limit(1).maybeSingle();
  const { data, error } = await sb.from("outlines").upsert({ user_id: user.id, talk_id: talkId, structure_template: template, brief_id: brief?.id ?? null }, { onConflict: "talk_id" }).select("id").single();
  if (error || !data) return { ok: false, code: "SAVE_FAILED", message: "Could not save the structure." };
  bump();
  return { ok: true, data: { outlineId: data.id } };
}

// --- Outline Builder (F2.3) ----------------------------------------------------------------------
const UNIQUE_VIOLATION = "23505";        // PostgreSQL: another row already has this (outline, version)
const OUTLINE_VERSION_ATTEMPTS = 3;
// The attempt is the outline version this one would follow (ASTRA-11): if the outline is generated but cannot be
// saved, a retry sees the same latest version, gets the saved result back and is not charged again. Once the new
// version is saved, "Regenerate" is a new generation. The browser sends nothing.
export async function generateOutline(talkId: string): Promise<ActionResult<{ versionId: string; version: number; notice: string | null }>> {
  const { user, sb } = await me();
  const [talk, { data: brief }, { data: idea }, { data: profile }, { data: outline }] = await Promise.all([
    currentTalk(user.id, talkId),
    sb.from("idea_briefs").select("*").eq("talk_id", talkId).eq("is_draft", false).order("version", { ascending: false }).limit(1).maybeSingle(),
    sb.from("ideas").select("*").eq("talk_id", talkId).eq("status", "locked").maybeSingle(),
    sb.from("profiles").select("display_name, expertise_line, city, country_code").eq("user_id", user.id).maybeSingle(),
    sb.from("outlines").select("*").eq("talk_id", talkId).eq("user_id", user.id).limit(1).maybeSingle(),
  ]);
  if (!talk) return { ok: false, code: "NOT_FOUND", message: "Talk not found." };
  if (!brief) return { ok: false, code: "BRIEF_TOO_SHORT", message: "Save your Idea Brief first (500 characters at least). The outline is written only from it." };
  if (!idea) return { ok: false, code: "IDEA_NOT_LOCKED", message: "Lock your idea in the Idea Lab first." };
  let outlineId = outline?.id as string | undefined; const template = outline?.structure_template ?? "ted_four_beat";
  const { data: expansion } = await sb.from("idea_expansions").select("*").eq("idea_id", idea.id).order("created_at", { ascending: false }).limit(1).maybeSingle();
  const budget = wordBudget(talk.slot_minutes, (talk as any).target_wpm ?? 150);
  let latestVersionId: string | null = null;
  if (outlineId) {
    const { data: latest, error: latestError } = await sb.from("outline_versions").select("id").eq("outline_id", outlineId).eq("user_id", user.id).order("version", { ascending: false }).limit(1).maybeSingle();
    if (latestError) return { ok: false, code: "TRY_AGAIN", message: "We could not check your earlier outline. Nothing was sent or charged. Try again." };
    latestVersionId = latest?.id ?? null;
  }
  const r = await runActionForUser<OutlineDoc>("outline", {
    talkId, briefId: brief.id, attempt: attemptToken([latestVersionId ?? "none", brief.id]), idempotencyKey: `outline:${brief.id}`,
    vars: { slot_minutes: String(talk.slot_minutes), target_wpm: String((talk as any).target_wpm ?? 150), word_budget: String(budget.target), structure_template: template,
      idea_brief: renderBrief(brief.answers as Record<string, string>), idea_json: JSON.stringify({ title_working: idea.title_working, throughline: idea.throughline, belief_challenged: idea.belief_challenged, antagonist: idea.antagonist, evidence_notes: idea.evidence_notes, audience_action: idea.audience_action, why_this_speaker: idea.why_this_speaker }),
      expansion_json: expansion ? JSON.stringify({ thesis: expansion.thesis, why_it_matters: expansion.why_it_matters, key_points: expansion.key_points, story_candidates: expansion.story_candidates, contrast: expansion.contrast }) : "none", profile: profileText(profile) },
  });
  if (!r.ok) return r;
  // The outline row is made only now, after the draft exists. Making it before the model call left an empty
  // outline behind whenever the generation failed.
  // The row is added only if the talk still has none (insert, or nothing on conflict), and the database says which
  // happened: a row comes back only when this request added it. While the draft was being written another tab may
  // have saved a structure. That outline is the member's: it is used as it is (its template is not overwritten with
  // the one read before the model call) and it is never this request's to clean up (Codex recheck, Medium 4).
  let createdHere = false;
  if (!outlineId) {
    const notSaved = { ok: false as const, code: "SAVE_FAILED", message: "Generated but not saved. Try again; you were charged once." };
    const { data: made, error: makeError } = await sb.from("outlines").upsert({ user_id: user.id, talk_id: talkId, structure_template: template, brief_id: brief.id }, { onConflict: "talk_id", ignoreDuplicates: true }).select("id").maybeSingle();
    if (makeError) return notSaved;
    if (made) { outlineId = made.id as string; createdHere = true; }
    else {
      const { data: theirs, error: theirsError } = await sb.from("outlines").select("id").eq("talk_id", talkId).eq("user_id", user.id).limit(1).maybeSingle();
      if (theirsError || !theirs) return notSaved;
      outlineId = theirs.id as string;
    }
  }
  // Fill any missing time budgets from the template so every section carries one (7.1 principle 3).
  const defaults = defaultSections(template, talk.slot_minutes, (talk as any).target_wpm ?? 150);
  const doc: OutlineDoc = { sections: r.result.output.sections.map((s, i) => ({ ...s, id: s.id || `s${i + 1}`, target_seconds: s.target_seconds || defaults[Math.min(i, defaults.length - 1)].target_seconds, target_words: s.target_words || defaults[Math.min(i, defaults.length - 1)].target_words, ending_point: !!s.ending_point, talking_points: (s.talking_points ?? []).map((p, j) => ({ ...p, id: p.id || `${s.id || `s${i + 1}`}-p${j + 1}` })) })) };
  // Two first generations at the same moment end on the same outline row (see setStructure) and can ask for the
  // same next version number. The one that loses that number takes the next one: both drafts are kept.
  let v: { id: string; version: number } | null = null;
  for (let attempt = 0; attempt < OUTLINE_VERSION_ATTEMPTS && !v; attempt++) {
    const { data: vnum } = await sb.rpc("next_outline_version", { p_outline: outlineId });
    const { data, error } = await sb.from("outline_versions").insert({ user_id: user.id, outline_id: outlineId, version: Number(vnum ?? 1), doc, status: "draft", source: "llm" }).select("id, version").single();
    if (data && !error) v = data;
    else if (error?.code !== UNIQUE_VIOLATION) break;
  }
  if (!v) {
    // Do not leave the row this call made without a version. The outline may be shared with a request that has just
    // saved its own version, so it is removed only while it has none (Codex audit, finding 4): the database checks
    // that under a lock. A row that was already there, or that another tab made while this draft was being written,
    // holds the member's structure choice and stays: createdHere is true only for a row this request inserted.
    if (createdHere) await sb.rpc("delete_outline_if_empty", { p_outline: outlineId });
    return { ok: false, code: "SAVE_FAILED", message: "Generated but not saved. Try again; you were charged once." };
  }
  bump();
  return { ok: true, data: { versionId: v.id, version: v.version, notice: complianceNotice(r.result) } };
}

// The member edits the outline: a new user-sourced version (history survives; restore is a copy).
export async function saveOutline(versionId: string, doc: OutlineDoc): Promise<ActionResult<{ versionId: string; version: number }>> {
  const { user, sb } = await me();
  const { data: v } = await sb.from("outline_versions").select("outline_id, status, doc").eq("id", versionId).eq("user_id", user.id).maybeSingle();
  if (!v) return { ok: false, code: "NOT_FOUND", message: "That outline is not here." };
  if (JSON.stringify(v.doc) === JSON.stringify(doc)) return { ok: true, data: { versionId, version: 0 } };
  const { data: vnum } = await sb.rpc("next_outline_version", { p_outline: v.outline_id });
  const { data: nv, error } = await sb.from("outline_versions").insert({ user_id: user.id, outline_id: v.outline_id, version: Number(vnum ?? 1), doc, status: "draft", source: "user" }).select("id, version").single();
  if (error || !nv) return { ok: false, code: "SAVE_FAILED", message: "Could not save the edit." };
  bump();
  return { ok: true, data: { versionId: nv.id, version: nv.version } };
}

export async function finalizeOutline(versionId: string): Promise<ActionResult> {
  const { user, sb } = await me();
  const { error } = await sb.rpc("finalize_outline", { p_version: versionId });
  if (error) return { ok: false, code: "FINALIZE_FAILED", message: "Could not finalize. Try again." };
  trackLater("outline_finalized", user.id);
  bump();
  return { ok: true };
}
export async function reopenOutline(versionId: string): Promise<ActionResult> {
  const { sb } = await me();
  const { error } = await sb.rpc("reopen_outline", { p_version: versionId });
  if (error) return { ok: false, code: "REOPEN_FAILED", message: "Could not reopen." };
  bump();
  return { ok: true };
}

// --- Script Studio (F2.4): one call per section, in order, from the final outline only --------------------------
async function scriptFor(sb: Awaited<ReturnType<typeof supabaseServer>>, userId: string, talkId: string) {
  const { data: finalV } = await sb.from("outline_versions").select("id, doc, outlines!inner(talk_id)").eq("status", "final").eq("outlines.talk_id", talkId).maybeSingle();
  if (!finalV) return { script: null, finalV: null };
  const { data: script } = await sb.from("scripts").select("*").eq("talk_id", talkId).eq("user_id", userId).limit(1).maybeSingle();
  return { script, finalV };
}

// What "Draft again" replaced, handed back so a first section that fails can put it back (P2-M2).
export type DraftStartUndo = { draftId: string; prev: { outlineVersionId: string; draftDoc: ScriptDoc | null; draftId: string | null; draftStartedAt: string | null } };

export async function startScript(talkId: string): Promise<ActionResult<{ scriptId: string; undo?: DraftStartUndo }>> {
  const { user, sb } = await me();
  const found = await scriptFor(sb, user.id, talkId);
  const { finalV } = found;
  let script = found.script;
  if (!finalV) return { ok: false, code: "OUTLINE_NOT_FINAL", message: "Finalize your outline first. The script is written only from it." };
  if (!script) {
    const { data, error } = await sb.from("scripts").insert({ user_id: user.id, talk_id: talkId, outline_version_id: finalV.id }).select("id").single();
    if (data) { bump(); return { ok: true, data: { scriptId: data.id } }; }
    // One script per talk (unique index on talk_id). Another tab or a second click made it a moment ago: continue
    // with that script instead of failing or making a second one (ASTRA-22).
    if (error?.code !== "23505") return { ok: false, code: "SAVE_FAILED", message: /OUTLINE_NOT_FINAL/.test(error?.message ?? "") ? "Finalize your outline first." : "Could not start the script." };
    script = (await scriptFor(sb, user.id, talkId)).script;
    if (!script) return { ok: false, code: "SAVE_FAILED", message: "Could not start the script." };
  }
  if (script.outline_version_id !== finalV.id) {
    // A revised outline may reuse section IDs. Start a new draft and allowance scope even then.
    const draftId = randomUUID();
    const { data, error } = await sb.from("scripts").update({
      outline_version_id: finalV.id,
      draft_doc: skeletonFromOutline(finalV.doc as OutlineDoc),
      draft_id: draftId,
      draft_started_at: new Date().toISOString(),
    }).eq("id", script.id).eq("user_id", user.id).eq("outline_version_id", script.outline_version_id).select("id").maybeSingle();
    if (error || !data) return { ok: false, code: "SAVE_FAILED", message: "Could not start from the revised outline. Refresh and try again." };
    return { ok: true, data: { scriptId: script.id, undo: { draftId, prev: { outlineVersionId: script.outline_version_id, draftDoc: (script.draft_doc as ScriptDoc | null) ?? null, draftId: (script.draft_id as string | null) ?? null, draftStartedAt: (script.draft_started_at as string | null) ?? null } } } };
  }
  return { ok: true, data: { scriptId: script.id } };
}

// P2-M2: the first section of a fresh draft failed (no allowance, monthly limit, model error). Put back what "Draft
// again" replaced, so the member is looking at their finished script and any partly written earlier draft. Only
// while the row still holds the draft this request made (a second tab may have moved on) and nothing is written in it.
export async function undoDraftStart(scriptId: string, undo: DraftStartUndo): Promise<ActionResult> {
  const { user, sb } = await me();
  const { data: row } = await sb.from("scripts").select("draft_doc, draft_id").eq("id", scriptId).eq("user_id", user.id).maybeSingle();
  if (!row || row.draft_id !== undo.draftId) return { ok: true };
  if (draftProgress(row.draft_doc as ScriptDoc | null).written > 0) return { ok: true };
  const prev = undo.prev;
  const prevDoc = prev.draftDoc && Array.isArray((prev.draftDoc as ScriptDoc).sections) ? prev.draftDoc : null;
  const restoreDraft = { draft_doc: prevDoc, draft_id: prevDoc ? prev.draftId : null, draft_started_at: prevDoc ? prev.draftStartedAt : null };
  // The database refuses to point a script at an outline version that is no longer final (scripts_final_gate).
  const back = await sb.from("scripts").update({ outline_version_id: prev.outlineVersionId, ...restoreDraft }).eq("id", scriptId).eq("user_id", user.id).eq("draft_id", undo.draftId).select("id").maybeSingle();
  if (!back.error && back.data) { bump(); return { ok: true }; }
  // The earlier outline is gone from "final", so the script stays pointed at the current one. A partly written earlier
  // draft stays as it was; an empty one is left as the empty slot "Draft again" made, which the page does not show
  // in place of the saved version and which "Draft again" still starts from.
  if (prevDoc && draftProgress(prevDoc).written > 0) await sb.from("scripts").update(restoreDraft).eq("id", scriptId).eq("user_id", user.id).eq("draft_id", undo.draftId);
  bump();
  return { ok: true };
}

// P2-M2: "Discard this draft". Versions are untouched. Guarded on the draft id the member was looking at.
export async function discardDraft(scriptId: string, draftId: string): Promise<ActionResult> {
  const { user, sb } = await me();
  const { error } = await sb.from("scripts").update({ draft_doc: null, draft_id: null, draft_started_at: null }).eq("id", scriptId).eq("user_id", user.id).eq("draft_id", draftId);
  if (error) return { ok: false, code: "SAVE_FAILED", message: "Could not discard the draft." };
  bump();
  return { ok: true };
}

// Writes the next unwritten section; the client calls this repeatedly to "stream" section by section.
// notice: set when the content guidelines check could not run on the section just written (contract A2).
export async function writeNextSection(scriptId: string): Promise<ActionResult<{ doc: ScriptDoc; done: boolean; sectionId: string | null; versionId?: string; notice?: string | null }>> {
  const { user, sb } = await me();
  const { data: script } = await sb.from("scripts").select("*, outline_versions(doc, status), talks(measured_wpm)").eq("id", scriptId).eq("user_id", user.id).maybeSingle();
  if (!script) return { ok: false, code: "NOT_FOUND", message: "Script not found." };
  const ov = (script as any).outline_versions;
  if (ov?.status !== "final") return { ok: false, code: "OUTLINE_NOT_FINAL", message: "The outline is no longer final. Finalize it again before writing." };
  // Section targets follow the talk's current length and pace, not the ones the outline was made for.
  const outline = outlineForBudget(ov.doc as OutlineDoc, script.slot_minutes, effectiveWpm(script.talks?.measured_wpm, script.target_wpm));

  // The draft in progress is read from the script row, never from the browser, and saved after every section.
  let draft = (script.draft_doc as ScriptDoc | null) ?? null;
  let draftId = (script.draft_id as string | null) ?? null;
  if (!draft || !draftId || !draftMatchesOutline(draft, outline)) {
    draft = skeletonFromOutline(outline); draftId = randomUUID();
    const query = sb.from("scripts").update({ draft_doc: draft, draft_id: draftId, draft_started_at: new Date().toISOString() })
      .eq("id", scriptId).eq("user_id", user.id).eq("outline_version_id", script.outline_version_id);
    const { data, error } = await (script.draft_id ? query.eq("draft_id", script.draft_id) : query.is("draft_id", null)).select("id").maybeSingle();
    if (error || !data) return { ok: false, code: "SAVE_FAILED", message: "Could not start the draft. Nothing was used from your allowance." };
  }
  const next = nextEmptySection(draft);
  if (!next) return finishDraft(sb, user.id, script, draft, { id: draftId, revision: Number(script.draft_revision) }, null);

  const os = outline.sections.find((s) => s.id === next.id)!;
  const [{ data: profile }, { data: sample }, { data: brief }] = await Promise.all([
    sb.from("profiles").select("display_name, expertise_line, city, country_code").eq("user_id", user.id).maybeSingle(),
    sb.from("writing_samples").select("text").eq("user_id", user.id).order("created_at", { ascending: false }).limit(1).maybeSingle(),
    sb.from("idea_briefs").select("answers").eq("talk_id", script.talk_id).eq("is_draft", false).order("version", { ascending: false }).limit(1).maybeSingle(),
  ]);
  const voice = [sample?.text?.slice(0, 2000), brief ? renderBrief(brief.answers as Record<string, string>).slice(0, 2000) : ""].filter(Boolean).join("\n\n") || "none provided";
  const prior = draft.sections.filter((s) => s.text.trim()).map((s) => `[${s.title}]\n${s.text}`).join("\n\n") || "none yet";
  // One draft uses one "script draft" from the allowance: the draft id is the scope. The key makes a retry of
  // this section free, because the saved result is returned instead of a second model call.
  const r = await runActionForUser<{ text: string; word_count: number; covered_point_ids: string[]; uncovered: { id: string; why: string }[]; claims: string[] }>("script_section", {
    talkId: script.talk_id, outlineVersionId: script.outline_version_id, scriptId, idempotencyKey: sectionKey(draftId, next.id), allowanceScopeId: draftId, cacheResult: true,
    vars: { section_id: os.id, kind: os.kind, target_words: String(os.target_words), writing_sample: voice, outline_json: JSON.stringify(outline), prior_text: prior, profile: profileText(profile) },
  });
  if (!r.ok) return r;
  const o = r.result.output;
  // The database merges this one section into the current draft, which another tab may have moved on meanwhile.
  const { data: saved, error } = await sb.rpc("save_script_section", {
    p_script: scriptId, p_draft: draftId, p_section: next.id,
    p_patch: { text: o.text, covered_point_ids: o.covered_point_ids ?? [], uncovered: o.uncovered ?? [] },
  });
  if (error || !saved) return { ok: false, code: "SAVE_FAILED", message: "That section was written but could not be saved. Refresh to continue from the current draft." };
  const { doc: updated, revision } = saved as { doc: ScriptDoc; revision: number };
  const notice = complianceNotice(r.result);
  if (draftProgress(updated).done) return finishDraft(sb, user.id, script, updated, { id: draftId, revision }, next.id, notice);
  bump();
  return { ok: true, data: { doc: updated, done: false, sectionId: next.id, notice } };
}

// The exact draft a version is made from. The database refuses to finish it if anything changed since it was read.
type DraftRef = { id: string; revision: number };

// The last section is in: the draft becomes version 1 (or the next version) and the draft slot is cleared.
async function finishDraft(sb: Awaited<ReturnType<typeof supabaseServer>>, userId: string, script: any, doc: ScriptDoc, draft: DraftRef, sectionId: string | null, notice: string | null = null): ReturnType<typeof writeNextSection> {
  try {
    const version = await saveVersionInternal(sb, userId, script, doc, "llm", null, null, draft);
    bump();
    trackLater("script_drafted", userId, { sections: doc.sections.length, words: scriptWords(doc) });
    return { ok: true, data: { doc, done: true, sectionId, versionId: version.id, notice } };
  } catch {
    return { ok: false, code: "SAVE_FAILED", message: "Could not save the completed draft. Refresh to continue from the current draft." };
  }
}

async function saveVersionInternal(sb: Awaited<ReturnType<typeof supabaseServer>>, userId: string, script: any, doc: ScriptDoc, source: "llm" | "user", passKey: string | null, parent?: string | null, draft?: DraftRef) {
  const words = scriptWords(doc);
  const text = doc.sections.map((s) => s.text).join("\n\n");
  const cov = coverage(((script as any).outline_versions?.doc as OutlineDoc) ?? { sections: [] }, doc);
  const metrics = { word_count: words, est_seconds: estimateSeconds(words, effectiveWpm(script.talks?.measured_wpm, script.target_wpm)), coverage: { covered_point_ids: doc.sections.flatMap((s) => s.covered_point_ids), uncovered: doc.sections.flatMap((s) => s.uncovered), missing: cov.missing }, readability: readability(text), quirks: quirks(text) };
  if (draft) {
    const { data, error } = await sb.rpc("finish_script_draft", { p_script: script.id, p_draft: draft.id, p_revision: draft.revision, p_metrics: metrics });
    if (error || !data) throw new Error(error?.message ?? "Draft changed");
    return data as { id: string; version: number };
  }
  const { data: vnum } = await sb.rpc("next_script_version", { p_script: script.id });
  const { data, error } = await sb.from("script_versions").insert({ user_id: userId, script_id: script.id, version: Number(vnum ?? 1), doc, source, pass_key: passKey, parent_version_id: parent ?? null, ...metrics, created_by: userId }).select("id, version").single();
  if (error) throw new Error(error.message);
  await sb.rpc("log_activity", { p_kind: "script_section", p_talk: script.talk_id });
  return data as { id: string; version: number };
}

// The version an edit, a restore or a pass starts from is the one on the member's screen, named by the browser and
// checked here against the script and its owner (ASTRA-7, ASTRA-1). It is never "whatever is latest": a member who
// opened version 1 from history and edited it must get version 1's text with their edit, with version 1 as parent.
async function baseVersion(sb: Awaited<ReturnType<typeof supabaseServer>>, userId: string, scriptId: string, versionId: string | null | undefined) {
  if (!versionId) return null;
  const { data } = await sb.from("script_versions").select("id, doc, word_count").eq("id", versionId).eq("script_id", scriptId).eq("user_id", userId).maybeSingle();
  return (data as { id: string; doc: ScriptDoc; word_count: number } | null) ?? null;
}

export async function saveScriptEdit(scriptId: string, doc: ScriptDoc, baseVersionId: string): Promise<ActionResult<{ versionId: string; version: number }>> {
  const { user, sb } = await me();
  const { data: script } = await sb.from("scripts").select("*, outline_versions(doc), talks(measured_wpm)").eq("id", scriptId).eq("user_id", user.id).maybeSingle();
  if (!script) return { ok: false, code: "NOT_FOUND", message: "Script not found." };
  const base = await baseVersion(sb, user.id, scriptId, baseVersionId);
  if (!base) return { ok: false, code: "NOT_FOUND", message: "The version you were editing is not here. Refresh and try again; your text is still on this page." };
  if (JSON.stringify(base.doc) === JSON.stringify(doc)) return { ok: true, data: { versionId: base.id, version: 0 } };
  try { const v = await saveVersionInternal(sb, user.id, script, doc, "user", null, base.id); bump(); return { ok: true, data: { versionId: v.id, version: v.version } }; }
  catch { return { ok: false, code: "SAVE_FAILED", message: "Could not save the edit." }; }
}

export async function restoreVersion(scriptId: string, versionId: string): Promise<ActionResult<{ versionId: string; version: number }>> {
  const { user, sb } = await me();
  const [{ data: script }, v] = await Promise.all([sb.from("scripts").select("*, outline_versions(doc), talks(measured_wpm)").eq("id", scriptId).eq("user_id", user.id).maybeSingle(), baseVersion(sb, user.id, scriptId, versionId)]);
  if (!script || !v) return { ok: false, code: "NOT_FOUND", message: "Version not found." };
  try { const nv = await saveVersionInternal(sb, user.id, script, v.doc, "user", "restore", v.id); bump(); return { ok: true, data: { versionId: nv.id, version: nv.version } }; } catch { return { ok: false, code: "SAVE_FAILED", message: "Could not restore." }; }
}

// --- Editing passes (F2.5): a new version with a diff; the member accepts or keeps the previous ---------------------
// The pass runs on the version on screen (baseVersionId), which is also the retry identity: the same pass on the same
// version with the same settings returns the saved result, and a pass on the new version is a new one.
export async function runPass(scriptId: string, passKey: string, baseVersionId: string, percent?: number): Promise<ActionResult<{ versionId: string; version: number; notes: string[]; removed: string[]; changed: string[]; notice: string | null }>> {
  const { user, sb } = await me();
  const { data: script } = await sb.from("scripts").select("*, outline_versions(doc), talks(measured_wpm)").eq("id", scriptId).eq("user_id", user.id).maybeSingle();
  if (!script) return { ok: false, code: "NOT_FOUND", message: "Script not found." };
  const base = await baseVersion(sb, user.id, scriptId, baseVersionId);
  if (!base) return { ok: false, code: "NOT_FOUND", message: "That version is not here. Refresh and run the pass again." };
  const doc = base.doc;
  const [{ data: brief }, { data: sample }] = await Promise.all([
    sb.from("idea_briefs").select("answers").eq("talk_id", script.talk_id).eq("is_draft", false).order("version", { ascending: false }).limit(1).maybeSingle(),
    sb.from("writing_samples").select("text").eq("user_id", user.id).order("created_at", { ascending: false }).limit(1).maybeSingle(),
  ]);
  const wpm = effectiveWpm(script.talks?.measured_wpm, script.target_wpm);
  const pct = passKey === "cut_to_time" ? (percent ?? cutPercent(base.word_count, script.slot_minutes, wpm)) : 0;
  const r = await runActionForUser<{ sections: { id: string; text: string }[]; notes: string[]; removed: string[] }>("editing_pass", {
    talkId: script.talk_id, scriptId, idempotencyKey: `editing:${scriptId}:${passKey}:${base.id}:${script.slot_minutes}:${wpm}:${pct}`,
    vars: { pass_key: passKey, percent: String(pct), sections_json: JSON.stringify(doc.sections.map((s) => ({ id: s.id, kind: s.kind, title: s.title, text: s.text }))), voice_material: [brief ? renderBrief(brief.answers as Record<string, string>) : "", sample?.text ?? ""].filter(Boolean).join("\n\n").slice(0, 6000) || "none", word_budget: String(wordBudget(script.slot_minutes, wpm).target) },
  });
  if (!r.ok) return r;
  const patch = new Map(r.result.output.sections.map((s) => [s.id, s.text]));
  const nd: ScriptDoc = { sections: doc.sections.map((s) => patch.has(s.id) ? { ...s, text: patch.get(s.id)! } : s) };
  try {
    const v = await saveVersionInternal(sb, user.id, script, nd, "llm", passKey, base.id);
    bump();
    return { ok: true, data: { versionId: v.id, version: v.version, notes: r.result.output.notes ?? [], removed: r.result.output.removed ?? [], changed: Array.from(patch.keys()), notice: complianceNotice(r.result) } };
  } catch { return { ok: false, code: "SAVE_FAILED", message: "The pass ran but could not be saved. Run it again; you were charged once." }; }
}

// --- Script rubric (7.4) and lock (F2.10) --------------------------------------------------------------------
export async function scoreScript(versionId: string): Promise<ActionResult<ScriptRubric>> {
  const { user, sb } = await me();
  const { data: v } = await sb.from("script_versions").select("*, scripts!script_versions_script_id_fkey(talk_id, slot_minutes, target_wpm, talks(measured_wpm))").eq("id", versionId).eq("user_id", user.id).maybeSingle();
  if (!v) return { ok: false, code: "NOT_FOUND", message: "Version not found." };
  const s = (v as any).scripts;
  const wpm = effectiveWpm(s.talks?.measured_wpm, s.target_wpm);
  const requestedAt = new Date().toISOString();
  const r = await runActionForUser<ScriptRubric>("script_rubric", { talkId: s.talk_id, idempotencyKey: `rubric:${versionId}:${s.slot_minutes}:${wpm}`, vars: { slot_minutes: String(s.slot_minutes), target_wpm: String(wpm), word_count: String(v.word_count), script_json: JSON.stringify((v.doc as ScriptDoc).sections.map((x) => ({ id: x.id, title: x.title, text: x.text }))) } });
  if (!r.ok) return r;
  const { data: saved, error } = await sb.rpc("save_script_rubric", { p_version: versionId, p_rubric: r.result.output, p_slot: s.slot_minutes, p_wpm: wpm, p_requested_at: requestedAt });
  if (error || !saved) return { ok: false, code: "SAVE_FAILED", message: "The score was calculated but could not be saved." };
  // The database keeps only a complete rubric: criteria 1 to 11, each scored once (ASTRA-23). Anything else would
  // let the editor and the lock gate read the same score differently.
  if (saved === "invalid_rubric") return { ok: false, code: "INVALID_RUBRIC", message: "The score came back incomplete. Score it again." };
  if (saved === "settings_changed") return { ok: false, code: "SETTINGS_CHANGED", message: "The talk length or pace changed while this was being scored. Score it again." };
  if (saved === "invalid_rubric") return { ok: false, code: "INVALID_RUBRIC", message: "The rubric score was incomplete and could not be saved. Score it again." };
  if (saved === "superseded") return { ok: false, code: "SUPERSEDED", message: "A newer score was saved while this one was running. Refresh to view it." };
  if (saved !== "saved") return { ok: false, code: "SAVE_FAILED", message: "The score was calculated but could not be saved." };
  bump();
  return { ok: true, data: r.result.output };
}

export async function lockScript(versionId: string, overrideReason?: string): Promise<ActionResult> {
  const { user, sb } = await me();
  const { error } = await sb.rpc("lock_script", { p_version: versionId, p_override: overrideReason?.trim() || null });
  if (error) { const code = error.message.split(":")[0].trim(); return { ok: false, code, message: code === "SCRIPT_NOT_SCORED" ? "Score the script first." : code === "SCRIPT_SCORE_OUTDATED" ? "The talk length or pace changed after this score. Score the script again, then lock it." : code.startsWith("SCRIPT_NEEDS_WORK") ? "Below Level 3 on a locking criterion. Fix it, or write why you are locking anyway (20 characters at least)." : "Could not lock." }; }
  trackLater("script_locked", user.id, { with_override: !!overrideReason?.trim() });
  bump();
  return { ok: true };
}
export async function unlockScript(scriptId: string, reason: string): Promise<ActionResult> {
  const { sb } = await me();
  const { error } = await sb.rpc("unlock_script", { p_script: scriptId, p_reason: reason });
  if (error) return { ok: false, code: error.message.split(":")[0].trim(), message: /REASON_REQUIRED/.test(error.message) ? "Say in a few words why." : "Could not unlock." };
  bump();
  return { ok: true };
}
export async function setScriptDeadline(scriptId: string, date: string | null): Promise<ActionResult> {
  const { user, sb } = await me();
  const { error } = await sb.from("scripts").update({ organizer_script_deadline: date || null }).eq("id", scriptId).eq("user_id", user.id);
  if (error) return { ok: false, code: "SAVE_FAILED", message: "Could not save." };
  bump();
  return { ok: true };
}

// --- Fact-check Flagger (F2.8) -------------------------------------------------------------------------
// The new claim list replaces the old one in one database step (replace_factcheck_claims, ASTRA-24): a claim that is
// still there keeps its id, status, source and note; a claim that is gone is removed only if it was never reviewed;
// a section the model named that is not in this version is stored as none. If the step fails, nothing has changed.
export async function runFactcheck(versionId: string): Promise<ActionResult<{ count: number; notice: string | null }>> {
  const { user, sb } = await me();
  const { data: v } = await sb.from("script_versions").select("doc, scripts!script_versions_script_id_fkey(talk_id)").eq("id", versionId).eq("user_id", user.id).maybeSingle();
  if (!v) return { ok: false, code: "NOT_FOUND", message: "Version not found." };
  const r = await runActionForUser<{ claims: { text: string; section_id: string; type: string; risk: string; fact_checker_asks: string; r5_flag: boolean; overclaim_flag: boolean }[]; note: string }>("factcheck", { talkId: (v as any).scripts.talk_id, idempotencyKey: `factcheck:${versionId}`, vars: { script_json: JSON.stringify((v.doc as ScriptDoc).sections.map((s) => ({ id: s.id, text: s.text }))) } });
  if (!r.ok) return r;
  const claims = (r.result.output.claims ?? []).map((c) => ({ text: c.text, section_id: c.section_id ?? null, type: c.type ?? null, risk: c.risk ?? null, note: c.fact_checker_asks ?? null, r5_flag: !!c.r5_flag, overclaim_flag: !!c.overclaim_flag }));
  const { data: count, error } = await sb.rpc("replace_factcheck_claims", { p_version: versionId, p_claims: claims });
  if (error) return { ok: false, code: "SAVE_FAILED", message: "Could not save the new fact-check. Your claims and your review decisions are unchanged. Try again; you were charged once." };
  bump();
  return { ok: true, data: { count: Number(count ?? claims.length), notice: complianceNotice(r.result) } };
}
export async function updateClaim(claimId: string, patch: { status?: string; source_url?: string | null; note?: string | null }): Promise<ActionResult> {
  const { user, sb } = await me();
  const { error } = await sb.from("claims").update(patch).eq("id", claimId).eq("user_id", user.id);
  if (error) return { ok: false, code: "SAVE_FAILED", message: "Could not save." };
  bump();
  return { ok: true };
}

export async function jargonReport(text: string) { return { readability: readability(text), jargon: jargon(text), quirks: quirks(text) }; }
