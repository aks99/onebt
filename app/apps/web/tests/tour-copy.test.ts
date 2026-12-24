import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { describe, expect, it } from "vitest";
import { PRODUCT_NAME } from "@/lib/product";
import {
  firstNameOf,
  resolveStep,
  TOUR_BACK_LABEL,
  TOUR_CLOSE_LABEL,
  TOUR_DIALOG_LABEL,
  TOUR_PREVIEW_LABEL,
  TOUR_REPLAY_ACTION,
  TOUR_REPLAY_BODY,
  TOUR_REPLAY_HEADING,
  TOUR_SKIP_LABEL,
  TOUR_STEPS,
} from "@/lib/tour/copy";

function loadBannedPhrases(): string[] {
  const src = readFileSync(resolve(process.cwd(), "../../tools/copy-lint/check.mjs"), "utf8");
  const match = src.match(/const banned = (\[[^\]]+\]);/);
  return match ? (JSON.parse(match[1]) as string[]) : [];
}

function checkCopyRules(text: string, banned: string[]): string[] {
  const issues: string[] = [];
  if (text.includes("\u2014")) issues.push("em dash");
  if (text.includes("\u2013")) issues.push("en dash");
  if (/[A-Za-z0-9]!(?=["'\s]|$)/.test(text)) issues.push("exclamation mark");
  for (const phrase of banned) {
    if (text.toLowerCase().includes(phrase.toLowerCase())) issues.push(`banned:${phrase}`);
  }
  if (/\bunlock(s|ing|ed)?\s+(your|the\s+(power|potential|secret)|new|growth|success|full)/i.test(text)) {
    issues.push("buzzword:unlock");
  }
  if (/\b(listen|listening|record your voice|speak to the app|microphone)\b/i.test(text)) {
    issues.push("speech-claim");
  }
  return issues;
}

describe("tour copy and dots contract", () => {
  it("has seven ordered cards with exact (on, now, hollow) bar counts (Medium #12)", () => {
    expect(TOUR_STEPS).toHaveLength(7);
    for (let i = 0; i < 7; i++) {
      const r = resolveStep(i, { firstName: "Ash", nextStep: "Write your brief" });
      expect(r.dotsTotal).toBe(7);
      expect(r.dotsOn).toBe(i);
      expect(r.dotsNow).toBe(i);
      // Verify exact counts for i < dotsOn (on), i === dotsNow (now), remaining (hollow)
      let on = 0;
      let now = 0;
      let hollow = 0;
      for (let d = 0; d < r.dotsTotal; d++) {
        if (d < r.dotsOn) on++;
        else if (d === r.dotsNow) now++;
        else hollow++;
      }
      expect(on).toBe(i);
      expect(now).toBe(1);
      expect(hollow).toBe(6 - i);
      expect(r.label).toBe(i === 0 ? "Quick tour" : `${i} of 6`);
      // Every card can be left and every card after the first can go back, so touch needs no keyboard (finding 39).
      expect(r.showSkip).toBe(true);
      expect(r.skipLabel).toBe(i < 6 ? TOUR_SKIP_LABEL : TOUR_CLOSE_LABEL);
      expect(r.showBack).toBe(i >= 1);
      expect(r.announce).not.toContain("Step 0");
      if (i === 0) expect(r.announce).not.toContain("Step ");
      else expect(r.announce).toContain(`Step ${i} of 6.`);
    }
  });

  it("passes all copy-lint rules and has no speaking/listening claims", () => {
    const banned = loadBannedPhrases();
    expect(banned.length).toBeGreaterThan(0);

    const strings = [
      TOUR_DIALOG_LABEL,
      TOUR_SKIP_LABEL,
      TOUR_CLOSE_LABEL,
      TOUR_BACK_LABEL,
      TOUR_PREVIEW_LABEL,
      TOUR_REPLAY_HEADING,
      TOUR_REPLAY_BODY,
      TOUR_REPLAY_ACTION,
    ];
    for (let i = 0; i < 7; i++) {
      const r = resolveStep(i, { firstName: "Ash", nextStep: "Do one step" });
      strings.push(r.label, r.title, ...r.lines, r.primary, r.announce);
    }

    for (const s of strings) {
      expect(checkCopyRules(s, banned), `failed copy rules for: ${s}`).toEqual([]);
    }
  });

  it("stays within word budget for the 30-second tour", () => {
    let total = 0;
    for (const step of TOUR_STEPS) {
      const words = [step.title, ...step.lines]
        .join(" ")
        .replaceAll("{firstName}", "Ash")
        .replaceAll("{product}", PRODUCT_NAME)
        .trim()
        .split(/\s+/)
        .filter(Boolean).length;
      expect(words).toBeLessThanOrEqual(23);
      total += words;
    }
    expect(total).toBeLessThanOrEqual(105);
  });

  it("handles firstNameOf edge cases and finish card fallback", () => {
    expect(firstNameOf("Ash Goel")).toBe("Ash");
    expect(firstNameOf("  Priya  ")).toBe("Priya");
    expect(firstNameOf(null)).toBeNull();
    expect(firstNameOf("   ")).toBeNull();
    expect(firstNameOf("A".repeat(25))).toBeNull();

    expect(resolveStep(0, { firstName: null, nextStep: null }).title).toBe("Welcome.");
    expect(resolveStep(0, { firstName: "A".repeat(25), nextStep: null }).title).toBe("Welcome.");
    expect(resolveStep(6, { firstName: null, nextStep: null }).lines).toEqual([
      "Your next step is waiting on Today.",
    ]);
    const longTitle = "W".repeat(120);
    expect(resolveStep(6, { firstName: null, nextStep: longTitle }).emphasis).toBe(longTitle);
  });

  it("never hard-codes the literal product name in lib/tour/copy.ts", () => {
    const src = readFileSync(resolve(process.cwd(), "lib/tour/copy.ts"), "utf8");
    expect(src).not.toContain(PRODUCT_NAME);
  });
});
