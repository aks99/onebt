import type { supabaseServer } from "@/lib/supabase/server";
import { safeSelect } from "@/lib/phase2-server";
import type { PlanWeek, ScorecardRow, SentenceRow } from "./types";

// Reads for the workspace screens, all through the member's own (row security) client. Each returns typed rows, or null
// when the read failed or there is nothing yet, as safeSelect does. Lists are capped here so no screen can ask for an
// unbounded read.
type Sb = Awaited<ReturnType<typeof supabaseServer>>;

export interface AvatarRow { talk_id: string; profile: Record<string, unknown>; system_profile: Record<string, unknown>; notes: string; idea_id: string | null; idea_revision: number | null; updated_at: string }
export interface WhatsNewRow { id: string; talk_id: string; kind: "update" | "win" | "media" | "other"; body: string; link: string | null; happened_on: string | null; status: "new" | "drafted" | "saved" | "archived"; draft: Record<string, unknown> | null; story_id: string | null; created_at: string }
export interface VisibilityRow { talk_id: string; links: Record<string, unknown>; automated: Record<string, unknown>; self_audit: Record<string, unknown>; pillars: Record<string, unknown>; score: number | null; review: Record<string, unknown> | null; checked_at: string | null; history: unknown[]; updated_at: string }
export interface PlanRow { id: string; talk_id: string; status: "active" | "archived"; anchor_dimension: string; anchor_source: "scorecard" | "workspace" | "member"; scorecard_id: string | null; starts_on: string; where_start: string; weeks: PlanWeek[]; actions_total: number; actions_done: number; tailored: boolean; created_at: string }
export interface ChecklistRow { talk_id: string; key: "before_pitch"; ticks: Record<string, boolean>; runs: number; last_reset_at: string | null }

export const LIST_CAPS = { whatsNew: 300, scorecards: 100 } as const;
const cap = (n: number | undefined, max: number, fallback: number) => (Number.isInteger(n) && (n as number) > 0 ? Math.min(n as number, max) : fallback);

export const getSentences = (sb: Sb, talkId: string) =>
  safeSelect<SentenceRow[]>(sb.from("talk_sentences").select("talk_id, key, parts, sentence, mode, source, complete, updated_at").eq("talk_id", talkId).limit(6));

export const getAvatar = (sb: Sb, talkId: string) =>
  safeSelect<AvatarRow>(sb.from("audience_avatars").select("talk_id, profile, system_profile, notes, idea_id, idea_revision, updated_at").eq("talk_id", talkId).maybeSingle());

export const listWhatsNew = (sb: Sb, talkId: string, limit?: number) =>
  safeSelect<WhatsNewRow[]>(sb.from("whats_new_items").select("id, talk_id, kind, body, link, happened_on, status, draft, story_id, created_at").eq("talk_id", talkId)
    .neq("status", "archived").order("created_at", { ascending: false }).limit(cap(limit, LIST_CAPS.whatsNew, 100)));

const SCORECARD_COLUMNS = "id, method, overall, lowest_dimension, dimensions, top_fixes, created_at";
export const latestScorecard = (sb: Sb, talkId: string) =>
  safeSelect<ScorecardRow>(sb.from("readiness_scorecards").select(SCORECARD_COLUMNS).eq("talk_id", talkId).order("created_at", { ascending: false }).limit(1).maybeSingle());

export const listScorecards = (sb: Sb, talkId: string, limit?: number) =>
  safeSelect<ScorecardRow[]>(sb.from("readiness_scorecards").select(SCORECARD_COLUMNS).eq("talk_id", talkId).order("created_at", { ascending: false }).limit(cap(limit, LIST_CAPS.scorecards, 10)));

export const getVisibility = (sb: Sb, talkId: string) =>
  safeSelect<VisibilityRow>(sb.from("visibility_checks").select("talk_id, links, automated, self_audit, pillars, score, review, checked_at, history, updated_at").eq("talk_id", talkId).maybeSingle());

export const activePlan = (sb: Sb, talkId: string) =>
  safeSelect<PlanRow>(sb.from("stage_plans").select("id, talk_id, status, anchor_dimension, anchor_source, scorecard_id, starts_on, where_start, weeks, actions_total, actions_done, tailored, created_at")
    .eq("talk_id", talkId).eq("status", "active").limit(1).maybeSingle());

export const getChecklist = (sb: Sb, talkId: string, key: ChecklistRow["key"]) =>
  safeSelect<ChecklistRow>(sb.from("workspace_checklists").select("talk_id, key, ticks, runs, last_reset_at").eq("talk_id", talkId).eq("key", key).maybeSingle());
