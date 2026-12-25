import { usDate } from "@onebigtalk/ui/src/dates";
import { briefReady, type JourneyInput, type JourneyStage, type Stage } from "@/lib/journey/recommender";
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
      { text: `Save at least one event${count(input?.trackedEvents ?? 0, "saved")}`, done: has((i) => i.trackedEvents > 0) },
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
    ],
    perform: [
      { text: "Do a timed run that fits your talk length", done: has((i) => i.fitToTime === true) },
      { text: `Give the talk${input?.eventDate ? ` (event ${usDate(input.eventDate)})` : ""}`, done: isDone("perform") },
    ],
    amplify: [
      { text: "Add the link to your published talk", done: has((i) => i.published) },
      { text: `Finish your launch plan${input?.launchTotal ? ` (${input.launchSteps} of ${input.launchTotal})` : ""}`, done: has((i) => !!i.launchTotal && i.launchSteps >= i.launchTotal) },
    ],
  };

  return ORDER.map((stage, i) => {
    const s = byStage.get(stage);
    // A member who arrives with a finished talk has nothing to tick in the steps before the launch.
    const note = s && isSkippedStage(s) ? "Not needed for you." : s?.note === "talk already given" ? "Your talk is already given." : null;
    return { number: i + 1, stage, plain: STAGE_PLAIN[stage], idea: STAGE_IDEA[stage], done: isDone(stage), note, items: note ? [] : items[stage] };
  });
}
