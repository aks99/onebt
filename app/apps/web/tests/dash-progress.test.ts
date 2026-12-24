import { existsSync, readFileSync } from "node:fs";
import { resolve } from "node:path";
import { describe, expect, it } from "vitest";
import {
  PILLARS,
  pillarProgress,
  pipelineGroups,
  readinessItems,
  sentCount,
  STAGE_HREF,
  summarizePath,
  upNext,
} from "@/lib/journey/progress";
import { computeJourney } from "@/lib/journey/recommender";
import { JOURNEY_STATES } from "./helpers/tour-dom";

const WEB_ROOT = process.cwd();

describe("dashboard progress invariants", () => {
  it("pillar done counts always sum to path done count with totals 3, 1, 2, 1", () => {
    for (const [name, input] of Object.entries(JOURNEY_STATES)) {
      const stages = computeJourney(input);
      const summary = summarizePath(stages);
      const pillars = pillarProgress(stages);
      expect(pillars.map((p) => p.total), name).toEqual([3, 1, 2, 1]);
      expect(pillars.reduce((acc, p) => acc + p.done, 0), name).toBe(summary.done);
    }
  });

  it("handles allDone and empty arrays safely in summarizePath and upNext", () => {
    expect(summarizePath([])).toEqual({ done: 0, total: 0, hereIndex: -1, here: null, allDone: true });
    const allDoneStages = computeJourney(JOURNEY_STATES.allDone);
    expect(summarizePath(allDoneStages).allDone).toBe(true);
    expect(summarizePath(allDoneStages).here).toBeNull();
    expect(upNext(allDoneStages)).toEqual([]);

    const emptyStages = computeJourney(JOURNEY_STATES.emptyActive);
    expect(upNext(emptyStages).map((u) => u.number)).toEqual([2, 3, 4]);
  });

  it("matches sentCount against computeJourney Apply note on apply path (Medium #19)", () => {
    for (const [name, input] of Object.entries(JOURNEY_STATES)) {
      if (input.path !== "apply") continue;
      const applyStage = computeJourney(input).find((s) => s.stage === "apply");
      expect(applyStage?.note.startsWith(`${sentCount(input.applications)} sent`), name).toBe(true);
    }
  });

  it("pipelineGroups counts sum to applications length and show reapply/withdrawn only when non-zero", () => {
    const base = pipelineGroups([{ status: "drafting" }, { status: "applied" }]);
    expect(base.find((g) => g.label === "reapply")).toBeUndefined();
    expect(base.find((g) => g.label === "withdrawn")).toBeUndefined();
    expect(base.reduce((s, g) => s + g.count, 0)).toBe(2);

    const allStatuses = ["planned", "researching", "drafting", "ready", "applied", "follow_up_due", "interview", "accepted", "declined", "reapply", "withdrawn"];
    const apps = allStatuses.map((status) => ({ status }));
    const groups = pipelineGroups(apps);
    expect(groups.find((g) => g.label === "reapply")?.count).toBe(1);
    expect(groups.find((g) => g.label === "withdrawn")?.count).toBe(1);
    expect(groups.reduce((s, g) => s + g.count, 0)).toBe(apps.length);
  });

  it("PILLARS match AppShell ITEMS labels, glyphs, and hrefs", () => {
    const shell = readFileSync(resolve(WEB_ROOT, "components/AppShell.tsx"), "utf8");
    for (const p of PILLARS) {
      expect(shell).toContain(`href: "${p.href}", label: "${p.label}"`);
      expect(shell).toContain(`glyph: "${p.glyph}"`);
    }
  });

  it("every STAGE_HREF, pillar href, and readiness href resolves to an app/(app) page.tsx", () => {
    const hrefs = new Set<string>([
      ...Object.values(STAGE_HREF),
      ...PILLARS.map((p) => p.href),
      ...readinessItems(JOURNEY_STATES.emptyActive).map((r) => r.href),
    ]);
    for (const href of hrefs) {
      const pagePath = resolve(WEB_ROOT, "app/(app)", href.replace(/^\//, ""), "page.tsx");
      expect(existsSync(pagePath), `Missing route for ${href}: ${pagePath}`).toBe(true);
    }
  });
});
