import { describe, expect, it } from "vitest";
import { PAPER_MM, PRINT, PRINT_CSS, printHeightPt, printableHeightPt } from "@/lib/journey/printLayout";
import { buildChecklist } from "@/lib/journey/checklist";
import { computeJourney } from "@/lib/journey/recommender";
import { JOURNEY_STATES } from "./helpers/tour-dom";

// A1-M15: the full checklist fits one Letter page and one A4 page, whatever text size is set on screen.
describe("A1-M15: the printed checklist is one page", () => {
  const input = JOURNEY_STATES.emptyActive;
  const steps = buildChecklist(input, computeJourney(input));

  it("the constants describe the real sheet: seven steps and fifteen tasks", () => {
    expect(steps).toHaveLength(PRINT.stepCount);
    expect(steps.flatMap((s) => s.items)).toHaveLength(PRINT.taskCount);
  });
  it("the total height is under the printable height of Letter and of A4", () => {
    const total = printHeightPt();
    expect(total).toBeCloseTo(693.5, 1);
    expect(total).toBeLessThan(printableHeightPt(PAPER_MM.letter));
    expect(total).toBeLessThan(printableHeightPt(PAPER_MM.a4));
  });
  it("the page margin in the CSS is the one the sum uses", () => {
    expect(PRINT_CSS).toContain(`@page { margin: ${PRINT.marginMm}mm; }`);
  });
  it("sizes are in pt, never under 9pt, and the boxes keep a visible outline without a background", () => {
    const sizes = [...PRINT_CSS.matchAll(/font-size: ([\d.]+)pt/g)].map((m) => Number(m[1]));
    expect(sizes.length).toBeGreaterThan(4);
    expect(Math.min(...sizes)).toBeGreaterThanOrEqual(9);
    expect(PRINT_CSS).not.toMatch(/font-size: [\d.]+r?em/);
    expect(PRINT_CSS).toMatch(/\.print-box \{ border: 1\.25pt solid #000 !important; background: transparent/);
    expect(PRINT_CSS).toContain("box-shadow: none");
    expect(PRINT_CSS).toContain("nav, header, aside, footer, .no-print { display: none !important; }");
  });
  it("has no em dash", () => { expect(PRINT_CSS).not.toContain(String.fromCharCode(0x2014)); });
});
