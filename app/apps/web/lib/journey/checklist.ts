import { usDate } from "@onebigtalk/ui/src/dates";
import { LAUNCH_DONE_STEPS, briefReady, type JourneyInput, type JourneyStage, type Stage } from "@/lib/journey/recommender";
import { STAGE_IDEA, STAGE_PLAIN, isSkippedStage, sentCount } from "@/lib/journey/progress";

// The printable checklist (/journey/checklist): the 7 steps, the small tasks inside each, and what the saved work
// already ticks. Pure. With no input (no talk yet, or progress that could not be read) every box is empty.

export interface ChecklistItem { text: string; done: boolean }
export interface ChecklistStep {
  number: number;
  stage: Stage;
  plain: string;
  idea: string;
  done: boolean;
  note: string | null;       // said in place of the tasks when the step does not apply to this talk
  items: ChecklistItem[];
}

// Steps whose tasks follow one another, so an earlier one is ticked when a later one is (the others are independent).
const SEQUENTIAL: Stage[] = ["position", "apply", "write"];
const ORDER: Stage[] = ["position", "discover", "apply", "write", "rehearse", "perform", "amplify"];

export function buildChecklist(input: JourneyInput | null, stages: JourneyStage[] | null): ChecklistStep[] {
  const byStage = new Map((stages ?? []).map((s) => [s.stage, s]));
  const isDone = (st: Stage) => byStage.get(st)?.state === "done";
  const apps = input?.applications ?? [];
  const sent = sentCount(apps);
  const count = (n: number, word: string) => (n > 0 ? ` (${n} ${word})` : "");
  const has = (test: (i: JourneyInput) => boolean) => !!input && test(input);

  const items: Record<Stage, ChecklistItem[]> = {
    position: [
      { text: "Get ideas from the Idea Lab", done: has((i) => i.ideaCount > 0 || i.ideaLocked) },
      { text: "Lock one idea", done: has((i) => i.ideaLocked) },
    ],
    discover: [
      // An acceptance logged by hand has no saved event; the journey counts it as past this step, so the task does too.
      { text: `Save at least one event${count(input?.trackedEvents ?? 0, "saved")}`, done: has((i) => i.trackedEvents > 0) || apps.some((a) => a.status === "accepted") },
    ],
    apply: [
      { text: "Start an application", done: apps.length > 0 },
      { text: `Send an application${count(sent, "sent")}`, done: sent > 0 },
      { text: "Hear a yes from an organizer", done: apps.some((a) => a.status === "accepted") },
    ],
    write: [
      { text: "Write and save your Idea Brief", done: has(briefReady) },
      { text: "Finalize your outline", done: has((i) => i.outlineFinal) },
      { text: "Lock your script", done: has((i) => i.scriptLocked) },
    ],
    rehearse: [
      { text: "Build your beat map", done: has((i) => i.beatsTotal > 0) },
      { text: `Know every part by heart${input && input.beatsTotal > 0 ? ` (${input.beatsMastered} of ${input.beatsTotal})` : ""}`, done: has((i) => i.beatsTotal > 0 && i.beatsMastered >= i.beatsTotal) },
      // P1-L1: step 5 is done only with a fitting timed run (recommender.computeJourney), so the run is listed here.
      { text: "Do a timed run that fits your talk length", done: has((i) => i.fitToTime === true) },
    ],
    perform: [
      { text: `Give the talk${input?.eventDate ? ` (event ${usDate(input.eventDate)})` : ""}`, done: isDone("perform") },
    ],
    amplify: [
      { text: "Add the link to your published talk", done: has((i) => i.published) },
      { text: `Do at least ${LAUNCH_DONE_STEPS} steps of your launch plan${input && input.launchSteps > 0 ? ` (${Math.min(input.launchSteps, LAUNCH_DONE_STEPS)} of ${LAUNCH_DONE_STEPS})` : ""}`, done: has((i) => i.published && i.launchSteps >= LAUNCH_DONE_STEPS) },
    ],
  };

  // P1-L1: a step is ticked from its own tasks, never from a second rule that can disagree with them. A step that does
  // not apply (a note in place of tasks) takes the journey's answer. Each step's last task is the journey's own test
  // for that step, and in the sequential steps a task that a later task depends on is ticked with it (a locked script was
  // written from a final outline), so the headline, the boxes and the tasks cannot contradict each other.
  const settle = (list: ChecklistItem[]) => list.map((it, k) => ({ ...it, done: it.done || list.slice(k + 1).some((l) => l.done) }));
  return ORDER.map((stage, i) => {
    const s = byStage.get(stage);
    // A member who arrives with a finished talk has nothing to tick in the steps before the launch.
    const note = s && isSkippedStage(s) ? "Not needed for you." : s?.note === "talk already given" ? "Your talk is already given." : null;
    const tasks = note ? [] : SEQUENTIAL.includes(stage) ? settle(items[stage]) : items[stage];
    return { number: i + 1, stage, plain: STAGE_PLAIN[stage], idea: STAGE_IDEA[stage], done: note ? isDone(stage) : tasks.length > 0 && tasks.every((t) => t.done), note, items: tasks };
  });
}
