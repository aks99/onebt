import { afterEach, describe, expect, it, vi } from "vitest";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { callPhase2bAi, postPhase2b } from "@/lib/phase2b-client";
import { postAi, postAmplify } from "@/lib/phase2-client";
import { lockCheck, type ScriptRubric } from "@/lib/write/rules";

const src = (p: string) => readFileSync(join(__dirname, "..", p), "utf8");
const stub = (status: number, body: unknown) => vi.stubGlobal("fetch", vi.fn(async () => ({ ok: status < 400, status, json: async () => body })));
afterEach(() => vi.unstubAllGlobals());

describe("a free member on a member tool is told why (audit 9)", () => {
  it("the member-only refusal is a plain sentence in all four helpers, never the general failure line", async () => {
    stub(403, { error: "MEMBERSHIP_REQUIRED" });
    for (const r of [await postAi("clip_plan", "t"), await postAmplify("slides_checklist", "t", {}), await postPhase2b({ kind: "one_sheet", talkId: "t" }), await callPhase2bAi("story_extract", "t", {})]) {
      const message = (r as { message?: string }).message ?? "";
      expect(r.ok).toBe(false);
      expect(message).toContain("member tool");
      expect(message).not.toContain("That did not go through");
    }
  });
  it("a server message still wins, and an unknown code keeps the general line", async () => {
    stub(402, { error: "ALLOWANCE_EXHAUSTED", message: "You have used this month's 5." });
    expect((await postAi("clip_plan", "t")).message).toBe("You have used this month's 5.");
    stub(500, { error: "SOMETHING_ELSE" });
    expect((await postAmplify("clip_plan", "t", {})).message).toBe("That did not go through. Nothing was lost. Please try again in a moment.");
  });
  it("the shell shows the notice on the member tools when the member has no access", () => {
    const shell = src("components/AppShell.tsx");
    expect(shell).toContain("!memberAccess && MEMBER_TOOL_PATHS.includes(path)");
    expect(src("app/(app)/layout.tsx")).toContain("memberAccess={!!memberAccess}");
  });
  it("Deliver says the member's own script needs a membership instead of 'when your script is locked'", () => {
    expect(src("components/deliver/Memorize.tsx")).toContain("Your script is locked; your own beat map and drills are part of membership");
    expect(src("app/(app)/deliver/memorize/page.tsx")).toContain("hasMemberAccess={ctx.hasMemberAccess}");
    expect(src("app/(app)/deliver/timer/page.tsx")).toContain("hasMemberAccess={ctx.hasMemberAccess}");
  });
});

describe("the script rubric label follows the scores (audit 9)", () => {
  it("lock gate label comes from the levels, not from the model's own yes or no", () => {
    const rubric = { scores: [1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11].map((n) => ({ criterion: n, level: 1 as const, reason: "" })), lock_gate_passed: true, quirks: [], strongest_line: "", weakest_line: "", next_step: "" } satisfies ScriptRubric;
    expect(lockCheck(rubric).failing.length).toBeGreaterThan(0);
    const studio = src("components/write/ScriptStudio.tsx");
    expect(studio).toContain('lock.failing.length === 0 ? "Ready to lock" : "not ready to lock"');
    expect(studio).not.toContain("p.rubric.lock_gate_passed ?");
  });
});

describe("clips and quotes accept the script the screen offers (audit 9)", () => {
  it("the latest draft is accepted while nothing is locked; only a talk with no script text is refused", () => {
    const r = src("app/api/ai/[action]/route.ts");
    expect(r).toContain('if (!script.text.trim()) return { ok: false, code: "NO_SCRIPT"');
    expect(r).not.toContain("!script.locked || !script.text.trim()");
  });
});

describe("smaller rules (audit 9)", () => {
  it("personalizing is closed once the application is sent", () => {
    expect(src("components/pipeline/ApplicationDetail.tsx")).toContain("disabled={!researchDone || !hasPack || pending || sent}");
  });
  it("theme tags outside the controlled vocabulary are dropped", () => {
    expect(src("app/(app)/curate/actions.ts")).toContain("filter((t) => TAXONOMY.includes(t))");
  });
  it("the experience summary counts its own words", () => {
    expect(src("app/(app)/find/prior-stages/actions.ts")).not.toContain("wordCount: r.result.output.word_count");
  });
});
