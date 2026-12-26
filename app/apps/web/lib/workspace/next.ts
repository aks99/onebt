import { followUpAllowed } from "@/lib/pipeline/rules";
import { nextBestAction, type JourneyInput, type NextAction } from "@/lib/journey/recommender";
import { stepByKey } from "./steps";
import type { StepKey, WorkspaceFacts } from "./types";

// The workspace's next step (plan 2.3): the recommender's answer, with a few of the new steps put in front of it at the
// moment they help. Pure. lib/journey/recommender.ts is not edited; isUrgent mirrors its three "do this now" answers
// and a test holds the two together.

export type WorkspaceNextAction = NextAction & { step?: StepKey; skippable?: boolean };
export interface WorkspaceNextOptions { storiesEnabled?: boolean; memberAccess?: boolean }

const OPEN_APPLICATION = ["planned", "researching", "drafting", "ready"];
const pathOf = (href: string) => href.split(/[?#]/)[0];

function daysUntil(now: Date, isoDate: string) {
  const b = new Date(isoDate + (isoDate.length === 10 ? "T00:00:00Z" : ""));
  return Math.ceil((b.getTime() - now.getTime()) / 86400000);
}

const given = (s: JourneyInput) => s.path === "published" || s.published || !!s.delivered;

// True when nextBestAction answered with an open deadline (10 days or less, idea locked), a follow-up that is due, or
// beats due today. Same conditions as the recommender, same order of reaching them.
export function isUrgent(s: JourneyInput): boolean {
  if (given(s)) return false;
  const now = s.now ?? new Date();
  if (s.ideaLocked && s.applications.some((a) => OPEN_APPLICATION.includes(a.status) && a.deadline && (() => { const d = daysUntil(now, a.deadline as string); return d >= 0 && d <= 10; })())) return true;
  const today = now.toISOString().slice(0, 10);
  if (s.applications.some((a) => a.followUpAt && a.followUpAt <= today && followUpAllowed({
    status: a.status, appliedAt: a.appliedAt ?? null, followUpSentAt: a.followUpSentAt ?? null,
    decisionDate: a.decisionDate ?? null, noEnquiries: !!a.noEnquiries, hasPublicForm: !!a.hasPublicForm, today,
  }) === "OK")) return true;
  // Beats are reached only when the idea is locked, the member is accepted or invited, and the brief, outline and script are done.
  const accepted = s.applications.some((a) => a.status === "accepted");
  const writtenUp = s.briefChars >= 500 && (s.briefSaved || s.outlineFinal) && s.outlineFinal && s.scriptLocked;
  return s.ideaLocked && (s.path === "invited" || accepted) && writtenUp && s.beatsTotal > 0 && (s.beatsDue ?? 0) > 0;
}

function insert(step: StepKey, title: string, minutes: number, reason: string): WorkspaceNextAction {
  return { title, minutes, reason, href: stepByKey(step).href, step, skippable: true };
}

export function nextWorkspaceAction(input: JourneyInput, facts: WorkspaceFacts | null, opts: WorkspaceNextOptions = {}): WorkspaceNextAction {
  const base = nextBestAction(input);
  if (facts === null) return base;
  const storiesEnabled = opts.storiesEnabled ?? true;
  const memberAccess = opts.memberAccess ?? true;
  if (given(input) || isUrgent(input) || !input.ideaLocked) return base;

  const open = (k: StepKey) => !facts.skipped.includes(k);
  const sentences = facts.sentences;
  if (memberAccess && open("promise") && !(sentences.promise && sentences.divergent && sentences.party)) {
    return insert("promise", "Write your Speaker Promise", 5, "because your idea is locked and every pitch reads better from one clear promise");
  }
  const path = pathOf(base.href);
  const stories = new Set(facts.coreStoryTypes).size;
  if (memberAccess && storiesEnabled && path === "/write/brief" && stories < 3 && open("stories")) {
    return insert("stories", "Build your Story Bank", 15, `because ${stories} of your 7 core stories are saved and curators remember stories, not claims`);
  }
  const atApply = path === "/find/targets" || path === "/find/applications" || path.startsWith("/find/applications/");
  if (atApply && memberAccess && !facts.avatar && open("avatar")) {
    return insert("avatar", "Describe your organizer and audience", 3, "because your application will be read by an organizer and you have not yet written down what they look for");
  }
  const avatarMet = !memberAccess || facts.avatar || !open("avatar");
  if (atApply && avatarMet && !facts.pitchPack && open("pitch")) {
    return insert("pitch", "Build your Pitch Pack", 15, "because every application form asks for the same answers and you have not built them yet");
  }
  if (memberAccess && facts.pitchPack && input.trackedEvents >= 1 && facts.scorecards === 0 && open("scorecard")) {
    return insert("scorecard", "Run your Readiness Scorecard", 2, "because your Pitch Pack and your events are in place and you have not seen what a curator would see");
  }
  if (memberAccess && facts.scorecards > 0 && !facts.plan && open("plan30")) {
    return insert("plan30", "Make your 30-Day Stage Plan", 3, "because your scorecard names a weakest spot and you have no plan for it yet");
  }
  if (memberAccess && facts.plan && facts.visibilityScore === null && open("visibility")) {
    return insert("visibility", "Check your Visibility Score", 10, "because your plan is made and you have not yet checked what curators find when they look you up");
  }
  return base;
}
