import Link from "next/link";
import { CHANGE_ANSWERS_HREF, ONBOARDING_STEP_NAME, onboardingSteps, stepLine, type OnboardingStep } from "@/lib/onboarding/steps";
import type { TalkPath } from "@/lib/journey/recommender";

// "Step 2 of 5: Share your background", with every step named under it. The names wrap on one or two lines, so they
// never push the form down a phone screen. Done and current say so in words, not in color alone.
export function StepLine({ path, current, canChange = false }: { path: TalkPath | null | undefined; current: OnboardingStep; canChange?: boolean }) {
  const steps = onboardingSteps(path);
  const at = steps.indexOf(current);
  return (
    <div data-step-line className="flex flex-col gap-1">
      <p className="t-body font-[500]!" aria-live="polite">{stepLine(path, current)}</p>
      {path && (
        <ol aria-label="All steps" className="flex flex-wrap gap-x-4 gap-y-1 t-compact text-[var(--text-secondary)]">
          {steps.map((s, i) => (
            <li key={s} aria-current={s === current ? "step" : undefined} className={s === current ? "font-medium text-[var(--text)]" : undefined}>
              {i + 1}. {ONBOARDING_STEP_NAME[s]}{i < at ? " · Done" : s === current ? " · You are here" : ""}
            </li>
          ))}
        </ol>
      )}
      {/* Step 1 can be opened again, with the saved answers filled in, until onboarding is finished. */}
      {canChange && <Link href={CHANGE_ANSWERS_HREF} className="inline-flex min-h-11 items-center self-start t-compact underline">Change my answers</Link>}
    </div>
  );
}
