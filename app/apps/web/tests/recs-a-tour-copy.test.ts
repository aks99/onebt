import { describe, expect, it } from "vitest";
import { resolveStep, TOUR_REPLAY_BODY, TOUR_STEPS } from "@/lib/tour/copy";

describe("Quick Tour copy is calm", () => {
  const cards = Array.from({ length: TOUR_STEPS.length }, (_, i) => resolveStep(i, { firstName: "Ash", nextStep: "Write your brief" }));
  it("puts no time on the member and does not hurry them", () => {
    const all = [TOUR_REPLAY_BODY, ...cards.flatMap((c) => [c.title, ...c.lines])].join(" ");
    expect(all).not.toMatch(/\bseconds?\b|\bminutes?\b|\bquick(ly)?\b|\bhurry\b|\bfast\b/i);
  });
  it("speaks in full sentences", () => {
    for (const c of cards) for (const line of c.lines) expect(line, line).toMatch(/^[A-Z].*[.:]$/);
    expect(TOUR_REPLAY_BODY).toMatch(/^[A-Z].*\.$/);
  });
});
