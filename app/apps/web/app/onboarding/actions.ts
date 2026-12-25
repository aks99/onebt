"use server";
import { STORAGE_LIMIT_MESSAGE } from "@/lib/pipeline/limits";
import { trackLater } from "@/lib/analytics/server";
import { redirect } from "next/navigation";
import { revalidatePath } from "next/cache";
import { currentUser, supabaseServer } from "@/lib/supabase/server";
import { PATH_CHANGE_MESSAGE } from "@/lib/onboarding/steps";
import { postOnboardingLanding } from "@/lib/onboarding/landing";
import { validateExistingApplication, validateThreeQuestions, statusForOutcome, type ExistingApplication, type OnboardingPath, type ThreeQuestions } from "@/lib/onboarding/validate";
import { OFFICIAL_LINK_ERROR, normalizeOfficialUrl } from "@/lib/amplify/rules";
import type { ActionResult } from "@/app/(app)/find/idea-lab/actions";

// Onboarding (5.4): pick a path, three questions, idea spark, pick one and see matches, expectation screen.

async function me() {
  const user = await currentUser();
  if (!user) throw new Error("NOT_AUTHENTICATED");
  return { user, sb: await supabaseServer() };
}

// Plan limits, in the words of the upgrade notice (gateFor shows it for TRIAL_LIMIT).
const APPLICATION_LIMIT = { ok: false as const, code: "TRIAL_LIMIT", message: "Your free plan includes one application record. Become a member to log more." };
const EVENT_LIMIT = { ok: false as const, code: "TRIAL_LIMIT", message: "Your trial covers three events. Become a member to save more." };

// S1.1 + S1.2 in one write: the Talk Record with its path, and the three profile answers.
export async function startTalk(path: OnboardingPath, q: ThreeQuestions): Promise<ActionResult<{ talkId: string }>> {
  const errors = validateThreeQuestions(path, q);
  if (Object.keys(errors).length) return { ok: false, code: "INVALID", message: Object.values(errors)[0], detail: errors };
  const { user, sb } = await me();
  const { data: savedProfile, error: pe } = await sb.from("profiles").update({
    expertise_line: q.expertise.trim(), city: q.city.trim(), country_code: q.countryCode,
    target_talk_month: q.targetMonth ? `${q.targetMonth}-01` : null,
  }).eq("user_id", user.id).select("user_id").maybeSingle();
  if (pe || !savedProfile) return { ok: false, code: "SAVE_FAILED", message: "Could not save your answers. Try again." };
  // Until onboarding is finished, calling it again with another path moves the talk to that path. Only the fields of
  // the chosen path are sent, so an answer typed for a path the member left cannot ride along.
  const { data: talkId, error } = await sb.rpc("start_onboarding_talk", {
    p_path: path, p_slot: path === "invited" ? q.slotMinutes ?? null : null, p_event_date: path === "invited" ? q.eventDate ?? null : null,
    p_event_name: path === "invited" ? q.eventName ?? null : null, p_url: path === "published" && q.publishedUrl ? normalizeOfficialUrl(q.publishedUrl) : null,
  });
  // The profile answers above were already saved. Only the starting point could not move.
  if (error && /PATH_CHANGE_NOT_ALLOWED/.test(error.message ?? "")) return { ok: false, code: "PATH_CHANGE_NOT_ALLOWED", message: PATH_CHANGE_MESSAGE };
  // validateThreeQuestions applies the same rule, so this is the database having the last word. It names the field.
  if (error && /OFFICIAL_LINK_REQUIRED/.test(error.message ?? "")) return { ok: false, code: "OFFICIAL_LINK_REQUIRED", message: OFFICIAL_LINK_ERROR, detail: { publishedUrl: OFFICIAL_LINK_ERROR } };
  if (error || !talkId) return { ok: false, code: "SAVE_FAILED", message: "Could not create your Talk Record. Try again." };
  // start_onboarding_talk returns the talk the member already has and ignores the link. When the published link was
  // edited, set_publication is the only way to change it (A1-L1).
  if (path === "published" && q.publishedUrl) {
    const url = normalizeOfficialUrl(q.publishedUrl);
    const { data: existing } = await sb.from("talks").select("published_url").eq("id", String(talkId)).eq("user_id", user.id).maybeSingle();
    if (existing && existing.published_url !== url) {
      const { error: pubError } = await sb.rpc("set_publication", { p_talk: String(talkId), p_state: "published", p_url: url });
      if (pubError && /OFFICIAL_LINK_REQUIRED/.test(pubError.message ?? "")) return { ok: false, code: "OFFICIAL_LINK_REQUIRED", message: OFFICIAL_LINK_ERROR, detail: { publishedUrl: OFFICIAL_LINK_ERROR } };
      if (pubError) return { ok: false, code: "SAVE_FAILED", message: "Could not save your link. Try again." };
    }
  }
  revalidatePath("/onboarding");
  trackLater("profile_saved", user.id, { path });
  return { ok: true, data: { talkId: String(talkId) } };
}

// S1.4 "Already applied somewhere?": logs an application the member sent outside the app. It never counts
// toward the 100-ready-applications promise (that needs a ready application sent through the app).
export async function logExistingApplication(talkId: string, a: ExistingApplication): Promise<ActionResult<{ id: string }>> {
  const errors = validateExistingApplication(a);
  if (Object.keys(errors).length) return { ok: false, code: "INVALID", message: Object.values(errors)[0], detail: errors };
  const { user, sb } = await me();
  // The free plan includes one application record. Asked first, as Track does, so the member sees the plan limit and
  // not a "try again" that can never work.
  const { data: appAllowed } = await sb.rpc("trial_limit_check", { p_user: user.id, p_kind: "application" });
  if (appAllowed === false) return APPLICATION_LIMIT;
  if (a.eventId) {
    const { data: allowed } = await sb.rpc("trial_limit_check", { p_user: user.id, p_kind: "track_event" });
    if (allowed === false) return EVENT_LIMIT;
  }
  const status = statusForOutcome(a.outcome);
  const { data, error } = await sb.from("applications").insert({
    user_id: user.id, talk_id: talkId, event_id: a.eventId ?? null, event_name_manual: a.eventId ? null : a.eventName.trim(),
    status, applied_at: a.appliedAt, follow_up_at: a.followUpAt || null,
    outcome: a.outcome === "accepted" || a.outcome === "declined" ? a.outcome : null, event_date: a.eventDate || null,
    cycle_year: Number(a.appliedAt.slice(0, 4)),
  }).select("id").single();
  // The database checks the same limits again (another tab may have used the last one in the meantime).
  if (error && /SPARK_APPLICATION_LIMIT/.test(error.message ?? "")) return APPLICATION_LIMIT;
  if (error && /TRIAL_EVENT_LIMIT|SPARK_EVENT_LIMIT/.test(error.message ?? "")) return EVENT_LIMIT;
  if (error && /MEMBER_ROW_LIMIT/.test(error.message ?? "")) return { ok: false, code: "MEMBER_ROW_LIMIT", message: STORAGE_LIMIT_MESSAGE };
  if (error || !data) return { ok: false, code: "SAVE_FAILED", message: /one_per_cycle/.test(error?.message ?? "") ? "You already logged an application to this event for that year." : "Could not log it. Try again." };
  await sb.rpc("log_activity", { p_kind: "application_logged", p_talk: talkId });
  revalidatePath("/onboarding"); revalidatePath("/today"); revalidatePath("/journey");
  return { ok: true, data: { id: data.id } };
}

// Track an event from the match list (creates a planned application record).
export async function trackEvent(talkId: string, eventId: string): Promise<ActionResult> {
  const { user, sb } = await me();
  const { data: allowed } = await sb.rpc("trial_limit_check", { p_user: user.id, p_kind: "track_event" });
  if (allowed === false) return EVENT_LIMIT;
  const { error } = await sb.from("target_list").upsert({ user_id: user.id, event_id: eventId, talk_id: talkId }, { onConflict: "user_id,event_id" });
  if (error) return { ok: false, code: "SAVE_FAILED", message: /50/.test(error.message) ? "Your Saved events list holds 50 events. Remove one first." : "Could not save it. Try again." };
  revalidatePath("/onboarding"); revalidatePath("/today");
  return { ok: true };
}

// S1.5 Expectation screen, acknowledged once per account.
export async function acknowledgeExpectations(): Promise<ActionResult> {
  const { user, sb } = await me();
  const { data, error } = await sb.from("profiles").update({ expectation_acknowledged_at: new Date().toISOString() }).eq("user_id", user.id).select("user_id").maybeSingle();
  if (error || !data) return { ok: false, code: "SAVE_FAILED", message: "Could not save your acknowledgement. Please try again." };
  trackLater("onboarding_completed", user.id);
  redirect(postOnboardingLanding(user.created_at));
}
