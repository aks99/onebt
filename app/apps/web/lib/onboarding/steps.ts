import type { TalkPath } from "@/lib/journey/recommender";

// The onboarding steps for each path, and the words that name them. Pure, so the server page and the client forms
// always agree on "Step 2 of 5".

export type OnboardingStep = "path" | "spark" | "pick" | "events" | "expect";

export const ONBOARDING_STEP_NAME: Record<OnboardingStep, string> = {
  path: "About you",
  spark: "Share your background",
  pick: "Choose your idea",
  events: "Save events you like (optional)",
  expect: "What to expect",
};

export function onboardingSteps(path: TalkPath | null | undefined): OnboardingStep[] {
  if (path === "published") return ["path", "expect"];
  if (path === "invited") return ["path", "spark", "pick", "expect"];
  return ["path", "spark", "pick", "events", "expect"];
}

/** "Step 2 of 5: Share your background". Before a path is chosen the total is not known yet, so it is left out. */
export function stepLine(path: TalkPath | null | undefined, current: OnboardingStep): string {
  const steps = onboardingSteps(path);
  const n = Math.max(0, steps.indexOf(current)) + 1;
  return `Step ${n}${path ? ` of ${steps.length}` : ""}: ${ONBOARDING_STEP_NAME[current]}`;
}

/** The button that ends a step: "Continue to Step 2: Share your background". */
export function continueLabel(path: TalkPath | null | undefined, current: OnboardingStep): string {
  if (!path) return "Continue";
  const steps = onboardingSteps(path);
  const next = steps[steps.indexOf(current) + 1];
  return next ? `Continue to Step ${steps.indexOf(next) + 1}: ${ONBOARDING_STEP_NAME[next]}` : "Continue";
}

/** Where a saved "Change my answers" form goes next. Published has only "What to expect" after it; the other paths
 *  resolve from what exists (spark, pick), so the page decides. */
export function afterAnswersHref(path: TalkPath): string {
  return path === "published" ? "/onboarding?step=expect" : "/onboarding";
}

export const CHANGE_ANSWERS_HREF = "/onboarding?step=answers";

/** Said when the database refuses to move the talk to another path. The other answers were already saved. */
export const PATH_CHANGE_MESSAGE = "Your other answers were saved. Your starting point could not be changed, because you have already begun work that depends on it. It stays as it was.";
