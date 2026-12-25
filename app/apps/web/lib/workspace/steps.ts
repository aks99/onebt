import type { StageKey, StepDef, StepKey } from "./types";

// The one list of stages and steps. The rail, the next-step bar, the kickers and the resume card all read it, so a
// label, an address or a step number is written once. Pure data: no reads, safe in the browser and on the server.

export const STAGES: readonly { key: StageKey; number: 1 | 2 | 3 | 4 | 5; label: string }[] = [
  { key: "start", number: 1, label: "START" },
  { key: "build", number: 2, label: "BUILD YOUR TALK" },
  { key: "land", number: 3, label: "LAND THE STAGE" },
  { key: "plan", number: 4, label: "YOUR PLAN" },
  { key: "current", number: 5, label: "KEEP IT CURRENT" },
];

const step = (s: Omit<StepDef, "counted" | "isNew" | "membersOnly"> & Partial<Pick<StepDef, "counted" | "isNew" | "membersOnly">>): StepDef =>
  ({ counted: true, isNew: false, membersOnly: false, ...s });

export const STEPS: readonly StepDef[] = [
  step({ key: "idea", code: "S1", stage: "start", label: "Your idea", href: "/find/idea-lab", kicker: "STEP 1 · YOUR IDEA", journeyStage: "position",
    promise: "One clear idea is what a curator says yes to. Everything else here is built from it." }),
  step({ key: "promise", code: "S2", stage: "start", label: "Speaker Promise", href: "/find/promise", kicker: "STEP 1 · YOUR PROMISE", isNew: true, membersOnly: true,
    promise: "Say who your talk is for and what changes for them, so every pitch sounds like the same person." }),

  step({ key: "stories", code: "T1", stage: "build", label: "Story Bank", href: "/write/stories", kicker: "STEP 2 · YOUR STORIES", flag: "story_extract", membersOnly: true,
    promise: "Curators remember stories, not claims. Seven true ones give every pitch something real." }),
  step({ key: "brief", code: "T2", stage: "build", label: "Idea Brief", href: "/write/brief", kicker: "STEP 2 · YOUR BRIEF", journeyStage: "write",
    promise: "Your own words come first. The outline is built only from what you write here." }),
  step({ key: "outline", code: "T3", stage: "build", label: "Outline", href: "/write/outline", kicker: "STEP 2 · YOUR OUTLINE", journeyStage: "write",
    promise: "A clear shape makes the script easier to write and easier to follow." }),
  step({ key: "script", code: "T4", stage: "build", label: "Script Studio", href: "/write/script", kicker: "STEP 2 · YOUR SCRIPT", journeyStage: "write",
    promise: "Written for the ear, in your voice, one section at a time." }),
  step({ key: "memorize", code: "T5", stage: "build", label: "Memorize", href: "/deliver/memorize", kicker: "STEP 2 · KNOW IT COLD", journeyStage: "rehearse",
    promise: "Know the beats, not every word, so you can look at the room." }),
  step({ key: "timer", code: "T6", stage: "build", label: "Practice timer", href: "/deliver/timer", kicker: "STEP 2 · FIT THE CLOCK", journeyStage: "rehearse",
    promise: "Organizers hold you to the minute. One timed run tells you where you stand." }),

  step({ key: "events", code: "L1", stage: "land", label: "Event Finder", href: "/find/events", kicker: "STEP 3 · YOUR EVENTS", journeyStage: "discover",
    promise: "Three events that fit beat thirty cold applications." }),
  step({ key: "avatar", code: "L2", stage: "land", label: "Organizer and audience", href: "/find/avatar", kicker: "STEP 3 · WHO SAYS YES", journeyStage: "apply", isNew: true, membersOnly: true,
    promise: "Know what the organizer looks for before you write a word of your pitch." }),
  step({ key: "pitch", code: "L3", stage: "land", label: "Pitch Pack", href: "/find/pitch", kicker: "STEP 3 · YOUR PITCH", journeyStage: "apply",
    promise: "The answers every form asks for, ready to paste and sounding like you." }),
  step({ key: "applications", code: "L4", stage: "land", label: "Applications", href: "/find/applications", kicker: "STEP 3 · YOUR APPLICATIONS", journeyStage: "apply",
    promise: "One place for every application, deadline and follow-up, so nothing slips." }),

  step({ key: "scorecard", code: "P1", stage: "plan", label: "Readiness Scorecard", href: "/journey/scorecard", kicker: "STEP 4 · YOUR SCORE", isNew: true, membersOnly: true,
    promise: "See what a curator would see, and the three fixes that matter most." }),
  step({ key: "visibility", code: "P2", stage: "plan", label: "Visibility Score", href: "/journey/visibility", kicker: "STEP 4 · WHAT CURATORS FIND", isNew: true, membersOnly: true,
    promise: "Curators look you up before they invite you. Check what they find." }),
  step({ key: "plan30", code: "P3", stage: "plan", label: "30-Day Stage Plan", href: "/journey/plan", kicker: "STEP 4 · YOUR 30 DAYS", isNew: true, membersOnly: true,
    promise: "Four small weeks, aimed at your weakest spot first." }),
  step({ key: "journey", code: "P4", stage: "plan", label: "Your journey", href: "/journey", kicker: "STEP 4 · YOUR JOURNEY", counted: false,
    promise: "The whole road on one page. No step is locked." }),

  step({ key: "whats_new", code: "K1", stage: "current", label: "What's new", href: "/journey/whats-new", kicker: "STEP 5 · WHAT'S NEW", counted: false, isNew: true, membersOnly: true,
    promise: "Drop in a win or a mention when it happens. It becomes a story you can use." }),
  step({ key: "launch", code: "K2", stage: "current", label: "Launch plan", href: "/amplify/launch", kicker: "STEP 5 · YOUR LAUNCH", journeyStage: "amplify",
    promise: "The first two weeks after your talk goes live matter most." }),
];

export const stepByKey = (key: StepKey): StepDef => STEPS.find((s) => s.key === key)!;

// Every step whose switch is on, counted or not, in rail order.
export function enabledSteps(flags: readonly string[]): StepDef[] {
  return STEPS.filter((s) => !s.flag || flags.includes(s.flag));
}

// The step a screen belongs to: its own address first, then the longest step address it sits under, so
// /find/idea-lab/<id> is still "Your idea". /journey matches only itself: the pages under it (the printable checklist)
// are screens of their own. Null for tools and pages that are not a step.
export function stepForPath(pathname: string): StepDef | null {
  const path = pathname.split(/[?#]/)[0].replace(/\/+$/, "") || "/";
  const exact = STEPS.find((s) => s.href === path);
  if (exact) return exact;
  return STEPS.filter((s) => s.key !== "journey" && path.startsWith(s.href + "/")).sort((a, b) => b.href.length - a.href.length)[0] ?? null;
}
