"use server";
import { trackLater } from "@/lib/analytics/server";
import { randomUUID } from "node:crypto";
import { revalidatePath } from "next/cache";
import { currentUser, supabaseServer } from "@/lib/supabase/server";
import { supabaseAdmin } from "@/lib/supabase/admin";
import { runActionForUser, profileText } from "@/lib/ai/server";
import { PRODUCT_NAME } from "@/lib/product";
import { authorship, canMove, feedbackRequestDraft, followUpDraft, readinessPassed, researchComplete, type PipelineStatus, type Readiness } from "@/lib/pipeline/rules";
import { fieldsForEvent, normalizePackFields, prefill, sourceFor, type PitchFields } from "@/lib/pipeline/formMapper";
import { renderDossier, type Answers } from "@/lib/find/interview";
import type { ActionResult } from "@/app/(app)/find/idea-lab/actions";

// Application Pipeline actions (6.3). The product never submits anything and never contacts an organizer:
// there is no network call to any organizer domain anywhere in this file.

async function me() {
  const user = await currentUser();
  if (!user) throw new Error("NOT_AUTHENTICATED");
  return { user, sb: await supabaseServer() };
}
function bump(id?: string) { revalidatePath("/find/applications"); if (id) revalidatePath(`/find/applications/${id}`); revalidatePath("/today"); revalidatePath("/journey"); }

async function loadApp(sb: Awaited<ReturnType<typeof supabaseServer>>, userId: string, id: string) {
  const { data } = await sb.from("applications").select("*, events:tracked_catalogue_events(*)").eq("id", id).eq("user_id", userId).maybeSingle();
  return data as any | null;
}

const CONFLICT_MSG = "Another tab just updated this application. Please try saving again.";

async function resolveEventAiPolicy(app: any): Promise<string> {
  if (app?.events?.ai_policy != null) return String(app.events.ai_policy);
  if (!app?.event_id) return "unknown";
  // tracked_catalogue_events masks ai_policy for expired-trial members; read only the policy after RLS ownership check.
  const { data } = await supabaseAdmin().from("events").select("ai_policy").eq("id", app.event_id).eq("curator_verified", true).maybeSingle();
  return data?.ai_policy ? String(data.ai_policy) : "unknown";
}

export async function saveResearch(appId: string, answers: Record<string, string>): Promise<ActionResult<{ complete: boolean }>> {
  const { user, sb } = await me();
  const patch = Object.fromEntries(Object.entries(answers).map(([k, v]) => [k, String(v ?? "").slice(0, 2000)]));
  for (let attempt = 0; attempt < 3; attempt++) {
    const { data: current } = await sb.from("applications").select("research_answers, updated_at").eq("id", appId).eq("user_id", user.id).maybeSingle();
    if (!current) return { ok: false, code: "NOT_FOUND", message: "That application is not here." };
    const merged = { ...((current.research_answers as Record<string, string> | null) ?? {}), ...patch };
    const { data: updated, error } = await sb.from("applications").update({ research_answers: merged }).eq("id", appId).eq("user_id", user.id).eq("updated_at", current.updated_at).select("id").maybeSingle();
    if (error) return { ok: false, code: "SAVE_FAILED", message: "Could not save your research notes." };
    if (updated) {
      bump(appId);
      return { ok: true, data: { complete: researchComplete(merged) } };
    }
  }
  return { ok: false, code: "CONFLICT", message: CONFLICT_MSG };
}

// Pre-fill the organizer's fields from the live Pitch Pack (F1.3.2). Only fills fields that are still empty.
// When the organizer prohibits AI, only copy member-authored pack fields (field_sources[src] === "user").
export async function prefillFromPack(appId: string): Promise<ActionResult<{ filled: number }>> {
  const { user, sb } = await me();
  for (let attempt = 0; attempt < 3; attempt++) {
    const app = await loadApp(sb, user.id, appId);
    if (!app) return { ok: false, code: "NOT_FOUND", message: "That application is not here." };
    const [{ data: pack }, aiPolicy] = await Promise.all([
      sb.from("pitch_packs").select("fields, field_sources").eq("talk_id", app.talk_id).order("version", { ascending: false }).limit(1).maybeSingle(),
      resolveEventAiPolicy(app),
    ]);
    if (!pack) return { ok: false, code: "NO_PACK", message: "Build your Pitch Pack first (about 8 minutes)." };
    const aiProhibited = aiPolicy === "prohibited";
    const packSources = (pack.field_sources as Record<string, string> | null) ?? {};
    const fields = fieldsForEvent(app.events?.form_fields);
    const pre = prefill(fields, normalizePackFields(pack.fields as PitchFields));
    const answers = { ...(app.answers as Record<string, string>) }, sources = { ...(app.answer_sources as Record<string, string>) }, originals = { ...(app.ai_originals as Record<string, string>) };
    let filled = 0;
    for (const f of fields) {
      if ((answers[f.key] ?? "").trim() || !pre.answers[f.key]) continue;
      const src = sourceFor(f);
      const isUserAuthored = src === "links" || packSources[src] === "user";
      if (aiProhibited && !isUserAuthored) continue;
      answers[f.key] = pre.answers[f.key];
      if (isUserAuthored) {
        sources[f.key] = "user";
      } else {
        sources[f.key] = "llm";
        originals[f.key] = pre.answers[f.key];
      }
      filled++;
    }
    if (aiProhibited && filled === 0) {
      return { ok: false, code: "AI_PROHIBITED_BY_ORGANIZER", message: "This organizer asks for applications written without AI. Only your own edited Pitch Pack fields can be copied." };
    }
    const a = authorship(answers, sources, originals);
    const status: PipelineStatus = app.status === "planned" || app.status === "researching" ? (filled > 0 ? "drafting" : app.status) : app.status;
    const { data: updated, error } = await sb.from("applications").update({ answers, answer_sources: sources, ai_originals: originals, authorship: a, status }).eq("id", appId).eq("user_id", user.id).eq("updated_at", app.updated_at).select("id").maybeSingle();
    if (error) return { ok: false, code: "SAVE_FAILED", message: /DRAFT_LIMIT/.test(error.message) ? "Finish or park one of your 5 drafts first." : "Could not save." };
    if (updated) {
      bump(appId);
      return { ok: true, data: { filled } };
    }
  }
  return { ok: false, code: "CONFLICT", message: CONFLICT_MSG };
}

// The member edits an answer: their words. Authorship is recomputed on every save with optimistic concurrency.
export async function saveAnswer(appId: string, key: string, text: string): Promise<ActionResult<{ yourWords: number }>> {
  const { user, sb } = await me();
  const clean = text.slice(0, 20000);
  for (let attempt = 0; attempt < 3; attempt++) {
    const app = await loadApp(sb, user.id, appId);
    if (!app) return { ok: false, code: "NOT_FOUND", message: "That application is not here." };
    const answers = { ...(app.answers as Record<string, string>), [key]: clean };
    const sources = { ...(app.answer_sources as Record<string, string>) };
    const originals = (app.ai_originals as Record<string, string>) ?? {};
    if (!originals[key]) sources[key] = "user";                     // typed from scratch
    else sources[key] = clean.trim() === originals[key].trim() ? "llm" : "ai_assisted";
    const a = authorship(answers, Object.fromEntries(Object.entries(sources).map(([k, v]) => [k, v === "ai_assisted" ? "llm" : v])), originals);
    const status: PipelineStatus = app.status === "planned" || app.status === "researching" ? "drafting" : app.status === "ready" ? "drafting" : app.status;   // an edit after Ready re-opens the draft
    const { data: updated, error } = await sb.from("applications").update({ answers, answer_sources: sources, authorship: a, status }).eq("id", appId).eq("user_id", user.id).eq("updated_at", app.updated_at).select("id").maybeSingle();
    if (error) return { ok: false, code: "SAVE_FAILED", message: /DRAFT_LIMIT/.test(error.message) ? "Finish or park one of your 5 drafts first." : "Could not save." };
    if (updated) {
      bump(appId);
      return { ok: true, data: { yourWords: a.your_words_pct } };
    }
  }
  return { ok: false, code: "CONFLICT", message: CONFLICT_MSG };
}

// F1.3.3 per-event personalization: gates (research complete, organizer AI policy, allowance) are applied in
// runAiAction from database facts. The result is a diff the member accepts field by field.
export async function personalize(appId: string, attempt?: string): Promise<ActionResult<{ variantId: string; fields: { key: string; text: string }[]; what_changed: string[]; cautions: string[] }>> {
  const { user, sb } = await me();
  const app = await loadApp(sb, user.id, appId);
  if (!app) return { ok: false, code: "NOT_FOUND", message: "That application is not here." };
  const [{ data: pack }, { data: profile }] = await Promise.all([
    sb.from("pitch_packs").select("id, fields").eq("talk_id", app.talk_id).order("version", { ascending: false }).limit(1).maybeSingle(),
    sb.from("profiles").select("display_name, expertise_line, city, region, country_code, hometown, alma_mater, places_lived").eq("user_id", user.id).maybeSingle(),
  ]);
  if (!pack) return { ok: false, code: "NO_PACK", message: "Build your Pitch Pack first." };
  const ev = app.events ?? {};
  const fields = fieldsForEvent(ev.form_fields);
  const eventJson = JSON.stringify({ name: ev.name, city: ev.city, region: ev.region, country: ev.country_code, theme: ev.theme, theme_history: ev.theme_history, talk_length_target: ev.talk_length_target, local_connection_required: ev.local_connection_required, criteria_in_their_words: ev.criteria_snippet, event_date: ev.event_date });
  const profileLines = [profileText(profile), profile?.hometown ? `Hometown: ${profile.hometown}` : "", profile?.alma_mater ? `Alma mater: ${profile.alma_mater}` : "", profile?.places_lived?.length ? `Places lived: ${profile.places_lived.join(", ")}` : ""].filter(Boolean).join("\n");
  const r = await runActionForUser<{ fields: { key: string; text: string }[]; what_changed: string[]; cautions: string[]; theme_phrases_used: string[] }>("personalization", {
    talkId: app.talk_id, applicationId: appId, attempt, idempotencyKey: `personalization:${appId}:${attempt ?? randomUUID()}`,
    vars: { pitch_pack: JSON.stringify(normalizePackFields(pack.fields as PitchFields)), event_json: eventJson, form_fields: JSON.stringify(fields.map((f) => ({ key: f.key, label: f.label, limit: f.limit, limit_type: f.limit_type }))), profile: profileLines },
  });
  if (!r.ok) return r;
  const o = r.result.output;
  const { data: v, error } = await sb.from("pitch_variants").insert({ user_id: user.id, pitch_pack_id: pack.id, event_id: app.event_id, fields: Object.fromEntries(o.fields.map((f) => [f.key, f.text])), what_changed: o.what_changed, cautions: o.cautions, theme_phrases_used: o.theme_phrases_used }).select("id").single();
  if (error || !v) return { ok: false, code: "SAVE_FAILED", message: "Personalized but not saved. Try again." };
  const { error: applyError } = await sb.from("applications").update({ pitch_variant_id: v.id }).eq("id", appId).eq("user_id", user.id);
  if (applyError) return { ok: false, code: "SAVE_FAILED", message: "Personalized, but the application could not be updated." };
  bump(appId);
  return { ok: true, data: { variantId: v.id, fields: o.fields, what_changed: o.what_changed, cautions: o.cautions } };
}

// Accept one personalized field: it replaces the answer as an AI draft (source llm, original updated).
export async function acceptVariantField(appId: string, key: string, text: string): Promise<ActionResult> {
  const { user, sb } = await me();
  for (let attempt = 0; attempt < 3; attempt++) {
    const app = await loadApp(sb, user.id, appId);
    if (!app) return { ok: false, code: "NOT_FOUND", message: "That application is not here." };
    const answers = { ...(app.answers as Record<string, string>), [key]: text };
    const sources = { ...(app.answer_sources as Record<string, string>), [key]: "llm" };
    const originals = { ...(app.ai_originals as Record<string, string>), [key]: text };
    const a = authorship(answers, sources, originals);
    const { data: updated, error } = await sb.from("applications").update({ answers, answer_sources: sources, ai_originals: originals, authorship: a, status: ["planned", "researching"].includes(app.status) ? "drafting" : app.status }).eq("id", appId).eq("user_id", user.id).eq("updated_at", app.updated_at).select("id").maybeSingle();
    if (error) return { ok: false, code: "SAVE_FAILED", message: /DRAFT_LIMIT/.test(error.message) ? "Finish or park one of your 5 drafts first." : "Could not save." };
    if (updated) {
      bump(appId);
      return { ok: true };
    }
  }
  return { ok: false, code: "CONFLICT", message: CONFLICT_MSG };
}

const DISMISSED_KEY = "__dismissed";

// "Keep mine" on one personalized suggestion: remember the dismissal on the saved personalization, so the
// suggestion stays hidden on the next visit instead of coming back until the application is sent.
// Uses optimistic jsonb equality on fields (pitch_variants has no updated_at column) with bounded retry.
export async function dismissVariantField(appId: string, key: string): Promise<ActionResult> {
  const { user, sb } = await me();
  if (typeof key !== "string" || !key || key.length > 80 || key === DISMISSED_KEY) return { ok: false, code: "INVALID", message: "That suggestion is not here." };
  const app = await loadApp(sb, user.id, appId);
  if (!app) return { ok: false, code: "NOT_FOUND", message: "That application is not here." };
  if (!app.pitch_variant_id) return { ok: true };
  for (let attempt = 0; attempt < 3; attempt++) {
    const { data: pv } = await sb.from("pitch_variants").select("fields").eq("id", app.pitch_variant_id).eq("user_id", user.id).maybeSingle();
    if (!pv) return { ok: true };
    const rawFields = (pv.fields ?? {}) as Record<string, unknown>;
    const prev = Array.isArray(rawFields[DISMISSED_KEY]) ? (rawFields[DISMISSED_KEY] as unknown[]).filter((k): k is string => typeof k === "string") : [];
    if (prev.includes(key)) return { ok: true };
    const fields = { ...rawFields, [DISMISSED_KEY]: [...prev, key] };
    const serialized = JSON.stringify(rawFields);
    let q = sb.from("pitch_variants").update({ fields }).eq("id", app.pitch_variant_id).eq("user_id", user.id);
    if (serialized.length <= 6000) q = q.eq("fields", serialized);
    const { data: updated, error } = await q.select("id").maybeSingle();
    if (error) return { ok: false, code: "SAVE_FAILED", message: "Could not save that choice." };
    if (updated) {
      bump(appId);
      return { ok: true };
    }
  }
  return { ok: false, code: "CONFLICT", message: CONFLICT_MSG };
}

// F1.3.4 Readiness Review (Haiku scores; rewrites are offered, never applied silently).
export async function checkReadiness(appId: string): Promise<ActionResult<Readiness & { passed: boolean; reason: string }>> {
  const { user, sb } = await me();
  // Read before the event itself, so a change between the two reads makes the save refuse the result.
  const { data: context, error: contextError } = await supabaseAdmin().rpc("application_readiness_context", { p_application: appId, p_user: user.id });
  if (contextError) return { ok: false, code: "CHECK_FAILED", message: "Could not read this event's requirements. Try again." };
  const app = await loadApp(sb, user.id, appId);
  if (!app) return { ok: false, code: "NOT_FOUND", message: "That application is not here." };
  const [{ data: profile }, { data: dossier }] = await Promise.all([
    sb.from("profiles").select("display_name, expertise_line, city, country_code").eq("user_id", user.id).maybeSingle(),
    sb.from("idea_dossiers").select("answers, pasted_material").eq("talk_id", app.talk_id).order("updated_at", { ascending: false }).limit(1).maybeSingle(),
  ]);
  const ev = app.events ?? {};
  const fields = fieldsForEvent(ev.form_fields);
  const answers = app.answers ?? {};
  const r = await runActionForUser<Readiness>("readiness_review", {
    talkId: app.talk_id, applicationId: appId, idempotencyKey: `readiness:${appId}`,
    vars: { event_name: ev.name ?? app.event_name_manual ?? "the event", event_theme: ev.theme ?? "not announced", form_fields: fields.map((f) => `${f.key} (${f.label}${f.limit ? `, ${f.limit} ${f.limit_type}` : ""})`).join("; "),
      talk_length: ev.talk_length_target ?? "not stated", local_required: ev.local_connection_required == null ? "unknown" : String(ev.local_connection_required),
      answers_json: JSON.stringify(answers), profile: profileText(profile), dossier: dossier ? renderDossier((dossier.answers as Answers) ?? {}, dossier.pasted_material).slice(0, 6000) : "none" },
  });
  if (!r.ok) return r;
  const out = r.result.output;
  const verdict = readinessPassed(out);
  const { data: saved, error } = await supabaseAdmin().rpc("save_application_readiness", {
    p_application: appId, p_user: user.id, p_answers: answers, p_context: context, p_readiness: out, p_passed: verdict.ok, p_checked_at: new Date().toISOString(),
  });
  if (error) return { ok: false, code: "SAVE_FAILED", message: "Readiness was checked but could not be saved." };
  if (!saved) return { ok: false, code: "ANSWERS_CHANGED", message: "Your draft or the event's requirements changed during the check. Run Readiness Review again." };
  bump(appId);
  return { ok: true, data: { ...out, passed: verdict.ok, reason: verdict.reason } };
}

export async function moveStatus(appId: string, to: PipelineStatus, extra?: { appliedAt?: string; confirmed?: boolean }): Promise<ActionResult<{ confirm?: string }>> {
  const { user, sb } = await me();
  const app = await loadApp(sb, user.id, appId);
  if (!app) return { ok: false, code: "NOT_FOUND", message: "That application is not here." };
  const { count, error: countError } = await sb.from("applications").select("id", { count: "exact", head: true }).eq("user_id", user.id).in("status", ["drafting", "ready"]).neq("id", appId);
  if (countError) return { ok: false, code: "CHECK_FAILED", message: "Could not check your active draft limit." };
  const verdict = canMove(app.status, to, { activeDrafts: count ?? 0, readinessPassed: !!app.readiness_passed, isThisActive: ["drafting", "ready"].includes(app.status) });
  if (!verdict.ok) return { ok: false, code: "MOVE_REFUSED", message: verdict.reason ?? "That move is not allowed." };
  if (verdict.confirm && !extra?.confirmed) return { ok: true, data: { confirm: verdict.confirm } };
  const { data: moved, error } = to === "applied"
    ? await sb.rpc("mark_application_applied", { p_application: appId, p_expected_status: app.status, p_applied_at: extra?.appliedAt ?? null })
    : await sb.from("applications").update({ status: to }).eq("id", appId).eq("user_id", user.id).select("id").maybeSingle();
  if (error || !moved) return { ok: false, code: "MOVE_FAILED", message: error && /DRAFT_LIMIT/.test(error.message) ? "Finish or park one of your 5 drafts first." : error && /NOT_READY/.test(error.message) ? "Ready needs a passed Readiness Review." : "Could not move it." };
  if (to === "ready") trackLater("application_ready", user.id);
  if (to === "applied") trackLater("application_sent", user.id, { counts_toward_100: !!moved.counts_toward_100 });
  bump(appId);
  return { ok: true, data: {} };
}

function addDays(iso: string, n: number) { const d = new Date(iso + "T00:00:00Z"); d.setUTCDate(d.getUTCDate() + n); return d.toISOString().slice(0, 10); }

export async function updateDates(appId: string, patch: { appliedAt?: string | null; followUpAt?: string | null; decisionDate?: string | null; noEnquiries?: boolean; eventDate?: string | null; notes?: string }): Promise<ActionResult> {
  const { user, sb } = await me();
  const row: Record<string, unknown> = {};
  if (patch.appliedAt !== undefined) row.applied_at = patch.appliedAt || null;
  if (patch.followUpAt !== undefined) row.follow_up_at = patch.followUpAt || null;
  if (patch.decisionDate !== undefined) row.decision_date = patch.decisionDate || null;
  if (patch.noEnquiries !== undefined) row.no_enquiries = patch.noEnquiries;
  if (patch.eventDate !== undefined) row.event_date = patch.eventDate || null;
  if (patch.notes !== undefined) row.notes = patch.notes.slice(0, 5000);
  const { data, error } = await sb.from("applications").update(row).eq("id", appId).eq("user_id", user.id).select("id").maybeSingle();
  if (error) return { ok: false, code: "SAVE_FAILED", message: "Could not save." };
  if (!data) return { ok: false, code: "NOT_FOUND", message: "That application is not here." };
  bump(appId);
  return { ok: true };
}

// F1.3.7: the draft is a template (a status enquiry, never a second pitch); the database decides if it is allowed.
export async function draftFollowUp(appId: string): Promise<ActionResult<{ subject: string; body: string }>> {
  const { user, sb } = await me();
  const [{ data: allowed }, app, { data: profile }] = await Promise.all([sb.rpc("follow_up_allowed", { p_app: appId }), loadApp(sb, user.id, appId), sb.from("profiles").select("display_name").eq("user_id", user.id).maybeSingle()]);
  if (!app) return { ok: false, code: "NOT_FOUND", message: "That application is not here." };
  if (allowed !== "OK") return { ok: false, code: String(allowed), message: ({ NOT_APPLIED: "Follow-ups start once the application is sent.", ALREADY_SENT: "One follow-up per application. You have sent it.", ORGANIZER_SAYS_NO: "This organizer asked applicants not to enquire.", BEFORE_DECISION_DATE: "The organizer gave a decision date. Wait for it.", NO_PUBLIC_FORM: "Follow-ups are only for applications made through a public form.", TOO_EARLY: "Give them two weeks." } as Record<string, string>)[String(allowed)] ?? "Not now." };
  const draft = followUpDraft({ memberName: profile?.display_name ?? user.email ?? "", eventName: app.events?.name ?? app.event_name_manual ?? "the event", appliedAt: app.applied_at, oneSentence: (app.answers as Record<string, string>)?.one_sentence ?? null });
  const { error } = await sb.from("applications").update({ follow_up_draft: `${draft.subject}\n\n${draft.body}` }).eq("id", appId);
  if (error) return { ok: false, code: "SAVE_FAILED", message: "Could not save the follow-up draft." };
  return { ok: true, data: draft };
}

export async function markFollowUpSent(appId: string): Promise<ActionResult> {
  const { user, sb } = await me();
  const { data: allowed, error: gateError } = await sb.rpc("follow_up_allowed", { p_app: appId });
  if (gateError) return { ok: false, code: "CHECK_FAILED", message: "Could not check whether a follow-up is allowed." };
  if (allowed !== "OK") return { ok: false, code: String(allowed), message: "A follow-up is not allowed for this application right now." };
  const { data, error } = await sb.from("applications").update({ follow_up_sent_at: new Date().toISOString(), status: "applied" }).eq("id", appId).eq("user_id", user.id).in("status", ["applied", "follow_up_due"]).select("id").maybeSingle();
  if (error || !data) return { ok: false, code: "SAVE_FAILED", message: "Could not record it." };
  bump(appId);
  return { ok: true };
}

// F1.3.9 outcome logging. Acceptance captures the event date; a decline offers the feedback request draft.
export async function logOutcome(appId: string, outcome: "accepted" | "declined" | "withdrawn", date: string, reason: string, eventDate?: string | null, reapply?: boolean, timezoneOffset?: number): Promise<ActionResult<{ feedbackDraft?: { subject: string; body: string } }>> {
  const { user, sb } = await me();
  const app = await loadApp(sb, user.id, appId);
  if (!app) return { ok: false, code: "NOT_FOUND", message: "That application is not here." };
  const transition = canMove(app.status, outcome, { activeDrafts: 0, readinessPassed: !!app.readiness_passed, isThisActive: false });
  if (!transition.ok) return { ok: false, code: "OUTCOME_REFUSED", message: transition.reason ?? "Log an outcome after the application is sent." };
  const offset = typeof timezoneOffset === "number" && Number.isFinite(timezoneOffset) ? timezoneOffset : 0;
  const localToday = new Date(Date.now() - offset * 60_000).toISOString().slice(0, 10);
  const patch: Record<string, unknown> = { status: outcome, outcome, outcome_at: date || localToday, outcome_reason: reason?.slice(0, 1000) || null };
  if (outcome === "accepted" && eventDate) patch.event_date = eventDate;
  if (outcome === "declined") { patch.rejection_reason = reason?.slice(0, 1000) || null; if (reapply) { const d = app.events?.application_deadline ?? app.applied_at; patch.reapply_at = d ? addDays(d, 365 - 30) : null; } }
  const { data, error } = await sb.from("applications").update(patch).eq("id", appId).eq("user_id", user.id).select("id").maybeSingle();
  if (error || !data) return { ok: false, code: "SAVE_FAILED", message: "Could not log the outcome." };
  trackLater("outcome_logged", user.id, { outcome });
  bump(appId);
  if (outcome === "declined") {
    const { data: profile } = await sb.from("profiles").select("display_name").eq("user_id", user.id).maybeSingle();
    return { ok: true, data: { feedbackDraft: feedbackRequestDraft({ memberName: profile?.display_name ?? "", eventName: app.events?.name ?? app.event_name_manual ?? "the event" }) } };
  }
  return { ok: true, data: {} };
}

export async function markFeedbackRequested(appId: string): Promise<ActionResult> {
  const { user, sb } = await me();
  const { error } = await sb.from("applications").update({ feedback_requested_at: new Date().toISOString() }).eq("id", appId).eq("user_id", user.id);
  if (error) return { ok: false, code: "SAVE_FAILED", message: "Could not record that feedback was requested." };
  return { ok: true };
}

export async function authorshipNoteFor(appId: string): Promise<ActionResult<{ note: string }>> {
  const { user, sb } = await me();
  const app = await loadApp(sb, user.id, appId);
  if (!app) return { ok: false, code: "NOT_FOUND", message: "That application is not here." };
  const a = app.authorship?.your_words_pct != null ? app.authorship : authorship(app.answers ?? {}, app.answer_sources ?? {}, app.ai_originals ?? {});
  const { authorshipNote } = await import("@/lib/pipeline/rules");
  return { ok: true, data: { note: authorshipNote(a, PRODUCT_NAME) } };
}

export async function archiveApplication(appId: string): Promise<ActionResult> {
  const { user, sb } = await me();
  const { data, error } = await sb.from("applications").update({ status: "withdrawn", outcome: "withdrawn" }).eq("id", appId).eq("user_id", user.id).in("status", ["planned", "researching", "drafting", "ready"]).select("id").maybeSingle();
  if (error) return { ok: false, code: "SAVE_FAILED", message: "Could not park it." };
  if (!data) return { ok: false, code: "NOT_FOUND", message: "That application could not be parked. It may already be sent or missing." };
  bump(appId);
  return { ok: true };
}
