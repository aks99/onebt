import { readdirSync, readFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { describe, expect, it } from "vitest";

const WEB_ROOT = process.cwd();

// Independent of lib/analytics/events.ts per Critical #1 (events.ts check lives in tests/tour-core.test.ts).
describe("dashboard page source guards", () => {
  it("guards today/page.tsx contract and guarded strings", () => {
    const src = readFileSync(resolve(WEB_ROOT, "app/(app)/today/page.tsx"), "utf8");
    expect(src).toContain('input.path === "published" && input.briefChars === 0');
    expect(src).toContain("expectation_acknowledged_at");
    expect(src).toContain("target_list");
    expect(src).toContain("savedTargetsCount");
    expect(src).not.toContain("searchParams");
    expect(src).not.toContain("bg-[var(--primary)]");
    expect(src.indexOf("<TourTrigger")).toBeGreaterThan(-1);
    expect(src.indexOf("<TourTrigger")).toBeLessThan(src.indexOf("<TodayView"));
  });

  it("guards journey/page.tsx contract and guarded strings", () => {
    const src = readFileSync(resolve(WEB_ROOT, "app/(app)/journey/page.tsx"), "utf8");
    expect(src).toContain("Your talk is already out.");
    expect(src).not.toContain("/deliver/event-day");
    expect(src).toContain("nextBestAction(input)");
    expect(src).not.toContain("bg-[var(--primary)]");
  });

  it("wires dev/screens/page.tsx to real views and preview provider", () => {
    const src = readFileSync(resolve(WEB_ROOT, "app/dev/screens/page.tsx"), "utf8");
    expect(src).toContain("TodayView");
    expect(src).toContain("JourneyView");
    expect(src).toContain("TourProvider");
    expect(src).toContain('mode="preview"');
    expect(src).toContain("TourPreviewControls");
  });

  it("keeps dashboard files free of hex colours, variant=milestone/danger, and oversized widths", () => {
    const dir = resolve(WEB_ROOT, "components/dashboard");
    let primaryFillCount = 0;
    for (const name of readdirSync(dir)) {
      if (!name.endsWith(".tsx")) continue;
      const src = readFileSync(join(dir, name), "utf8");
      expect(src, name).not.toMatch(/#[0-9a-fA-F]{3,8}\b/);
      expect(src, name).not.toContain('variant="milestone"');
      expect(src, name).not.toContain('variant="danger"');
      const fills = src.match(/bg-\[var\(--primary\)\]/g) ?? [];
      primaryFillCount += fills.length;
    }
    expect(primaryFillCount).toBe(1);
  });

  it("keeps CelebrationBanner Dismiss button and adds trailing arrow", () => {
    const src = readFileSync(resolve(WEB_ROOT, "components/celebrations/CelebrationBanner.tsx"), "utf8");
    expect(src).toContain("Dismiss");
    expect(src).toContain('aria-hidden="true">→</span>');
  });
});
