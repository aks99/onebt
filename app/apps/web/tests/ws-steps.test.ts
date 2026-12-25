import { existsSync, readdirSync } from "node:fs";
import { join, dirname } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { describe, expect, it } from "vitest";
import { STAGES, STEPS, enabledSteps, stepByKey, stepForPath } from "@/lib/workspace/steps";

const here = dirname(fileURLToPath(import.meta.url));
interface Rule { aiProblem(code: string, opts?: { allowVendor?: boolean }): string | null }
const { aiProblem } = (await import(/* @vite-ignore */ pathToFileURL(join(here, "../../../tools/copy-lint/ai-rule.mjs")).href)) as Rule;

const APP = join(here, "..", "app", "(app)");
// Does /a/b/c resolve to a page under app/(app)? Folders in brackets match any one segment; route groups add none.
function routeExists(path: string): boolean {
  const walk = (dir: string, rest: string[]): boolean => {
    if (rest.length === 0) return existsSync(join(dir, "page.tsx"));
    const names = readdirSync(dir, { withFileTypes: true }).filter((d) => d.isDirectory()).map((d) => d.name);
    const next = names.filter((n) => n === rest[0] || /^\[[^\]]+\]$/.test(n));
    const groups = names.filter((n) => /^\(.+\)$/.test(n));
    return next.some((n) => walk(join(dir, n), rest.slice(1))) || groups.some((g) => walk(join(dir, g), rest));
  };
  const segs = path.split("/").filter(Boolean);
  return walk(APP, segs) || walk(join(APP, ".."), segs);
}

// The six screens a later batch adds. Until each exists its address may 404; every other step address must resolve.
const PENDING = ["/find/promise", "/find/avatar", "/journey/scorecard", "/journey/visibility", "/journey/plan", "/journey/whats-new"];

describe("workspace step registry", () => {
  it("has five stages in order and 16 counted steps", () => {
    expect(STAGES.map((s) => s.key)).toEqual(["start", "build", "land", "plan", "current"]);
    expect(STAGES.map((s) => s.number)).toEqual([1, 2, 3, 4, 5]);
    expect(STEPS.filter((s) => s.counted)).toHaveLength(16);
    expect(enabledSteps([]).filter((s) => s.counted)).toHaveLength(15);
    expect(enabledSteps(["story_extract"]).filter((s) => s.counted)).toHaveLength(16);
  });

  it("keeps codes unique, a letter plus a digit, and every step inside a known stage", () => {
    const codes = STEPS.map((s) => s.code);
    expect(new Set(codes).size).toBe(codes.length);
    for (const s of STEPS) { expect(s.code).toMatch(/^[A-Z]\d$/); expect(STAGES.some((g) => g.key === s.stage)).toBe(true); }
    expect(new Set(STEPS.map((s) => s.key)).size).toBe(STEPS.length);
  });

  it("starts every kicker with its stage number", () => {
    for (const s of STEPS) expect(s.kicker.startsWith(`STEP ${STAGES.find((g) => g.key === s.stage)!.number} · `), s.key).toBe(true);
  });

  it("lists exactly the new-screen steps as pending", () => {
    expect(STEPS.filter((s) => s.isNew).map((s) => s.href).sort()).toEqual([...PENDING].sort());
  });

  it("resolves every address that exists today to a page, and only the pending ones may be missing", () => {
    const missing = STEPS.filter((s) => !routeExists(s.href)).map((s) => s.href);
    expect(missing.filter((h) => !PENDING.includes(h))).toEqual([]);
    for (const h of ["/find/idea-lab", "/write/brief", "/amplify/launch", "/journey"]) expect(routeExists(h), h).toBe(true);
    expect(routeExists("/find/not-a-screen")).toBe(false);
  });

  it("writes every label, kicker and promise without an em dash, double hyphen, exclamation mark or system-wording problem", () => {
    expect(aiProblem("Our AI will write it for you")).not.toBeNull();   // the rule can fail
    for (const s of STEPS) for (const text of [s.label, s.kicker, s.promise]) {
      expect(text, s.key).not.toMatch(/\u2014|--|!/);
      expect(aiProblem(text), `${s.key}: ${text}`).toBeNull();
    }
  });

  it("flags membership-only steps and marks the optional ones", () => {
    expect(STEPS.filter((s) => s.membersOnly).map((s) => s.key)).toEqual(["promise", "stories", "avatar", "scorecard", "visibility", "plan30", "whats_new"]);
    expect(stepByKey("stories").flag).toBe("story_extract");
  });

  it("finds the step a screen belongs to, with ids, queries and trailing slashes", () => {
    expect(stepForPath("/find/idea-lab")?.key).toBe("idea");
    expect(stepForPath("/find/idea-lab/abc-123")?.key).toBe("idea");
    expect(stepForPath("/find/applications/a1/")?.key).toBe("applications");
    expect(stepForPath("/write/brief?x=1")?.key).toBe("brief");
    expect(stepForPath("/journey")?.key).toBe("journey");
    expect(stepForPath("/journey/checklist")).toBeNull();
    expect(stepForPath("/journey/scorecard/extra")?.key).toBe("scorecard");
    expect(stepForPath("/find/targets")).toBeNull();
    expect(stepForPath("/today")).toBeNull();
  });
});
