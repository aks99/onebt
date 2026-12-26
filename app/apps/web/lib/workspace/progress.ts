import { LAUNCH_DONE_STEPS, briefReady, computeJourney, type JourneyInput, type JourneyStage } from "@/lib/journey/recommender";
import { nextWorkspaceAction } from "./next";
import { STAGES, enabledSteps, stepByKey, stepForPath } from "./steps";
import type { StageView, StepDef, StepKey, StepView, WorkspaceFacts, WorkspaceView } from "./types";

// The completion formula of plan 2.2, in one place. Pure: the rail, the next-step bar and the Today card all read the
// one WorkspaceView built here, so they cannot show different numbers.

const unit = (n: number) => (Number.isFinite(n) ? Math.min(1, Math.max(0, n)) : 0);
const ratio = (n: number, d: number) => (d > 0 ? unit(n / d) : 0);
const SENT = ["applied", "follow_up_due", "interview", "accepted", "declined", "reapply"];
const STARTED = ["planned", "researching", "drafting", "ready"];
const CORE_STORY_TYPES = 7;

// What the path says needs no work. Real completion on the apply path always counts, even for a published talk.
export function isAuto(step: StepDef, path: JourneyInput["path"]): boolean {
  if (path === "published") return step.key !== "launch";
  if (path === "invited") return step.journeyStage === "discover" || step.journeyStage === "apply";
  return false;
}

const stageDone = (stages: JourneyStage[], key: string) => stages.find((s) => s.stage === key)?.state === "done";

// The fraction of one step, 0 to 1, before the path's "not needed" rule. facts may be null: the new steps then read 0.
export function stepFraction(step: StepDef, input: JourneyInput, stages: JourneyStage[], facts: WorkspaceFacts | null): number {
  switch (step.key) {
    case "idea": return input.ideaLocked ? 1 : input.ideaCount > 0 ? 0.5 : input.dossierChars >= 300 ? 0.25 : 0;
    case "promise": return facts ? ratio((["promise", "divergent", "party"] as const).filter((k) => facts.sentences[k] === true).length, 3) : 0;
    case "stories": return facts ? ratio(new Set(facts.coreStoryTypes).size, CORE_STORY_TYPES) : 0;
    case "brief": return briefReady(input) ? 1 : unit(0.9 * ratio(input.briefChars, 500));
    case "outline": return input.outlineFinal ? 1 : 0;
    case "script": return input.scriptLocked ? 1 : 0;
    case "memorize": return ratio(input.beatsMastered, input.beatsTotal);
    case "timer": return input.fitToTime === true ? 1 : input.fitToTime === false ? 0.5 : 0;
    case "events": return stageDone(stages, "discover") ? 1 : 0;
    case "avatar": return facts?.avatar ? 1 : 0;
    case "pitch": return facts?.pitchPack ? 1 : 0;
    case "applications": return input.applications.some((a) => SENT.includes(a.status)) ? 1 : input.applications.some((a) => STARTED.includes(a.status)) ? 0.5 : 0;
    case "scorecard": return facts && facts.scorecards > 0 ? 1 : 0;
    case "visibility": return facts && facts.visibilityScore !== null ? 1 : 0;
    case "plan30": return facts?.plan ? ratio(facts.plan.done, facts.plan.total) : 0;
    case "launch": return input.published || input.path === "published" ? ratio(input.launchSteps, LAUNCH_DONE_STEPS) : 0;
    default: return 0;               // journey and whats_new are not counted
  }
}

const stepState = (fraction: number): StepView["state"] => (fraction === 1 ? "done" : fraction > 0 ? "partial" : "todo");
const percentOf = (fraction: number) => (fraction === 1 ? 100 : fraction > 0 ? Math.min(99, Math.max(1, Math.round(fraction * 100))) : 0);

export interface ProgressResult { rows: { step: StepDef; fraction: number; auto: boolean }[]; done: number; total: number; percent: number }

export function computeProgress(input: JourneyInput, stages: JourneyStage[], facts: WorkspaceFacts | null, flags: readonly string[]): ProgressResult {
  const rows = enabledSteps(flags).map((step) => {
    const auto = step.counted && isAuto(step, input.path);
    return { step, auto, fraction: auto ? 1 : unit(stepFraction(step, input, stages, facts)) };
  });
  const counted = rows.filter((r) => r.step.counted);
  const done = counted.filter((r) => r.fraction === 1).length;
  const total = counted.length;
  return { rows, done, total, percent: total === 0 ? 0 : done === total ? 100 : Math.floor((100 * done) / total) };
}

export interface ViewArgs {
  talkId: string; input: JourneyInput; facts: WorkspaceFacts; flags: readonly string[]; firstName: string | null; memberAccess: boolean;
}

export function toWorkspaceView(a: ViewArgs): WorkspaceView {
  const stages = computeJourney(a.input);
  const progress = computeProgress(a.input, stages, a.facts, a.flags);
  const { done, total } = progress;
  const action = nextWorkspaceAction(a.input, a.facts, { storiesEnabled: a.flags.includes("story_extract"), memberAccess: a.memberAccess });
  const nextKey: StepKey | null = action.step ?? stepForPath(action.href)?.key ?? null;
  const nextStep = done === total ? null : nextKey ? stepByKey(nextKey) : null;

  const stageViews: StageView[] = STAGES.map((st) => {
    const mine = progress.rows.filter((r) => r.step.stage === st.key);
    const counted = mine.filter((r) => r.step.counted);
    const doneHere = counted.filter((r) => r.fraction === 1).length;
    const steps: StepView[] = mine.map((r) => {
      const v: StepView = {
        key: r.step.key, code: r.step.code, label: r.step.label, href: r.step.href, state: stepState(r.fraction), percent: percentOf(r.fraction),
        auto: r.auto, isNext: done !== total && r.step.key === nextKey, membersOnly: r.step.membersOnly,
      };
      if (r.step.key === "whats_new" && a.facts.whatsNewOpen > 0) v.badge = a.facts.whatsNewOpen;
      return v;
    });
    return { key: st.key, number: st.number, label: st.label, percent: counted.length === 0 ? 0 : Math.floor((100 * doneHere) / counted.length), steps };
  });

  return {
    talkId: a.talkId, stages: stageViews, done, total, percent: progress.percent,
    next: done === total ? null : {
      step: nextStep?.key ?? null, code: nextStep?.code ?? null, label: nextStep?.label ?? action.title, title: action.title, href: action.href,
      minutes: action.minutes, position: Math.min(done + 1, total), skippable: !!action.skippable,
    },
    firstName: a.firstName, memberAccess: a.memberAccess,
  };
}
