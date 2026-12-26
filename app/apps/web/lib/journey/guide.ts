import type { Stage } from "@/lib/journey/recommender";
import { STAGE_PLAIN } from "@/lib/journey/progress";

// "Where you are" for the guide bar: which of the 7 steps a screen belongs to and the next screen on the main path.
// Pure and by address only. It does not read the member's progress; Today and Journey show that.

export type StepNumber = 1 | 2 | 3 | 4 | 5 | 6 | 7;
export interface Guide {
  step: { number: StepNumber; stage: Stage; plain: string } | null;
  screen: string;
  extra: boolean;                                  // a tool beside the main path
  next: { label: string; href: string } | null;
  note: string | null;
  back: boolean;                                   // show "Back to Today"
}

const STEP_OF: Record<StepNumber, Stage> = { 1: "position", 2: "discover", 3: "apply", 4: "write", 5: "rehearse", 6: "perform", 7: "amplify" };

const TO = {
  ideaLab: { label: "Idea Lab", href: "/find/idea-lab" },
  events: { label: "Event Finder", href: "/find/events" },
  saved: { label: "Saved events", href: "/find/targets" },
  pitch: { label: "Pitch Pack", href: "/find/pitch" },
  applications: { label: "Applications", href: "/find/applications" },
  brief: { label: "Idea Brief", href: "/write/brief" },
  outline: { label: "Outline", href: "/write/outline" },
  script: { label: "Script Studio", href: "/write/script" },
  memorize: { label: "Memorize", href: "/deliver/memorize" },
  timer: { label: "Practice timer", href: "/deliver/timer" },
  launch: { label: "Launch plan", href: "/amplify/launch" },
} as const;

interface Row { step: StepNumber; screen: string; next: { label: string; href: string } | null; extra?: boolean; note?: string }

// "*" stands for one id in the address. An exact address wins over one with "*".
const ROWS: Record<string, Row> = {
  "/find/idea-lab": { step: 1, screen: "Idea Lab", next: TO.events },
  "/find/idea-lab/interview": { step: 1, screen: "Idea Interview", next: TO.ideaLab },
  "/find/idea-lab/*": { step: 1, screen: "Your idea", next: TO.ideaLab },
  "/find/promise": { step: 1, screen: "Speaker Promise", next: TO.events },
  "/find/events": { step: 2, screen: "Event Finder", next: TO.saved },
  "/find/events/*": { step: 2, screen: "Event details", next: TO.saved },
  "/find/targets": { step: 2, screen: "Saved events", next: TO.pitch },
  "/find/avatar": { step: 3, screen: "Organizer and audience", next: TO.pitch },
  "/find/pitch": { step: 3, screen: "Pitch Pack", next: TO.applications },
  "/find/applications": { step: 3, screen: "Applications", next: TO.brief },
  "/find/applications/*": { step: 3, screen: "Your application", next: TO.applications },
  "/find/prior-stages": { step: 3, screen: "Prior stages", next: TO.applications, extra: true },
  "/find/interview-prep": { step: 3, screen: "Interview prep", next: TO.applications, extra: true },
  "/find/research": { step: 3, screen: "Organizer research", next: TO.applications, extra: true },
  "/find/one-sheet": { step: 3, screen: "Speaker one-sheet", next: TO.applications, extra: true },
  "/find/stage-ladder": { step: 3, screen: "Stage ladder", next: TO.applications, extra: true },
  "/write/brief": { step: 4, screen: "Idea Brief", next: TO.outline },
  "/write/outline": { step: 4, screen: "Outline", next: TO.script },
  "/write/script": { step: 4, screen: "Script Studio", next: TO.memorize },
  "/write/factcheck": { step: 4, screen: "Fact-check", next: TO.script, extra: true },
  "/write/slides": { step: 4, screen: "Slides & Redact", next: TO.script, extra: true },
  "/write/stories": { step: 4, screen: "Story bank", next: TO.script, extra: true },
  "/write/titles": { step: 4, screen: "Titles and catchphrase", next: TO.script, extra: true },
  "/deliver/memorize": { step: 5, screen: "Memorize", next: TO.timer },
  "/deliver/drill/*": { step: 5, screen: "Drill", next: TO.memorize },
  // P1-L1: the timed run belongs to step 5, the same as the journey rule (step 5 is done once the beats are known AND a run fits).
  "/deliver/timer": { step: 5, screen: "Practice timer", next: TO.launch },
  "/amplify/launch": { step: 7, screen: "Launch plan", next: null, note: "This is the last step." },
  "/amplify/clips": { step: 7, screen: "Clips & Quotes", next: TO.launch, extra: true },
  "/amplify/press-kit": { step: 7, screen: "Press kit", next: TO.launch, extra: true },
  "/amplify/pitches": { step: 7, screen: "Pitches", next: TO.launch, extra: true },
  "/amplify/stats": { step: 7, screen: "Stats & Outcomes", next: TO.launch, extra: true },
};

const plain = (screen: string, back = true, note: string | null = null): Guide => ({ step: null, screen, extra: false, next: null, note, back });

export function guideFor(pathname: string): Guide | null {
  const path = pathname.replace(/\/+$/, "") || "/";
  if (path === "/today") return plain("Today", false, "Your next step is at the top of this page.");
  if (path === "/journey") return plain("Journey");
  if (path === "/journey/checklist") return plain("My checklist");
  // The workspace screens beside the journey map (migration 0041): covered here so the old layout still names them.
  if (path === "/journey/scorecard") return plain("Readiness Scorecard");
  if (path === "/journey/visibility") return plain("Visibility Score");
  if (path === "/journey/plan") return plain("30-Day Stage Plan");
  if (path === "/journey/whats-new") return plain("What's new");
  if (path === "/me" || path.startsWith("/me/")) return plain("My account");
  if (path === "/reviews") return plain("Human reviews");

  const parts = path.split("/");
  const row = ROWS[path] ?? (parts.length === 4 ? ROWS[`/${parts[1]}/${parts[2]}/*`] : undefined);
  if (!row) return null;                           // staff screens, printables, parked and unknown addresses
  const stage = STEP_OF[row.step];
  return {
    step: { number: row.step, stage, plain: STAGE_PLAIN[stage] },
    screen: row.screen,
    extra: !!row.extra,
    next: row.next ? { ...row.next } : null,
    note: row.note ?? null,
    back: true,
  };
}
