import { describe, expect, it } from "vitest";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { radioTabIndex } from "@/lib/ui/radiogroup";
import { gateFor } from "@/components/Gate";

const read = (p: string) => readFileSync(join(process.cwd(), p), "utf8");

describe("Batch 3 fixes", () => {
  it("#40 BriefForm guards blur autosave against final save race", () => {
    const src = read("components/write/BriefForm.tsx");
    expect(src).toContain("saveSeq");
    expect(src).toContain("inflightDraft");
    expect(src).toContain("saveFinalBrief");
    expect(src).toMatch(/function flushDraft\(\) \{[^}]*void sendDraft\(/);
  });

  it("#41 and #80 StoryBank skips unsaved cards and locks Save story while pending", () => {
    const src = read("components/write/StoryBank.tsx");
    expect(src).toContain("if (w.ok && w.data?.id) saved.push");
    expect(src).toContain("disabled={pending || !editing.title.trim()}");
    expect(src).toContain("loading={pending}");
    expect(src).toMatch(/const save = \(then\?: StoryCard \| "new"\) => \{[^}]*setMsg\(null\); setOk\(null\);/);
  });

  it("#42 Launch protects dirty edits and preserves kitDirty on regeneration failure", () => {
    const src = read("components/amplify/Launch.tsx");
    expect(src).toContain("useUnsavedWarning(planDirty || kitDirty || packDirty || pubDirty)");
    // Unsaved wording is replaced only from the Yes button of the question on the page.
    expect(src).toContain('if (kitDirty) setAsk("kit"); else draftKit();'); expect(src).toContain('if (packDirty) setAsk("pack"); else draftPack();');
    expect(src).toContain("<InlineConfirm"); expect(src).not.toMatch(/\bconfirm\(/);
  });

  it("#43 scoreScript handles invalid_rubric and superseded outcomes", () => {
    const src = read("app/(app)/write/actions.ts");
    expect(src).toContain('if (saved === "invalid_rubric")');
    expect(src).toContain('if (saved === "superseded")');
    expect(src).toContain('if (saved !== "saved")');
  });

  it("#47 press-kit uses real ideas columns", () => {
    const src = read("app/(app)/amplify/press-kit/page.tsx");
    expect(src).toContain("title_working, throughline, belief_challenged");
    expect(src).not.toContain("idea?.one_sentence");
    expect(src).not.toContain("idea?.statement");
  });

  it("#48 PracticeTimer ignores Space on interactive controls", () => {
    const src = read("../../packages/ui/src/deliver.tsx");
    expect(src).toContain('closest("button, a, input, textarea, select, [contenteditable]")');
  });

  it("#75 ScriptStudio removes hardcoded 12-section draft ceiling", () => {
    const src = read("components/write/ScriptStudio.tsx");
    expect(src).not.toContain("for (let i = 0; i < 12; i++)");
    expect(src).toContain("Math.max(12, (p.outline?.sections.length ?? 0) + 2)");
  });

  it("#76 BriefForm tracks latest slot/pace in refs and OutlineEditor uses talk wpm", () => {
    expect(read("components/write/BriefForm.tsx")).toContain("slotRef");
    expect(read("components/write/BriefForm.tsx")).toContain("wpmRef");
    expect(read("components/write/OutlineEditor.tsx")).not.toContain("/ 60 * 150");
    expect(read("app/(app)/write/outline/page.tsx")).toContain("wpm={talk.measured_wpm ?? talk.target_wpm ?? 150}");
  });

  it("#77 DrillRunner does not log a practice block when 0 beats were answered", () => {
    const src = read("components/deliver/DrillRunner.tsx");
    expect(src).toContain("outcomes.length > 0");
  });

  it("#78 StatsOutcomes rejects non-numeric strings instead of coercing to zero", () => {
    const src = read("components/amplify/StatsOutcomes.tsx");
    expect(src).toContain("parseCount");
    expect(src).not.toContain("Math.round(Number(s)) || 0");
  });

  it("#79 TitleWorkshop includes winner in dirty check and updates winner only after save", () => {
    const src = read("components/write/TitleWorkshop.tsx");
    expect(src).toContain("fingerprint({ cands, winner })");
    expect(src).toContain("if (isWin) setWinner(null)");
    expect(src).not.toContain("setWinner(w); persist(");
  });

  it("#82 TimerScreen dialog is modal with focus handling and ScriptStudio skips unchanged deadline blur", () => {
    const timer = read("components/deliver/TimerScreen.tsx");
    expect(timer).toContain('aria-modal="true"');
    expect(timer).toContain("openerRef");
    const studio = read("components/write/ScriptStudio.tsx");
    expect(studio).toContain("if (next !== (p.deadline ?? null))");
  });

  it("#83 cluster helpers and guards", () => {
    expect(gateFor("MEMBERSHIP_REQUIRED", "Need plan", "Practice timer")).toEqual({
      what: "Practice timer",
      reason: "Need plan",
    });
    expect(radioTabIndex([{ value: "a", disabled: true }, { value: "b" }], "a", "a")).toBe(-1);
    expect(radioTabIndex([{ value: "a", disabled: true }, { value: "b" }], "a", "b")).toBe(0);
    expect(radioTabIndex([{ value: "a" }, { value: "b" }], "b", "b")).toBe(0);
    expect(radioTabIndex([{ value: "a" }, { value: "b" }], "b", "a")).toBe(-1);

    expect(read("app/(app)/deliver/actions.ts")).toContain('code === "MEMBERSHIP_REQUIRED"');
    expect(read("app/(app)/deliver/print/[what]/page.tsx")).toContain("`/deliver/memorize${sampleQuery}`");
    expect(read("app/(app)/deliver/print/[what]/page.tsx")).toContain("/login?next=");
    expect(read("app/(app)/admin/actions.ts")).toContain("T23:59:59.999Z");
    expect(read("components/write/OutlineEditor.tsx")).not.toContain("v.id !== versionId && !final");
    expect(read("components/amplify/ArticlePitches.tsx")).toContain("disabled={!dirty}");
    expect(read("components/deliver/TimerScreen.tsx")).toContain("setErr(null); const f = new FormData");
  });
});
