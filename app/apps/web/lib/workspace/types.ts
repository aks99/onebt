import type { Stage } from "@/lib/journey/recommender";

// The contract of the five-stage workspace (migration 0041). Types and fixed orders only, so every part (progress
// engine, shell, field kit, features) can be written against it without waiting for another.

export type StageKey = "start" | "build" | "land" | "plan" | "current";
export type StepKey = "idea" | "promise" | "stories" | "brief" | "outline" | "script" | "memorize" | "timer"
  | "events" | "avatar" | "pitch" | "applications" | "scorecard" | "visibility" | "plan30" | "journey" | "whats_new" | "launch";
export type SentenceKey = "promise" | "divergent" | "party" | "thesis" | "hook" | "bio";
export type FieldSource = "system" | "member" | "polish";
export type StoryType = "origin" | "turning_point" | "proof" | "failure_lesson" | "audience_win" | "contrarian" | "vision";
export type DimensionKey = "idea_originality" | "hook_clarity" | "story_strength" | "bio_authority" | "video_presence" | "target_fit" | "pitch_sharpness" | "stage_readiness";
export type PillarKey = "search" | "positioning" | "proof" | "footprint";

// membersOnly: saving and drafting on that screen need a paid plan or the access extension (owner decisions 4A, 2A). A free member still
// sees the step in the rail and can open it, but the next-step bar never sends them there.
export interface StepDef { key: StepKey; code: string; stage: StageKey; label: string; href: string; kicker: string; promise: string; counted: boolean; flag?: string; journeyStage?: Stage; isNew: boolean; membersOnly: boolean }
export interface WorkspaceFacts {
  sentences: Partial<Record<SentenceKey, boolean>>; coreStoryTypes: StoryType[]; avatar: boolean; pitchPack: boolean;
  scorecards: number; latestScorecard: { id: string; overall: number; lowest: DimensionKey; createdAt: string } | null;
  visibilityScore: number | null; plan: { id: string; done: number; total: number; status: "active" | "archived" } | null;
  whatsNewOpen: number; skipped: StepKey[];
}
export interface StepView { key: StepKey; code: string; label: string; href: string; state: "done" | "partial" | "todo"; percent: number; auto: boolean; isNext: boolean; membersOnly: boolean; badge?: number }
export interface StageView { key: StageKey; number: 1 | 2 | 3 | 4 | 5; label: string; percent: number; steps: StepView[] }
export interface WorkspaceView {
  talkId: string;                    // "Not now" is saved against the talk
  stages: StageView[]; done: number; total: number; percent: number;
  next: { step: StepKey | null; code: string | null; label: string; title: string; href: string; minutes: number; position: number; skippable: boolean } | null;
  firstName: string | null;
  memberAccess: boolean;
}
export interface SentenceRow { talk_id: string; key: SentenceKey; parts: Record<string, string>; sentence: string; mode: "builder" | "freeform"; source: FieldSource; complete: boolean; updated_at: string }
export interface FieldVersion { id: string; field_key: string; value: string; source: FieldSource; created_at: string }

// ----- Readiness Scorecard and 30-Day Stage Plan: the shared rule signature -----
// lib/workspace/scorecard.ts exports `dimensionRules: DimensionRules`; the stage plan picks its focus from the same rules.

export interface DimensionCheck { id: string; ok: boolean; text: string }
export interface DimensionResult { key: DimensionKey; score: number; rulesPct: number; level: 1 | 2 | 3 | 4 | null; checks: DimensionCheck[]; reason: string; fix: string; href: string }
export interface ScorecardRow { id: string; method: "system" | "rules"; overall: number; lowest_dimension: DimensionKey; dimensions: DimensionResult[]; top_fixes: { key: DimensionKey; title: string; href: string }[]; created_at: string }

/** The saved facts the rules read. Every value comes from a row the member owns; nothing here comes from a model. */
export interface RuleEvidence {
  ideaLocked: boolean; ideaGatePassed: boolean; beliefChallenged: string; ideaSentence: string; whyYou: string;
  partySaved: boolean; promiseComplete: boolean;
  coreStories: { type: StoryType; title: string; moment: string; turningPoint: string; takeaway: string }[];
  bio: string;                       // the Pitch Pack's 150-word bio, else the bio sentence, else ""
  priorStages: number;
  pitchVideoLink: boolean; shotsTicked: number; selfReviewAnswers: number;
  trackedEvents: number; savedEventsActionable: number; avatarSaved: boolean;
  pitchPack: boolean; pitchPackStale: boolean; ideaStatementWords: number;
  briefReady: boolean;
  accepted: boolean;                 // accepted, or on the invited path: stage readiness then looks at the talk itself
  scriptLocked: boolean; fitToTime: boolean | null; beatsMastered: number; beatsTotal: number;
}
/** Always three checks. rulesPct is the share passed, 0 to 100, rounded. href is where the member fixes it. */
export interface DimensionRuleResult { key: DimensionKey; checks: [DimensionCheck, DimensionCheck, DimensionCheck]; rulesPct: number; href: string }
/** One result per dimension, in DIMENSIONS order. */
export type DimensionRules = (evidence: RuleEvidence) => DimensionRuleResult[];

/** The order the scorecard shows and the model answers in. */
export const DIMENSIONS: readonly DimensionKey[] = ["idea_originality", "hook_clarity", "story_strength", "bio_authority", "video_presence", "target_fit", "pitch_sharpness", "stage_readiness"];
/** The order that settles equal scores: the earlier one is worked on first. */
export const DIMENSION_TIE_ORDER: readonly DimensionKey[] = ["idea_originality", "hook_clarity", "story_strength", "bio_authority", "pitch_sharpness", "target_fit", "video_presence", "stage_readiness"];

export interface PlanWeek { week: 1 | 2 | 3 | 4; focus: string; actions: { id: string; text: string; href: string | null; done: boolean; done_at: string | null }[] }
