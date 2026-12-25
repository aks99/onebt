import { readdirSync, readFileSync, statSync } from "node:fs";
import { join, relative } from "node:path";
import { describe, expect, it } from "vitest";
import { AUTOSAVE_NOTE, AI_FAILED, GENERIC_ERROR } from "@/lib/ui/copy";

// The words of the UX upgrade. The old jargon must not creep back into the member screens.

const root = process.cwd();
const read = (f: string) => readFileSync(join(root, f), "utf8");
const files: string[] = [];
const walk = (dir: string) => { for (const n of readdirSync(join(root, dir))) { const p = join(dir, n); if (statSync(join(root, p)).isDirectory()) walk(p); else if (/\.tsx?$/.test(n)) files.push(relative(root, join(root, p))); } };
walk("components"); walk("app");
const STAFF = /^components\/(admin|curate)\/|^app\/\(app\)\/(admin|curate)\/|^app\/dev\//;
const member = files.filter((f) => !STAFF.test(f));

describe("plain words on the member screens", () => {
  it.each([
    [">Track<"], [">Tracked<"], ["Steer (optional)"], ['title: "Throughline"'], [">Candidates<"], ["New batch"], ["Idea batches"], ["PIPELINE"], ["Open Targets"],
    ["That didn't work"], ["verify: last checked"], ["Highest-leverage"], ["De-pitch"], ["Slot (minutes)"], [">Regenerate<"], ["rehearsal baseline</Button>"], ["your Targets"],
  ])("%s is gone", (old) => {
    expect(member.filter((f) => read(f).includes(old))).toEqual([]);
  });
  it("no credit count is shown, and pace is in words", () => {
    expect(read("components/amplify/Launch.tsx")).not.toMatch(/credits?\b/i);
    expect(read("components/deliver/TimerScreen.tsx")).not.toMatch(/\bwpm\b(?=[ <)][^=:]*<\/)/);
    expect(read("components/deliver/TimerScreen.tsx")).toContain("Target pace (words a minute, 110 to 190)");
  });
  it("a level says out of how many", () => {
    for (const f of member) expect(read(f), f).not.toMatch(/>L\{|`L\$\{| L\{s\.level\}/);
  });
  it("the navigation keeps the main path in order, marked main and without numbers (P1-M2)", () => {
    const shell = read("components/AppShell.tsx");
    ["Idea Lab", "Event Finder", "Saved events", "Pitch Pack", "Applications"].forEach((label, i) => expect(shell).toContain(`label: "${label}", main: true }`));
    expect(shell).toContain("More tools");
  });
  it("AI redo questions are on the page; only deletions still use the browser's dialog", () => {
    for (const f of ["components/amplify/Launch.tsx", "components/amplify/ClipsQuotes.tsx", "components/amplify/ArticlePitches.tsx", "components/deliver/Memorize.tsx", "components/pipeline/PitchStudio.tsx"]) {
      expect(read(f), f).toContain("<InlineConfirm"); expect(read(f), f).not.toMatch(/\bconfirm\(/);
    }
  });
  it("buttons explain themselves in text, not in a hover title", () => {
    for (const f of ["components/events/EventCard.tsx", "components/write/ScriptStudio.tsx", "components/write/OutlineEditor.tsx"]) expect(read(f), f).not.toMatch(/<(Button|button|a)[^>]* title=/);
  });
});

describe("every screen on the main path", () => {
  const SCREENS: [string, string][] = [
    ["app/(app)/find/idea-lab/page.tsx", "Read the five ideas that come back."], ["components/idea-lab/IdeaCardDetail.tsx", "You can unlock it later."], ["app/(app)/find/events/page.tsx", "Look through the events under Apply."],
    ["app/(app)/find/targets/page.tsx", "These are the events you saved for later."], ["components/pipeline/PitchStudio.tsx", "Press Draft my Pitch Pack with our system."], ["components/write/BriefForm.tsx", "Answer the six questions in your own words."],
    ["components/write/OutlineEditor.tsx", "Press Draft my outline with our system."], ["components/write/ScriptStudio.tsx", "Press Draft my script with our system."], ["components/deliver/Memorize.tsx", "Press Build the beat map."],
    ["components/deliver/TimerScreen.tsx", "Choose Count-up for your first run."], ["components/amplify/Launch.tsx", "Tell us where your talk stands."],
  ];
  it.each(SCREENS)("%s says what to do and what comes next", (file, step) => {
    const src = read(file);
    expect(src).toContain("<WhatToDo steps={["); expect(src).toContain(step); expect(src).toContain("<StepFooter");
  });
  it("Human reviews says what to do", () => { expect(read("app/(app)/reviews/page.tsx")).toContain("<WhatToDo steps={["); });
});

describe("the parked and locked wording", () => {
  it("is as it was", () => {
    expect(read("lib/onboarding/landing.ts")).toContain('TOUR_TODAY_LANDING_SINCE = "SET-IN-STEP-0"');
    expect(read("lib/legal/content.ts")).toContain("Nothing is recorded: no voice, face or video.");
  });
});

describe("house style in the shared copy", () => {
  it("has no dashes used as punctuation", () => {
    // Built from character codes so this file passes the same rule.
    const dash = new RegExp(`[${String.fromCharCode(8211, 8212)}]| -- `);
    for (const f of ["lib/ui/copy.ts", "lib/ui/textSize.ts", "lib/journey/guide.ts", "lib/journey/checklist.ts", "lib/onboarding/steps.ts", "lib/tour/copy.ts", "lib/pipeline/steps.ts", "lib/catalogue/labels.ts"]) expect(read(f), f).not.toMatch(dash);
  });
  it("an error says nothing was lost and what to do next", () => {
    for (const text of [GENERIC_ERROR, AI_FAILED]) expect(text).toMatch(/Nothing was lost.*Please try again in a moment\.$/);
    expect(AUTOSAVE_NOTE).toContain("saved as you go");
  });
});
