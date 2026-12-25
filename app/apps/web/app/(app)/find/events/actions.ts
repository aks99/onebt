"use server";
import { trackLater } from "@/lib/analytics/server";
import { revalidatePath } from "next/cache";
import { currentUser, supabaseServer } from "@/lib/supabase/server";
import { currentTalk } from "@/lib/talks";
import type { ActionResult } from "@/app/(app)/find/idea-lab/actions";
import { STORAGE_LIMIT_MESSAGE } from "@/lib/pipeline/limits";
import { splitApplications } from "@/lib/pipeline/cycle";
import { TALK_TRY_AGAIN, isTalkLoadError } from "@/lib/pipeline/talkLoad";

// Event Finder member actions (6.2): save to targets, track (creates a planned application), watch, report.
// The database enforces the 50-target cap, the trial's three events and own-row access.

async function me() {
  const user = await currentUser();
  if (!user) throw new Error("NOT_AUTHENTICATED");
  return { user, sb: await supabaseServer() };
}
function bump() { revalidatePath("/find/events"); revalidatePath("/find/targets"); revalidatePath("/today"); revalidatePath("/journey"); }

// The trial covers three different events. An event already on the member's Targets list or board
// is one of those three, so saving it again or starting its application is always allowed (the
// database triggers apply the same rule).
async function trialAllows(sb: Awaited<ReturnType<typeof supabaseServer>>, userId: string, eventId: string) {
  const { data } = await sb.rpc("trial_limit_check", { p_user: userId, p_kind: "track_event" });
  if (data !== false) return true;
  const [{ data: t }, { data: a }] = await Promise.all([
    sb.from("target_list").select("event_id").eq("user_id", userId).eq("event_id", eventId).limit(1),
    sb.from("applications").select("id").eq("user_id", userId).eq("event_id", eventId).limit(1),
  ]);
  return (t?.length ?? 0) > 0 || (a?.length ?? 0) > 0;
}

// currentTalk throws when the read fails: say so, and save nothing that would lose its link to the talk.
async function talkFor(userId: string): Promise<{ talk: Awaited<ReturnType<typeof currentTalk>> } | { retry: typeof TALK_TRY_AGAIN }> {
  try { return { talk: await currentTalk(userId) }; } catch (e) { if (isTalkLoadError(e)) return { retry: TALK_TRY_AGAIN }; throw e; }
}

export async function saveTarget(eventId: string, priority = 2, note = ""): Promise<ActionResult> {
  const { user, sb } = await me();
  const loaded = await talkFor(user.id);
  if ("retry" in loaded) return loaded.retry;
  const talk = loaded.talk;
  if (!(await trialAllows(sb, user.id, eventId))) return { ok: false, code: "TRIAL_LIMIT", message: "Your trial covers three events. Become a member to save more." };
  const { error } = await sb.from("target_list").upsert({ user_id: user.id, event_id: eventId, talk_id: talk?.id ?? null, priority, note: note || null }, { onConflict: "user_id,event_id" });
  if (error) return { ok: false, code: "SAVE_FAILED", message: /TARGET_LIMIT/.test(error.message) ? "Your Saved events list holds 50 events. Remove one first." : /TRIAL_EVENT_LIMIT/.test(error.message) ? "The free trial covers up to three different events. Remove one before adding another." : "Could not save. Try again." };
  bump();
  return { ok: true };
}

export async function removeTarget(eventId: string): Promise<ActionResult> {
  const { user, sb } = await me();
  const { error } = await sb.from("target_list").delete().eq("user_id", user.id).eq("event_id", eventId);
  if (error) return { ok: false, code: "SAVE_FAILED", message: "Could not remove this event from your Saved events." };
  bump();
  return { ok: true };
}

export async function updateTarget(eventId: string, patch: { priority?: number; note?: string }): Promise<ActionResult> {
  const { user, sb } = await me();
  const { error } = await sb.from("target_list").update({ ...(patch.priority ? { priority: patch.priority } : {}), ...(patch.note !== undefined ? { note: patch.note || null } : {}) }).eq("user_id", user.id).eq("event_id", eventId);
  if (error) return { ok: false, code: "SAVE_FAILED", message: "Could not save." };
  bump();
  return { ok: true };
}

// Track = a planned application record (F1.2.5). One per event per cycle.
export async function trackEvent(eventId: string): Promise<ActionResult<{ applicationId: string }>> {
  const { user, sb } = await me();
  const loaded = await talkFor(user.id);
  if ("retry" in loaded) return loaded.retry;
  const talk = loaded.talk;
  if (!talk) return { ok: false, code: "NO_TALK", message: "Finish onboarding first." };
  const { data: appAllowed } = await sb.rpc("trial_limit_check", { p_user: user.id, p_kind: "application" });
  if (appAllowed === false) return { ok: false, code: "TRIAL_LIMIT", message: "Your Spark plan includes one application record. Become a member to start more." };
  if (!(await trialAllows(sb, user.id, eventId))) return { ok: false, code: "TRIAL_LIMIT", message: "Your trial covers three events. Become a member to start more." };
  const { data: ev } = await sb.rpc("finder_event_by_id", { p_event: eventId }).maybeSingle<{ application_status: string; event_date: string | null; expired?: boolean }>();
  if (!ev) return { ok: false, code: "NOT_FOUND", message: "That event is not available." };
  if (ev.expired || ev.application_status === "closed" || ev.application_status === "invitation_only" || ev.application_status === "nomination") return { ok: false, code: "NOT_OPEN_CALL", message: "This event does not take applications. You can watch it instead." };
  // A2-M13: an application from an earlier year does not stop a new one (the database allows one per event per year). The
  // current one, if there is one, is opened instead of started twice.
  const readExisting = async () => {
    const { data: rows, error: readError } = await sb.from("applications").select("id, status, cycle_year, created_at, applied_at").eq("user_id", user.id).eq("event_id", eventId);
    return { current: readError ? null : splitApplications(((rows ?? []) as any[]).map((a) => ({ id: a.id as string, status: String(a.status ?? ""), cycle_year: (a.cycle_year as number | null) ?? null, created_at: (a.created_at as string | null) ?? null, applied_at: (a.applied_at as string | null) ?? null }))).current, failed: !!readError };
  };
  const before = await readExisting();
  if (before.current) { bump(); return { ok: true, data: { applicationId: before.current.id } }; }
  const { data, error } = await sb.from("applications").insert({ user_id: user.id, talk_id: talk.id, event_id: eventId, status: "planned", event_date: ev.event_date }).select("id").single();
  if (error && (error.code === "23505" || /one_per_cycle|duplicate key/.test(error.message ?? ""))) {
    // Started a moment ago in another tab: open that one.
    const again = await readExisting();
    if (again.current) { bump(); return { ok: true, data: { applicationId: again.current.id } }; }
    return { ok: false, code: "SAVE_FAILED", message: "You already have an application for this event this year. Open it from your Applications page." };
  }
  if (error && /MEMBER_ROW_LIMIT/.test(error.message ?? "")) return { ok: false, code: "MEMBER_ROW_LIMIT", message: STORAGE_LIMIT_MESSAGE };
  if (error || !data) return { ok: false, code: "SAVE_FAILED", message: "Could not start it. Try again." };
  await sb.from("target_list").upsert({ user_id: user.id, event_id: eventId, talk_id: talk.id }, { onConflict: "user_id,event_id" });
  trackLater("event_tracked", user.id, { call_status: ev.application_status });
  bump();
  return { ok: true, data: { applicationId: data.id } };
}

// P2-H1: "Tell me when it opens". The daily job emails a watcher once when the event opens, if reminder emails are on and
// the member has access. The row is read back after the write, so the button never says "on" for a watch that was not
// stored, and turning it off checks that the row is gone.
export async function watchEvent(eventId: string, on: boolean): Promise<ActionResult> {
  const { user, sb } = await me();
  if (typeof eventId !== "string" || !eventId) return { ok: false, code: "INVALID", message: "That event is not here." };
  if (on) {
    const { data, error } = await sb.from("event_watches").upsert({ user_id: user.id, event_id: eventId }, { onConflict: "user_id,event_id" }).select("event_id").maybeSingle();
    if (error || !data) return { ok: false, code: "SAVE_FAILED", message: "Could not set this up, so you will not be told. Try again." };
  } else {
    const { error } = await sb.from("event_watches").delete().eq("user_id", user.id).eq("event_id", eventId);
    if (error) return { ok: false, code: "SAVE_FAILED", message: "Could not turn this off. Try again." };
    const { data: still, error: checkError } = await sb.from("event_watches").select("event_id").eq("user_id", user.id).eq("event_id", eventId).maybeSingle();
    if (checkError || still) return { ok: false, code: "SAVE_FAILED", message: "Could not turn this off. Try again." };
  }
  bump();
  return { ok: true };
}

// P2-H1: the one switch for reminder emails (deadlines, re-apply dates, and events a member watches). It lives on the
// Event Finder, where the watch button explains it.
export async function setReminderEmails(on: boolean): Promise<ActionResult> {
  const { user, sb } = await me();
  const { data, error } = await sb.from("profiles").update({ deadline_reminders: !!on }).eq("user_id", user.id).select("user_id").maybeSingle();
  if (error || !data) return { ok: false, code: "SAVE_FAILED", message: "Could not change your reminder emails. Try again." };
  bump();
  return { ok: true };
}

export async function reportEvent(eventId: string, kind: "outdated" | "tip" | "pay_to_play", url: string, note: string): Promise<ActionResult> {
  const { sb } = await me();
  const { error } = await sb.rpc("report_event", { p_event: eventId, p_kind: kind, p_url: url || null, p_note: note || null });
  if (error && /REPORT_RATE_LIMIT/.test(error.message ?? "")) return { ok: false, code: "REPORT_RATE_LIMIT", message: "You have sent ten reports in the last 24 hours, which is the most we take in a day. Thank you. Please send the rest tomorrow." };
  if (error) return { ok: false, code: "REPORT_FAILED", message: "Could not send the report." };
  return { ok: true };
}

export async function calendarUrl(): Promise<ActionResult<{ url: string }>> {
  const { sb } = await me();
  const { data, error } = await sb.rpc("my_calendar_token");
  if (error || !data) return { ok: false, code: "TOKEN_FAILED", message: "Could not create your calendar link." };
  const site = (process.env.NEXT_PUBLIC_SITE_URL ?? "").replace(/\/+$/, "");
  return { ok: true, data: { url: `${site}/api/calendar/${data}.ics` } };
}
