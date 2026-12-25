import { supabaseServer } from "@/lib/supabase/server";
import type { JourneyInput, Stage, TalkPath } from "@/lib/journey/recommender";
import { dossierChars } from "@/lib/find/interview";
import { MIN_RUN_THROUGH_SECONDS } from "@/lib/deliver/rules";
import { isCurrentApplication } from "@/lib/pipeline/cycle";
import { isDeliveredOrLater } from "@/lib/amplify/rules";

// The Talk Record is the spine (5.1). One active talk at a time by default; the member can have more.

export interface Talk {
  id: string; user_id: string; title: string | null; path: TalkPath; stage: Stage; idea_id: string | null;
  slot_minutes: number; target_wpm: number; measured_wpm: number | null; event_id: string | null; event_date: string | null; publication: string; published_url: string | null;
  archived_at: string | null; created_at: string;
}

// A read that failed is not "no talk". Pages let this reach app/error.tsx (a retry screen); a server action catches it
// and answers { ok: false, code: "TRY_AGAIN" }. Without it a failed read sent an onboarded member round and round
// between Today and onboarding (A1-M8).
export class TalkLoadError extends Error {
  readonly code = "TRY_AGAIN";
  constructor(message = "The talk could not be loaded.") { super(message); this.name = "TalkLoadError"; }
}

export async function currentTalk(userId: string, talkId?: string): Promise<Talk | null> {
  const sb = await supabaseServer();
  let q = sb.from("talks").select("*").eq("user_id", userId).is("archived_at", null).order("created_at", { ascending: false }).limit(1);
  if (talkId) q = sb.from("talks").select("*").eq("user_id", userId).eq("id", talkId).limit(1);
  const { data, error } = await q.maybeSingle();
  if (error) throw new TalkLoadError();
  return (data as Talk) ?? null;
}

export async function listTalks(userId: string): Promise<Talk[]> {
  const sb = await supabaseServer();
  const { data, error } = await sb.from("talks").select("*").eq("user_id", userId).is("archived_at", null).order("created_at", { ascending: false });
  if (error) throw new TalkLoadError();
  return (data as Talk[]) ?? [];
}

// Everything the recommender and the Journey need, read in one pass with RLS on.
export async function loadJourneyState(userId: string, talk: Talk): Promise<{ input: JourneyInput; hadError: boolean }> {
  const sb = await supabaseServer();
  const weekStart = mondayIso(new Date());
  // The run that answers "does it fit" is the latest run of the version that is locked now (Codex audit, finding 42).
  // It is asked for by that version, after the script row says which one it is. Taking the latest runs of the talk
  // and filtering afterwards lost a valid run behind newer runs of other versions.
  const scriptRow = sb.from("scripts").select("locked_version_id").eq("talk_id", talk.id).limit(1).maybeSingle().then((found) => found);
  const lockedRuns = scriptRow.then(async (found): Promise<{ data: TimedRunRef[] | null; error: unknown }> => {
    const locked = (found.data?.locked_version_id as string | null | undefined) ?? null;
    if (found.error || !locked) return { data: [], error: null };
    // A run of a few seconds (under 30 s) is saved but does not say the talk fits the slot.
    return sb.from("timed_runs").select("duration_s, script_version_id").eq("talk_id", talk.id).eq("script_version_id", locked)
      .gte("duration_s", MIN_RUN_THROUGH_SECONDS).order("started_at", { ascending: false }).limit(1);
  });
  const [ideas, dossier, targets, apps, prior, brief, outline, script, beats, runs, launch, week, lastAct] = await Promise.all([
    sb.from("ideas").select("id, status").eq("talk_id", talk.id).neq("status", "archived"),
    sb.from("idea_dossiers").select("answers, pasted_material").eq("talk_id", talk.id).order("updated_at", { ascending: false }).limit(1).maybeSingle(),
    sb.from("target_list").select("event_id, events:tracked_catalogue_events(expired, event_date)").eq("talk_id", talk.id),
    sb.from("applications").select("id, status, applied_at, follow_up_at, follow_up_sent_at, decision_date, no_enquiries, event_id, event_name_manual, cycle_year, created_at, events:tracked_catalogue_events(name, application_deadline, form_url)").eq("talk_id", talk.id),
    sb.from("prior_stages").select("id", { count: "exact", head: true }).eq("user_id", userId),
    // The latest brief row, as the Outline Builder reads it: editing a saved brief turns it back into a draft until it is saved again.
    sb.from("idea_briefs").select("char_count, is_draft").eq("talk_id", talk.id).order("version", { ascending: false }).limit(1).maybeSingle(),
    // outline_versions has no talk_id of its own; the talk is reached through its outline.
    sb.from("outline_versions").select("id, outlines!inner(talk_id)").eq("status", "final").eq("outlines.talk_id", talk.id).limit(1).maybeSingle(),
    scriptRow,
    sb.rpc("beat_summary", { p_talk: talk.id }).maybeSingle(),
    lockedRuns,
    sb.from("launch_plans").select("plan").eq("talk_id", talk.id).limit(1).maybeSingle(),
    sb.from("week_commitments").select("target, completed, paused").eq("user_id", userId).eq("week_start", weekStart).maybeSingle(),
    sb.from("activity_log").select("created_at").eq("user_id", userId).order("created_at", { ascending: false }).limit(1).maybeSingle(),
  ]);
  const hadError = [ideas, dossier, targets, apps, prior, brief, outline, script, beats, runs, launch, week, lastAct].some((r) => !!r.error);
  const ideaRows = (ideas.data ?? []) as { id: string; status: string }[];
  const appRows = ((apps.data ?? []) as any[]).map((a) => ({
    id: a.id as string, status: a.status as string, appliedAt: a.applied_at as string | null, followUpAt: a.follow_up_at as string | null,
    followUpSentAt: a.follow_up_sent_at as string | null, decisionDate: a.decision_date as string | null,
    noEnquiries: !!a.no_enquiries, hasPublicForm: !!a.events?.form_url?.trim(),
    eventName: (a.events?.name as string | undefined) ?? (a.event_name_manual as string) ?? "an event", deadline: (a.events?.application_deadline as string | null) ?? null,
  }));
  const trackedIds = new Set<string>([...((targets.data ?? []) as any[]).map((t) => t.event_id), ...((apps.data ?? []) as any[]).map((a) => a.event_id).filter(Boolean)]);
  // Saved events the member can still act on: no application for this cycle (an earlier year's does not count, as in the
  // Finder), and not past (A2-M17, A2-M13).
  const appEventIds = new Set(((apps.data ?? []) as any[]).filter((a) => a.event_id && isCurrentApplication({ id: a.id, status: a.status, cycle_year: a.cycle_year ?? new Date().getUTCFullYear(), created_at: a.created_at ?? null, applied_at: a.applied_at ?? null })).map((a) => a.event_id as string));
  const savedEventsActionable = actionableSavedEvents((targets.data ?? []) as SavedRef[], appEventIds, new Date().toISOString().slice(0, 10));
  const beatSum = (beats.data as { mastered: number; total: number; due: number } | null) ?? { mastered: 0, total: 0, due: 0 };
  const lockedVersionId = (script.data?.locked_version_id as string | null | undefined) ?? null;
  const slotSeconds = talk.slot_minutes * 60;
  const planItems = (launch.data?.plan as { done?: boolean }[] | undefined) ?? [];
  const planSteps = planItems.filter((x) => x.done).length;
  return {
    hadError,
    input: {
      path: talk.path, stage: talk.stage,
      ideaCount: ideaRows.filter((i) => i.status === "candidate").length,
      ideaLocked: ideaRows.some((i) => i.status === "locked"),
      dossierChars: dossier.data ? dossierChars((dossier.data.answers as Record<string, string>) ?? {}, dossier.data.pasted_material) : 0,
      trackedEvents: trackedIds.size,
      savedEventsActionable,
      applications: appRows,
      priorStages: prior.count ?? 0,
      briefChars: brief.data?.char_count ?? 0,
      briefSaved: !!brief.data && !brief.data.is_draft,
      outlineFinal: !!outline.data,
      scriptLocked: !!lockedVersionId,
      fitToTime: fitToTime((runs.data ?? []) as TimedRunRef[], lockedVersionId, slotSeconds),
      beatsMastered: beatSum.mastered,
      beatsTotal: beatSum.total,
      beatsDue: beatSum.due,
      eventDate: talk.event_date,
      published: talk.publication === "published",
      delivered: isDeliveredOrLater(talk.publication),
      launchSteps: planSteps,
      launchTotal: planItems.length,
      weekCompleted: week.data?.completed ?? 0,
      weekTarget: week.data?.target ?? 3,
      weekPaused: week.data?.paused ?? false,
      lastActivityAt: lastAct.data?.created_at ?? null,
    },
  };
}

export interface SavedRef { event_id: string; events?: { expired?: boolean | null; event_date?: string | null } | null }
export function actionableSavedEvents(saved: SavedRef[], appEventIds: Set<string>, todayIso: string): number {
  return saved.filter((t) => !appEventIds.has(t.event_id) && t.events?.expired !== true && !(t.events?.event_date && t.events.event_date.slice(0, 10) < todayIso)).length;
}

export async function loadJourneyInput(userId: string, talk: Talk): Promise<JourneyInput> {
  return (await loadJourneyState(userId, talk)).input;
}

// Whether the talk fits its slot is answered only by a run of the script that is locked now (ASTRA-32). A run timed
// from notes before any script was locked, or a run of a version that has since been replaced, says nothing about
// the current script: the answer is then "not timed yet" (null), and Today asks for a timed run.
export interface TimedRunRef { duration_s: number; script_version_id: string | null }
export function fitToTime(runsNewestFirst: TimedRunRef[], lockedVersionId: string | null, slotSeconds: number): boolean | null {
  if (!lockedVersionId) return null;
  const run = runsNewestFirst.find((r) => r.script_version_id === lockedVersionId);
  return run ? run.duration_s <= slotSeconds : null;
}

export function mondayIso(d: Date) {
  const u = new Date(Date.UTC(d.getUTCFullYear(), d.getUTCMonth(), d.getUTCDate()));
  const dow = (u.getUTCDay() + 6) % 7;   // Monday = 0
  u.setUTCDate(u.getUTCDate() - dow);
  return u.toISOString().slice(0, 10);
}
