import { PRODUCT_NAME } from "@/lib/product";
import { TOUR_STEP_COUNT, type ResolvedStep, type TourCopyVars, type TourStep } from "@/lib/tour/types";

// All Quick Tour copy lives here. Uses PRODUCT_NAME; never hard-codes the product literal.
// Short, calm sentences that teach what the screen does not already say. No promise of how long it takes.

export const TOUR_DIALOG_LABEL = `${PRODUCT_NAME} quick tour`;
export const TOUR_SKIP_LABEL = "Skip tour";
// The last card's way out without opening the next step. By then there is nothing left to skip.
export const TOUR_CLOSE_LABEL = "Close tour";
export const TOUR_BACK_LABEL = "Back";
export const TOUR_PREVIEW_LABEL = "Preview the quick tour";
export const TOUR_REPLAY_HEADING = "Quick tour";
export const TOUR_REPLAY_BODY = `A short look around ${PRODUCT_NAME}, at your own pace.`;
export const TOUR_REPLAY_ACTION = "Take the tour";

export const TOUR_STEPS: readonly TourStep[] = [
  {
    id: "welcome",
    kind: "welcome",
    target: null,
    compactTarget: null,
    scroll: false,
    prefer: [],
    title: "Welcome, {firstName}.",
    lines: ["Here is a short look around {product}.", "You can skip it, and replay it in My account."],
    primary: "Show me around",
  },
  {
    id: "next-step",
    kind: "spotlight",
    target: "next-step",
    compactTarget: "first-task",
    scroll: true,
    prefer: ["bottom", "top", "right", "left"],
    title: "How your next step works.",
    lines: ["Deadlines come before writing.", "Press Start this step to open it."],
    primary: "Next",
  },
  {
    id: "pillars",
    kind: "spotlight",
    target: "pillars",
    compactTarget: null,
    scroll: false,
    prefer: ["right", "top", "bottom", "left"],
    title: "Four parts of your workspace.",
    lines: ["Here you find ideas and events.", "Then you write, practice and launch."],
    primary: "Next",
  },
  {
    id: "journey",
    kind: "spotlight",
    target: "journey",
    compactTarget: null,
    scroll: false,
    prefer: ["right", "top", "bottom", "left"],
    title: "Journey is your map.",
    lines: ["No step is locked.", "Open any step you like."],
    primary: "Next",
  },
  {
    id: "this-week",
    kind: "spotlight",
    target: "this-week",
    compactTarget: "this-week-title",
    scroll: true,
    prefer: ["bottom", "top", "right", "left"],
    title: "Go at your own pace.",
    lines: ["You can set a weekly goal or pause.", "A missed week is a fresh start."],
    primary: "Next",
  },
  {
    id: "saved",
    kind: "spotlight",
    target: "me",
    compactTarget: null,
    scroll: false,
    prefer: ["bottom", "left", "top", "right"],
    title: "Saving and replay.",
    lines: ["Some fields save themselves.", "Press Save when you see that button."],
    primary: "Next",
  },
  {
    id: "finish",
    kind: "finish",
    target: null,
    compactTarget: null,
    scroll: false,
    prefer: [],
    title: "You're ready.",
    lines: ["Next step:"],
    primary: "Let's go",
  },
];

export function firstNameOf(displayName: string | null | undefined): string | null {
  if (!displayName) return null;
  const first = displayName.trim().split(/\s+/)[0] ?? "";
  if (!first || first.length > 24) return null;
  return first;
}

export function resolveStep(rawIndex: number, vars: TourCopyVars): ResolvedStep {
  const index = Number.isFinite(rawIndex)
    ? Math.max(0, Math.min(TOUR_STEP_COUNT - 1, Math.trunc(rawIndex)))
    : 0;
  const step = TOUR_STEPS[index] ?? TOUR_STEPS[0];
  const label = step.kind === "welcome" ? "Quick tour" : `${index} of 6`;

  let title = step.title;
  if (step.kind === "welcome") {
    const cleanName = firstNameOf(vars.firstName);
    title = cleanName ? `Welcome, ${cleanName}.` : "Welcome.";
  }

  let lines = step.lines.map((line) => line.replaceAll("{product}", PRODUCT_NAME));
  let emphasis: string | null = null;
  if (step.kind === "finish") {
    const nextTitle = vars.nextStep?.trim() ?? "";
    if (nextTitle) {
      emphasis = nextTitle;
    } else {
      lines = ["Your next step is waiting on Today."];
    }
  }

  const spokenBody = [title, ...lines, ...(emphasis ? [emphasis] : [])].join(" ");
  const announce = step.kind === "welcome" ? spokenBody : `Step ${index} of 6. ${spokenBody}`;

  return {
    id: step.id,
    index,
    kind: step.kind,
    target: step.target,
    compactTarget: step.compactTarget,
    scroll: step.scroll,
    prefer: step.prefer,
    label,
    title,
    lines,
    emphasis,
    announce,
    primary: step.primary,
    // Every card can be left, and every card after the first can go back, without a keyboard (finding 39).
    showSkip: true,
    skipLabel: step.kind === "finish" ? TOUR_CLOSE_LABEL : TOUR_SKIP_LABEL,
    showBack: step.kind !== "welcome",
    dotsOn: index,
    dotsNow: index,
    dotsTotal: TOUR_STEP_COUNT,
  };
}
