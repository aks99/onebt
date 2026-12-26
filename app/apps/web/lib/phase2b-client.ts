// Client-safe Phase 2B types, prompt banks and fetch helpers. No server imports here.
import { GENERIC_ERROR } from "@/lib/ui/copy";

export type Placement = "hook" | "middle" | "close" | "backup";
export type StageType = "local_talk" | "podcast" | "workshop" | "panel" | "community";
export type StepStatus = "suggested" | "planned" | "done";
export type MilestoneKey = "idea_locked" | "first_application" | "script_locked" | "talk_published";

export interface StoryCard { id?: string; prompt_key: string; raw_notes: string; title: string; moment: string; turning_point: string; takeaway: string; placement: Placement }
export interface TitleCandidate { title: string; catchphrase: string; angle: string; tedx_compliant: boolean; notes?: string }
export interface InterviewPrepRow { id?: string; application_id?: string | null; question: string; answer: string; feedback?: InterviewFeedback | null; created_at?: string }
export const INTERVIEW_PREP_TEXT_LIMIT = 12_000;
export function interviewPrepText(value: unknown) {
  return typeof value === "string" ? value.trim().slice(0, INTERVIEW_PREP_TEXT_LIMIT).trimEnd() : "";
}

export interface InterviewFeedback { strength: string; tighten: string; follow_up: string; score: number }
export interface OrganizerResearchRow { id?: string; event_id?: string | null; application_id?: string | null; event_name: string; theme: string; organizer_names: string; past_talks_notes: string; audience_profile: string; angle_fit: string; source_url: string }
export interface OneSheetContent { speaker_name: string; headline: string; locked_idea: string; bio: string; talk_takeaways: string[]; prior_stages: string[]; contact_email: string; contact_website: string; location: string }
export interface StageLadderStep { id: string; stage_type: StageType; title: string; why_it_helps: string; target_timing: string; status: StepStatus }
export interface CohortRow { cohort_key: string; member_count: number; total_applications: number; accepted_count: number; acceptance_rate: number | null }
export interface AdminReportsV2 {
  funnel?: { total_members?: number; onboarded_talks?: number; ideas_locked?: number; applied_members?: number; applied?: number; scripts_locked?: number; published_talks?: number };
  ai_usage?: { calls_30d?: number; total_tokens_30d?: number; estimated_cost_usd_30d?: number; by_action?: { action: string; calls: number; cost_usd?: number }[] };
  cohorts?: unknown;
  generated_at?: string;
}

export const STORY_PROMPTS: { key: string; label: string; prompt: string }[] = [
  { key: "turning_point", label: "Turning point", prompt: "Describe a moment when something shifted for you: what you believed before, what happened, and what you believed after." },
  { key: "failure", label: "Failure or mistake", prompt: "Tell me about a time you got it wrong. What did you try, what went badly, and what did it teach you that success never could?" },
  { key: "discovery", label: "Discovery", prompt: "When did you first notice the thing at the heart of your idea? Where were you, who was there, and what did you see?" },
  { key: "audience_mirror", label: "Audience mirror", prompt: "Think of a moment your listener has lived through too. What small, ordinary scene would make them nod and say, \"that's me\"?" },
  { key: "custom", label: "Custom prompt", prompt: "Write or paste your own memory in your own words. Rough notes are fine." },
];

export const INTERVIEW_QUESTIONS: string[] = [
  "In one sentence, what is the idea worth spreading in your talk?",
  "Why are you the right person to give this talk?",
  "What do you want the audience to think, feel or do differently afterwards?",
  "What is the personal story at the heart of your talk?",
  "How is your talk different from what has already been said on this topic?",
  "How would you adapt your talk to fit our theme this year?",
  "What is the strongest objection to your idea, and how do you answer it?",
  "Tell us about your speaking experience, and how you prepare.",
];

export const STAGE_TYPE_LABELS: Record<StageType, string> = { local_talk: "Local talk", podcast: "Podcast", workshop: "Workshop", panel: "Panel", community: "Community event" };
export const PLACEMENT_LABELS: Record<Placement, string> = { hook: "Hook", middle: "Middle", close: "Close", backup: "Backup" };
export const STEP_STATUS_LABELS: Record<StepStatus, string> = { suggested: "Suggested", planned: "Planned", done: "Done" };
export const PLACEMENTS = Object.keys(PLACEMENT_LABELS) as Placement[];
export const STAGE_TYPES = Object.keys(STAGE_TYPE_LABELS) as StageType[];
export const STEP_STATUSES = Object.keys(STEP_STATUS_LABELS) as StepStatus[];

export const TEDX_REMINDER = "Prepared for an independently organized TEDx event. Titles and catchphrases must not use the TED or TEDx logos, and nothing here promises acceptance by any TEDx event.";
export const COHORT_EMPTY_COPY = "Cohort statistics appear once at least 20 members in a region have logged applications, so small numbers stay private and aren't misread as a trend.";

export interface Celebration { key: MilestoneKey; title: string; body: string; href: string; cta: string }
const CELEBRATIONS: Celebration[] = [
  { key: "idea_locked", title: "Your idea is locked", body: "You chose one idea worth spreading. Everything else now builds on it.", href: "/write/brief", cta: "Write your idea brief" },
  { key: "first_application", title: "First application sent", body: "Most people never get this far. Whatever the answer, you showed up.", href: "/find/applications", cta: "Review your applications" },
  { key: "script_locked", title: "Script locked", body: "The words are settled. Now make them yours out loud.", href: "/deliver/memorize", cta: "Start memorizing" },
  { key: "talk_published", title: "Talk published", body: "Your idea is out in the world. Help the right people find it.", href: "/amplify/launch", cta: "Plan your launch" },
];
export function computeActiveCelebrations(i: { ideaLocked: boolean; applicationsCount: number; scriptLocked: boolean; talkPublished: boolean; dismissedKeys?: string[] | null }): Celebration[] {
  const earned: Record<MilestoneKey, boolean> = { idea_locked: !!i.ideaLocked, first_application: i.applicationsCount > 0, script_locked: !!i.scriptLocked, talk_published: !!i.talkPublished };
  const dismissed = new Set(i.dismissedKeys ?? []);
  return CELEBRATIONS.filter((c) => earned[c.key] && !dismissed.has(c.key));
}

export interface LinterFlag { rule: string; quote: string; why: string; fix: string }
type Res<T> = { ok: true; data: T; generation?: string; linterRan?: boolean; flags?: LinterFlag[] } | { ok: false; message: string; code?: string };
async function post(url: string, body: unknown): Promise<{ ok: boolean; status: number; json: any }> {
  const r = await fetch(url, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(body) });
  const json = await r.json().catch(() => ({}));
  return { ok: r.ok, status: r.status, json };
}
// Server codes are for logs, never for members: each maps to a plain sentence.
const CODE_TEXT: Record<string, string> = {
  INVALID: "Some details are missing or not valid. Check the fields (links must start with https://) and try again.",
  SAVE_FAILED: "Could not save that. Nothing was lost on this page; try again.",
  DELETE_FAILED: "Could not delete that. Try again.",
  DOCUMENT_CHANGED: "This was changed since you opened it. Reload the page to see the latest version before saving again.",
  LOAD_FAILED: "Could not load this. Reload the page and try again.",
  NOT_FOUND: "That item is no longer here. Reload the page.",
  FEATURE_OFF: "This tool is not switched on yet.",
  MEMBERSHIP_REQUIRED: "This is a member tool. Choose a plan on the My account page to save and draft here.",
  // P1-M1: a paused plan is still a plan. No plan to choose, a way to resume.
  PLAN_PAUSED: "Your plan is paused. Resume it on the My account page to save and draft here.",
  GATE_CHECK_FAILED: "We could not check your plan just now. Nothing was lost; try again in a moment.",
  INPUT_TOO_LARGE: "That is too much text to save in one go. Shorten it and try again.",
  ROW_TOO_LARGE: "That is too much text to save in one go. Shorten it and try again.",
  ROW_LIMIT_REACHED: "You have reached the limit for this list. Delete one you no longer need, then try again.",
  UNAUTHENTICATED: "Your session ended. Log in again to continue.",
};
function errMsg(j: any) { return (typeof j?.message === "string" && j.message) || (typeof j?.error === "string" && (CODE_TEXT[j.error] ?? (/^[A-Z0-9_]+$/.test(j.error) ? "" : j.error))) || GENERIC_ERROR; }

export async function postPhase2b<T = any>(payload: { kind: string; talkId: string; [k: string]: unknown }): Promise<Res<T>> {
  try {
    const r = await post("/api/phase2b", payload);
    if (!r.ok || r.json?.error) return { ok: false, message: errMsg(r.json), code: typeof r.json?.error === "string" ? r.json.error : undefined };
    return { ok: true, data: r.json?.data as T };
  } catch { return { ok: false, message: "Network problem. Try again.", code: "NETWORK" }; }
}
// `replaces` and `generation`: see postAi in phase2-client.ts.
export async function callPhase2bAi<T = any>(action: string, talkId: string, vars: Record<string, unknown>, replaces?: string | null): Promise<Res<T>> {
  try {
    const r = await post(`/api/ai/${action}`, { talkId, vars, ...(replaces ? { replaces } : {}) });
    if (!r.ok || r.json?.error) return { ok: false, message: errMsg(r.json), code: typeof r.json?.error === "string" ? r.json.error : r.json?.code };
    const meta: { linterRan?: boolean; flags?: LinterFlag[] } = {};
    if (typeof r.json?.linterRan === "boolean") meta.linterRan = r.json.linterRan;
    if (Array.isArray(r.json?.flags)) meta.flags = r.json.flags;
    return { ok: true, data: (r.json?.output ?? r.json) as T, ...(typeof r.json?.generation === "string" ? { generation: r.json.generation as string } : {}), ...meta };
  } catch { return { ok: false, message: "Network problem. Try again.", code: "NETWORK" }; }
}
export function newStepId() { return `s_${Math.random().toString(36).slice(2, 10)}`; }
