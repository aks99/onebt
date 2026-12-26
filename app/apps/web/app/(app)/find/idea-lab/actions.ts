"use server";
import { trackLater } from "@/lib/analytics/server";
import { createHash } from "node:crypto";
import { revalidatePath } from "next/cache";
import { currentUser, supabaseServer } from "@/lib/supabase/server";
import { attemptToken, complianceNotice, generationId, replacingAttempt, runActionForUser, profileText } from "@/lib/ai/server";
import { friendlyDatabaseError } from "@/lib/errors/friendly";
import { INTERVIEW_PROMPTS, renderDossier, validateAnswer, type Answers } from "@/lib/find/interview";
import { IDEA_FIELD_MAX_CHARS, lockCheck, rubricScores, type Scorecard } from "@/lib/find/ideaRules";
import { ideaFieldKey } from "@/lib/workspace/fieldKeys";
import { recordFieldVersion } from "@/lib/workspace/fields";
import { TEMPLATES, wordCount } from "@/lib/workspace/sentences";

// Idea Lab server actions (6.1). Every AI call goes through runActionForUser, so plan, allowance, fair use,
// credits and the linter apply. Rows are written with RLS on as the member.

export type ActionResult<T = undefined> = { ok: true; data?: T } | { ok: false; code: string; message: string; detail?: unknown };

const EDITABLE = ["title_working", "throughline", "belief_challenged", "antagonist", "evidence_notes", "audience_action", "why_this_speaker"] as const;
type EditableField = typeof EDITABLE[number];

async function me() {
  const user = await currentUser();
  if (!user) throw new Error("NOT_AUTHENTICATED");
  return { user, sb: await supabaseServer() };
}

async function dossierFor(sb: Awaited<ReturnType<typeof supabaseServer>>, userId: string, talkId: string) {
  const { data } = await sb.from("idea_dossiers").select("*").eq("talk_id", talkId).eq("user_id", userId).order("updated_at", { ascending: false }).limit(1).maybeSingle();
  if (data) return data;
  const { data: created, error } = await sb.from("idea_dossiers").insert({ user_id: userId, talk_id: talkId, answers: {} }).select("*").single();
  if (error) throw new Error(error.message);
  return created;
}

// F1.1.1: one answer at a time, autosaved. Optimistic concurrency via updated_at prevents concurrent tabs
// from silently erasing each other's answers to other prompts.
const CONFLICT_MSG = "Another tab just updated this. Please try saving again.";

export async function saveInterviewAnswer(talkId: string, key: string, text: string): Promise<ActionResult<{ complete: boolean }>> {
  const { user, sb } = await me();
  if (!INTERVIEW_PROMPTS.some((p) => p.key === key)) return { ok: false, code: "BAD_KEY", message: "Unknown prompt." };
  const clean = text.slice(0, 4000);
  for (let attempt = 0; attempt < 3; attempt++) {
    const d = await dossierFor(sb, user.id, talkId);
    const answers = { ...((d.answers as Answers) ?? {}), [key]: clean };
    const { data: updated, error } = await sb.from("idea_dossiers").update({ answers }).eq("id", d.id).eq("user_id", user.id).eq("updated_at", d.updated_at).select("id").maybeSingle();
    if (error) return { ok: false, code: "SAVE_FAILED", message: "Could not save. Your text is still in the box; try again." };
    if (updated) {
      const problem = validateAnswer(key, text);
      return { ok: true, data: { complete: problem === null } };
    }
  }
  return { ok: false, code: "CONFLICT", message: CONFLICT_MSG };
}

export async function savePastedMaterial(talkId: string, text: string): Promise<ActionResult> {
  const { user, sb } = await me();
  const d = await dossierFor(sb, user.id, talkId);
  const { error } = await sb.from("idea_dossiers").update({ pasted_material: text.slice(0, 20000) }).eq("id", d.id);
  if (error) return { ok: false, code: "SAVE_FAILED", message: "Could not save. Try again." };
  return { ok: true };
}

interface GeneratedIdea { title_working: string; throughline: string; belief_challenged: string; antagonist: string; evidence_base: string; audience_action: string; why_this_speaker: string; talk_type: string; risk_notes: string }

// F1.1.2 + F1.1.3: one batch of five ideas, each scored. The batch is one idea_batch allowance; each
// scorecard counts toward the scorecards fair-use cap (Appendix C, 1 Nov 2026). A scorecard that fails
// leaves the idea unscored and the member can rescore it.
// The attempt is the batch this one would follow (ASTRA-11): if the ideas are generated but cannot be saved, a retry
// sees the same latest batch, gets the saved result back and is not charged again; once the batch is saved, the next
// click is a new batch.
export async function generateIdeas(talkId: string, steer?: string): Promise<ActionResult<{ batchId: string; count: number; flags: number; notice: string | null }>> {
  const { user, sb } = await me();
  const [{ data: profile }, d, { data: latest, error: latestError }] = await Promise.all([
    sb.from("profiles").select("display_name, expertise_line, city, country_code, segment").eq("user_id", user.id).maybeSingle(),
    dossierFor(sb, user.id, talkId),
    sb.from("ideas").select("batch_id").eq("user_id", user.id).eq("talk_id", talkId).not("batch_id", "is", null).order("created_at", { ascending: false }).limit(1).maybeSingle(),
  ]);
  if (latestError) return { ok: false, code: "TRY_AGAIN", message: "We could not check your earlier ideas. Nothing was sent or charged. Try again." };
  const dossier = renderDossier((d.answers as Answers) ?? {}, d.pasted_material);
  const steerText = steer?.trim() || "none";
  const attemptId = attemptToken([latest?.batch_id]);
  const batchId = deterministicBatchId(JSON.stringify([user.id, talkId, d.id, dossier, steerText, profileText(profile), profile?.segment ?? "other", attemptId]));
  const { data: priorBatch } = await sb.from("ideas").select("id").eq("user_id", user.id).eq("batch_id", batchId);
  if (priorBatch?.length) return { ok: true, data: { batchId, count: priorBatch.length, flags: 0, notice: null } };
  const { data: batchAllowed } = await sb.rpc("trial_limit_check", { p_user: user.id, p_kind: "idea_batch" });
  if (batchAllowed === false) return { ok: false, code: "TRIAL_LIMIT", message: "Your Spark plan includes one idea batch. Become a member to make more." };
  const gen = await runActionForUser<{ ideas: GeneratedIdea[] }>("idea_generator", {
    talkId, dossierId: d.id, attempt: attemptId, idempotencyKey: `idea-batch:${batchId}`,
    vars: { profile: profileText(profile), dossier, steer: steerText, segment: profile?.segment ?? "other" },
  });
  if (!gen.ok) return gen;
  const rows = gen.result.output.ideas.slice(0, 5).map((i, batch_position) => ({
    user_id: user.id, talk_id: talkId, dossier_id: d.id, batch_id: batchId, status: "candidate", source: "llm",
    batch_position,
    title_working: i.title_working, throughline: clampWords(i.throughline, 15), belief_challenged: i.belief_challenged, antagonist: i.antagonist,
    evidence_notes: i.evidence_base, audience_action: i.audience_action, why_this_speaker: i.why_this_speaker, talk_type: i.talk_type, risk_notes: i.risk_notes,
  }));
  const { data: inserted, error } = await sb.from("ideas").insert(rows).select("id");
  if (error || !inserted) return { ok: false, code: "SAVE_FAILED", message: error ? friendlyDatabaseError(error, "The ideas were generated but could not be saved. Try again; you were charged once.") : "The ideas were generated but could not be saved. Try again; you were charged once." };
  await sb.rpc("log_activity", { p_kind: "idea_batch", p_talk: talkId });
  await Promise.all(inserted.map((r) => scoreIdeaInternal(r.id).catch(() => null)));
  revalidatePath("/find/idea-lab"); revalidatePath("/today"); revalidatePath("/onboarding");
  return { ok: true, data: { batchId, count: inserted.length, flags: gen.result.flags.length, notice: complianceNotice(gen.result) } };
}

function deterministicBatchId(value: string) {
  const h = createHash("sha256").update(value).digest("hex").slice(0, 32);
  return `${h.slice(0, 8)}-${h.slice(8, 12)}-5${h.slice(13, 16)}-a${h.slice(17, 20)}-${h.slice(20)}`;
}

function clampWords(s: string, n: number) {
  const words = (s ?? "").trim().split(/\s+/);
  return words.length <= n ? (s ?? "").trim() : words.slice(0, n).join(" ");
}

function ideaJson(i: Record<string, unknown>) {
  const pick = ["title_working", "throughline", "belief_challenged", "antagonist", "evidence_notes", "audience_action", "why_this_speaker", "talk_type"];
  return JSON.stringify(Object.fromEntries(pick.map((k) => [k, i[k] ?? ""])));
}

// The score is for the row as it was read here, at its revision. The database stores it only while the idea is still
// at that revision, so a score for old wording is never attached to newer wording (A2-M1). The revision is also part
// of the retry identity: a score for edited text is a new generation, never the saved score of the old text.
async function scoreIdeaInternal(ideaId: string): Promise<ActionResult<Scorecard>> {
  const { user, sb } = await me();
  const { data: idea } = await sb.from("ideas").select("*").eq("id", ideaId).eq("user_id", user.id).maybeSingle();
  if (!idea) return { ok: false, code: "NOT_FOUND", message: "That idea is not here." };
  const revision = Number(idea.revision ?? 1);
  const r = await runActionForUser<Scorecard>("idea_scorecard", { talkId: idea.talk_id, idempotencyKey: `scorecard:${idea.id}:${revision}`, vars: { idea_json: ideaJson(idea) } });
  if (!r.ok) return r;
  const score: Record<string, unknown> = { ...r.result.output, flags: r.result.flags, scored_at: new Date().toISOString() };
  const { data: saved, error } = await sb.rpc("save_idea_score", { p_idea: ideaId, p_revision: revision, p_score: score });
  if (error) return { ok: false, code: "SAVE_FAILED", message: "The score was calculated but could not be saved." };
  if (saved === "changed") return { ok: false, code: "IDEA_CHANGED", message: "You edited this idea while it was being scored, so that score was not saved. Score it again to get one for the new wording." };
  if (saved !== "saved") return { ok: false, code: "SAVE_FAILED", message: "The score was calculated but could not be saved." };
  const { error: activityError } = await sb.rpc("log_activity", { p_kind: "idea_scored", p_talk: idea.talk_id });
  if (activityError) return { ok: false, code: "SAVE_FAILED", message: "The score was saved, but activity could not be recorded." };
  return { ok: true, data: r.result.output };
}

export async function rescoreIdea(ideaId: string) {
  const r = await scoreIdeaInternal(ideaId);
  revalidatePath(`/find/idea-lab/${ideaId}`); revalidatePath("/find/idea-lab");
  return r;
}

// F1.1.8 Idea Expansion. The attempt is the expansion this one would follow: a retry after a failed save gets the
// saved result back; once an expansion is saved, "Expand again" is a new one.
export async function expandIdea(ideaId: string): Promise<ActionResult<{ notice: string | null }>> {
  const { user, sb } = await me();
  const { data: idea } = await sb.from("ideas").select("*").eq("id", ideaId).eq("user_id", user.id).maybeSingle();
  if (!idea) return { ok: false, code: "NOT_FOUND", message: "That idea is not here." };
  const [{ data: profile }, { data: d }, { data: latest, error: latestError }] = await Promise.all([
    sb.from("profiles").select("display_name, expertise_line, city, country_code, segment").eq("user_id", user.id).maybeSingle(),
    idea.dossier_id ? sb.from("idea_dossiers").select("answers, pasted_material").eq("id", idea.dossier_id).maybeSingle() : Promise.resolve({ data: null }),
    sb.from("idea_expansions").select("id").eq("idea_id", ideaId).eq("user_id", user.id).order("created_at", { ascending: false }).limit(1).maybeSingle(),
  ]);
  if (latestError) return { ok: false, code: "TRY_AGAIN", message: "We could not check your earlier expansion. Nothing was sent or charged. Try again." };
  const r = await runActionForUser<{ thesis: string; why_it_matters: string; key_points: string[]; story_candidates: unknown[]; evidence_to_find: string[]; contrast: unknown }>("idea_expansion", {
    talkId: idea.talk_id, attempt: attemptToken([latest?.id]), idempotencyKey: `idea-expansion:${idea.id}`,
    vars: { idea_json: ideaJson(idea), dossier: d ? renderDossier((d.answers as Answers) ?? {}, d.pasted_material) : "none provided", profile: profileText(profile) },
  });
  if (!r.ok) return r;
  const o = r.result.output;
  const { error } = await sb.from("idea_expansions").insert({ user_id: user.id, idea_id: ideaId, thesis: o.thesis, why_it_matters: o.why_it_matters, key_points: o.key_points, story_candidates: o.story_candidates, evidence_to_find: o.evidence_to_find, contrast: o.contrast, source: "llm" });
  if (error) return { ok: false, code: "SAVE_FAILED", message: "Generated but not saved. Try again; you were charged once." };
  revalidatePath(`/find/idea-lab/${ideaId}`);
  return { ok: true, data: { notice: complianceNotice(r.result) } };
}

// F1.1.5 Throughline Builder: returns options; the member picks or edits. Nothing is written until they do.
// The options are shown, not saved, so the attempt is the set of options on screen (`replaces`, the generation id
// returned with it): a retry of the same request gets the saved options back, and asking again is a new set.
export async function refineThroughline(ideaId: string, steer: string, replaces?: string): Promise<ActionResult<{ recommended: string; alternatives: string[]; generation: string; notice: string | null }>> {
  const { user, sb } = await me();
  const { data: idea } = await sb.from("ideas").select("*").eq("id", ideaId).eq("user_id", user.id).maybeSingle();
  if (!idea) return { ok: false, code: "NOT_FOUND", message: "That idea is not here." };
  const r = await runActionForUser<{ recommended: string; alternatives: string[] }>("throughline_refine", {
    talkId: idea.talk_id, attempt: replacingAttempt(replaces), idempotencyKey: `throughline:${idea.id}`, vars: { throughline: idea.throughline ?? "", idea_json: ideaJson(idea), steer: steer?.trim() || "none" },
  });
  if (!r.ok) return r;
  return { ok: true, data: { recommended: clampWords(r.result.output.recommended, 15), alternatives: r.result.output.alternatives.map((a) => clampWords(a, 15)), generation: generationId(r.result, replaces), notice: complianceNotice(r.result) } };
}

// Your words: track per-field provenance inside score.field_sources without flipping row-level source,
// so untouched AI fields keep showing as ai_draft. (ideas has no dedicated field_sources column.)
// `source` says where the text came from: "user" for words the member typed, "llm" for an AI suggestion they
// accepted as it stands (the throughline builder's "Use"). An accepted suggestion is never recorded as the member's
// own words (Codex audit, finding 47). Any other value counts as the member's words.
// An idea that has not been scored keeps a score object without a `scores` list after an edit; every reader of
// the scorecard goes through rubricScores (lib/find/ideaRules), which treats that as "not scored" (finding 5).
export async function updateIdeaField(ideaId: string, field: EditableField, value: string, source: "user" | "llm" = "user"): Promise<ActionResult<{ unscored: boolean }>> {
  const { user, sb } = await me();
  if (!EDITABLE.includes(field)) return { ok: false, code: "BAD_FIELD", message: "That field cannot be edited." };
  if (typeof value !== "string") return { ok: false, code: "BAD_INPUT", message: "Enter text for this field." };
  const v = field === "throughline" ? value.trim() : value;
  const wordLimit = TEMPLATES.hook.maxWords;
  if (field === "throughline" && wordCount(v) > wordLimit) {
    return { ok: false, code: "TOO_LONG", message: `Your idea sentence can be ${wordLimit} words at most. Shorten it and save again.` };
  }
  if (field !== "throughline" && v.length > IDEA_FIELD_MAX_CHARS) {
    return { ok: false, code: "TOO_LONG", message: `This field can be ${IDEA_FIELD_MAX_CHARS.toLocaleString("en-US")} characters at most. Shorten it and save again.` };
  }
  const fieldSource = source === "llm" ? "llm" : "user";
  for (let attempt = 0; attempt < 3; attempt++) {
    const { data: current } = await sb.from("ideas").select("*").eq("id", ideaId).eq("user_id", user.id).maybeSingle();
    if (!current) return { ok: false, code: "NOT_FOUND", message: "That idea is not here." };
    const row = current as Record<string, unknown>;
    const prevScore = row.score && typeof row.score === "object" && !Array.isArray(row.score) ? (row.score as Record<string, unknown>) : {};
    const prevFieldSources = prevScore.field_sources && typeof prevScore.field_sources === "object" && !Array.isArray(prevScore.field_sources) ? (prevScore.field_sources as Record<string, string>) : {};
    const nextScore = { ...prevScore, field_sources: { ...prevFieldSources, [field]: fieldSource } };
    const { data: updated, error } = await sb.from("ideas").update({ [field]: v, score: nextScore }).eq("id", ideaId).eq("user_id", user.id).eq("updated_at", current.updated_at).select("id").maybeSingle();
    if (error) return { ok: false, code: "SAVE_FAILED", message: "Could not save that edit." };
    if (updated) {
      revalidatePath(`/find/idea-lab/${ideaId}`); revalidatePath("/find/idea-lab");
      if (field === "throughline") await recordThroughlineVersions(sb, user.id, ideaId, row, prevFieldSources, v, fieldSource);
      // The database drops the assessment when scored text changes and keeps only who wrote each field (A2-M1).
      return rubricScores(prevScore).length > 0 && String(row[field] ?? "") !== v ? { ok: true, data: { unscored: true } } : { ok: true };
    }
  }
  return { ok: false, code: "CONFLICT", message: CONFLICT_MSG };
}

// Previous versions of the idea sentence (plan 4.4). Each idea has its own list, so one candidate's sentence is never put
// back into another. Runs after the save and never fails it.
async function recordThroughlineVersions(sb: Awaited<ReturnType<typeof supabaseServer>>, userId: string, ideaId: string, row: Record<string, unknown>, prevSources: Record<string, string>, value: string, source: "user" | "llm") {
  try {
    const talkId = row.talk_id;
    if (typeof talkId !== "string" || !talkId || row.status === "archived") return;
    const fieldKey = ideaFieldKey(ideaId);
    // The first edit must not lose the sentence it replaces. It keeps its own source.
    const old = typeof row.throughline === "string" ? row.throughline : "";
    if (old.trim() && old !== value) {
      const was = prevSources.throughline ?? (row.source === "user" ? "user" : "llm");
      await recordFieldVersion(sb, { userId, talkId, fieldKey, value: old, source: was === "user" ? "member" : "system" });
    }
    await recordFieldVersion(sb, { userId, talkId, fieldKey, value, source: source === "user" ? "member" : "system" });
  } catch { /* the save already happened */ }
}

// F1.1.9 Idea Lock. The database function is the authority; lockCheck gives the same answer early.
export async function lockIdea(ideaId: string, overrideReason?: string): Promise<ActionResult> {
  const { user, sb } = await me();
  const { data: idea } = await sb.from("ideas").select("score, talk_id").eq("id", ideaId).eq("user_id", user.id).maybeSingle();
  if (!idea) return { ok: false, code: "NOT_FOUND", message: "That idea is not here." };
  const early = lockCheck(idea.score as Scorecard | null, overrideReason);
  if (!early.ok) return { ok: false, code: early.code, message: early.message, detail: "criteria" in early ? early.criteria : undefined };
  const { error } = await sb.rpc("lock_idea", { p_idea: ideaId, p_override_reason: overrideReason?.trim() || null });
  if (error) {
    const code = error.message.split(":")[0].trim();
    const messages: Record<string, string> = {
      TRIAL_LIMIT: "Your trial covers one locked idea. Become a member to lock more.",
      ANOTHER_IDEA_LOCKED: "Another idea is locked on this talk. Unlock it first.",
      IDEA_GATE_FAILED: "This cannot be locked yet: fix Idea, not topic and Arguable first.",
    };
    return { ok: false, code, message: messages[code] ?? "Could not lock the idea. Try again." };
  }
  revalidatePath("/find/idea-lab"); revalidatePath(`/find/idea-lab/${ideaId}`); revalidatePath("/today"); revalidatePath("/journey");
  trackLater("idea_locked", user.id, { with_override: !!overrideReason?.trim() });
  return { ok: true };
}

export async function unlockIdea(talkId: string, reason: string): Promise<ActionResult> {
  const { sb } = await me();
  const { error } = await sb.rpc("unlock_idea", { p_talk: talkId, p_reason: reason });
  if (error) return { ok: false, code: error.message.split(":")[0].trim(), message: error.message.startsWith("REASON_REQUIRED") ? "Say in a few words why, so your record stays honest." : "Could not unlock. Try again." };
  revalidatePath("/find/idea-lab"); revalidatePath("/today"); revalidatePath("/journey");
  return { ok: true };
}

export async function archiveIdea(ideaId: string): Promise<ActionResult> {
  const { user, sb } = await me();
  const { error } = await sb.rpc("archive_idea", { p_idea: ideaId });
  if (error) return { ok: false, code: "SAVE_FAILED", message: "Could not archive." };
  revalidatePath("/find/idea-lab");
  return { ok: true };
}

// S1.4 "Pick this" during onboarding: marks the preferred candidate without locking (talks.idea_id stays null).
export async function pickIdea(ideaId: string): Promise<ActionResult> {
  const { user, sb } = await me();
  const { data: idea } = await sb.from("ideas").select("talk_id, title_working").eq("id", ideaId).eq("user_id", user.id).maybeSingle();
  if (!idea) return { ok: false, code: "NOT_FOUND", message: "That idea is not here." };
  const { data: picked, error } = await sb.from("talks").update({ title: idea.title_working })
    .eq("id", idea.talk_id).eq("user_id", user.id).is("idea_id", null).select("id").maybeSingle();
  if (error) return { ok: false, code: "SAVE_FAILED", message: "Could not save your pick." };
  if (!picked) return { ok: false, code: "ANOTHER_IDEA_LOCKED", message: "This talk already has a locked idea." };
  return { ok: true };
}
