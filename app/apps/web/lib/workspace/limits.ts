// How often one member may ask our system for a workspace draft, on top of credits. lib/security/rateLimit.ts keeps the
// limits of the public endpoints and checkout; these are its member-tool counterpart and use the same database limiter.

export interface LimitRule { limit: number; windowSeconds: number }
export type WorkspaceAction = "sentence_suggest" | "polish_grammar" | "polish_stronger" | "audience_avatar" | "story_card" | "readiness_scorecard" | "visibility_review" | "stage_plan";

const HOUR = 3600, DAY = 86400;
// The two polish buttons share one count, so a member cannot double it by switching between them.
const polish = { bucket: "gen:polish", rule: { limit: 40, windowSeconds: HOUR } };
const daily = (action: string, limit: number) => ({ bucket: `gen:${action}`, rule: { limit, windowSeconds: DAY } });

export const GENERATION_LIMITS: Record<WorkspaceAction, { bucket: string; rule: LimitRule }> = {
  polish_grammar: polish,
  polish_stronger: polish,
  sentence_suggest: daily("sentence_suggest", 30),
  story_card: daily("story_card", 30),
  audience_avatar: daily("audience_avatar", 6),
  readiness_scorecard: daily("readiness_scorecard", 6),
  visibility_review: daily("visibility_review", 6),
  stage_plan: daily("stage_plan", 6),
};
/** One press of "Check my pages" on the Visibility Score. */
export const VISIBILITY_CHECK_LIMIT = { bucket: "visibility:pages", rule: { limit: 6, windowSeconds: DAY } };

export const limitMessage = (rule: LimitRule) => `You have used this a lot today. It opens again ${rule.windowSeconds <= HOUR ? "in an hour" : "tomorrow"}.`;
