import type { PipelineStatus } from "@onebigtalk/ui";
import { briefReady, type JourneyInput, type JourneyStage, type Stage } from "@/lib/journey/recommender";

// One source for every progress number on Today and Journey. Pure: no database, no clock, no window.

export type Pillar = "find" | "write" | "deliver" | "amplify";

export const STAGE_HREF: Record<Stage, string> = {
  position: "/find/idea-lab",
  discover: "/find/events",
  apply: "/find/applications",
  write: "/write/brief",
  rehearse: "/deliver/memorize",
  perform: "/deliver/timer",
  amplify: "/amplify/launch",
};

// The step in everyday words, shown beside the label ("Step 1 of 7: Choose your idea").
export const STAGE_PLAIN: Record<Stage, string> = {
  position: "Choose your idea",
  discover: "Find events",
  apply: "Send applications",
  write: "Write your talk",
  rehearse: "Learn it",
  perform: "Give the talk",
  amplify: "Share it",
};

export const STAGE_PILLAR: Record<Stage, Pillar> = {
  position: "find",
  discover: "find",
  apply: "find",
  write: "write",
  rehearse: "deliver",
  perform: "deliver",
  amplify: "amplify",
};

export const STAGE_IDEA: Record<Stage, string> = {
  position: "Find and lock one idea.",
  discover: "Save events that fit it.",
  apply: "Prepare and log applications.",
  write: "Brief, outline, then script.",
  rehearse: "Learn your beats and time a run.",
  perform: "Run the whole talk against the clock.",
  amplify: "Plan the launch of your talk.",
};

// Same labels, glyphs and addresses as ITEMS in components/AppShell.tsx.
export const PILLARS: { key: Pillar; label: string; glyph: string; href: string; idea: string }[] = [
  { key: "find", label: "FIND", glyph: "◇", href: "/find/idea-lab", idea: "Your idea, your events, your applications." },
  { key: "write", label: "WRITE", glyph: "✎", href: "/write/brief", idea: "Brief, outline and script, in your words." },
  { key: "deliver", label: "DELIVER", glyph: "▷", href: "/deliver/memorize", idea: "Memorize it and time your runs." },
  { key: "amplify", label: "AMPLIFY", glyph: "↗", href: "/amplify/launch", idea: "Your launch plan, step by step." },
];

export interface PathSummary {
  done: number;
  total: number;
  hereIndex: number;
  here: JourneyStage | null;
  allDone: boolean;
}

export function summarizePath(stages: JourneyStage[]): PathSummary {
  if (stages.length === 0) {
    return { done: 0, total: 0, hereIndex: -1, here: null, allDone: true };
  }
  const open = stages.findIndex((s) => s.state === "in_progress");
  const allDone = open === -1;
  const hereIndex = allDone ? stages.length - 1 : open;
  return {
    done: stages.filter((s) => s.state === "done").length,
    total: stages.length,
    hereIndex,
    here: allDone ? null : stages[hereIndex],
    allDone,
  };
}

export function stagesDoneText(done: number, total: number): string {
  return `${done} of ${total} ${total === 1 ? "step" : "steps"} done`;
}

// computeJourney marks skipped stages on invited/published paths as state "done" with a note starting "skipped".
// We keep computeJourney untouched; UI consumers may read this helper when distinguishing skipped notes.
export function isSkippedStage(stage: Pick<JourneyStage, "note">): boolean {
  return stage.note.startsWith("skipped");
}

export interface PillarProgress {
  key: Pillar;
  label: string;
  glyph: string;
  href: string;
  idea: string;
  done: number;
  total: number;
}

export function pillarProgress(stages: JourneyStage[]): PillarProgress[] {
  return PILLARS.map((p) => {
    const own = stages.filter((s) => STAGE_PILLAR[s.stage] === p.key);
    return { ...p, done: own.filter((s) => s.state === "done").length, total: own.length };
  });
}

export interface UpNextItem {
  stage: Stage;
  number: number;
  label: string;
  idea: string;
  note: string;
  href: string;
}

export function upNext(stages: JourneyStage[], limit = 3): UpNextItem[] {
  const { hereIndex, allDone } = summarizePath(stages);
  if (allDone) return [];
  return stages
    .map((s, i) => ({ s, i }))
    .filter(({ s, i }) => i > hereIndex && s.state !== "done")
    .slice(0, limit)
    .map(({ s, i }) => ({
      stage: s.stage,
      number: i + 1,
      label: s.label,
      idea: STAGE_IDEA[s.stage],
      note: s.note,
      href: STAGE_HREF[s.stage],
    }));
}

export interface ReadinessItem {
  key: "brief" | "outline" | "script" | "fit" | "beats";
  ok: boolean;
  label: string;
  href: string;
}

export function readinessItems(s: JourneyInput): ReadinessItem[] {
  return [
    { key: "brief", ok: briefReady(s), label: s.briefChars >= 500 && !s.briefSaved ? "Idea Brief written but not saved yet" : `Idea Brief written (${Math.min(s.briefChars, 500)} of 500 characters)`, href: "/write/brief" },
    { key: "outline", ok: s.outlineFinal, label: "Outline finalized", href: "/write/outline" },
    { key: "script", ok: s.scriptLocked, label: "Script locked for rehearsal", href: "/write/script" },
    {
      key: "fit",
      ok: s.fitToTime === true,
      // null means no run of the script that is locked now. With a locked script that is "not timed yet", which is
      // also what a member sees who timed an earlier version and then locked a new one: "no run yet" would deny the
      // runs they did (Codex audit, finding 54). "No run yet" is kept for a talk with no locked script.
      label: `Timed run fits your talk length (${s.fitToTime === null ? (s.scriptLocked ? "locked script not timed yet" : "no run yet") : s.fitToTime ? "last run was under" : "last run went over"})`,
      href: "/deliver/timer",
    },
    { key: "beats", ok: s.beatsTotal > 0 && s.beatsMastered >= s.beatsTotal, label: `Talk memorized (${s.beatsMastered} of ${s.beatsTotal} parts)`, href: "/deliver/memorize" },
  ];
}

// The same list computeJourney uses for its "n sent" note.
export const SENT_STATUSES = ["applied", "follow_up_due", "interview", "accepted", "declined", "reapply"];
export function sentCount(apps: { status: string }[]): number {
  return apps.filter((a) => SENT_STATUSES.includes(a.status)).length;
}

export interface PipelineGroup {
  label: string;
  status: PipelineStatus;
  count: number;
  sent: boolean;
}

const GROUPS: { label: string; statuses: PipelineStatus[]; always: boolean }[] = [
  { label: "planned", statuses: ["planned", "researching", "drafting", "ready"], always: true },
  { label: "applied", statuses: ["applied"], always: true },
  { label: "follow-up", statuses: ["follow_up_due"], always: true },
  { label: "interview", statuses: ["interview"], always: true },
  { label: "accepted", statuses: ["accepted"], always: true },
  { label: "declined", statuses: ["declined"], always: true },
  { label: "reapply", statuses: ["reapply"], always: false },
  { label: "withdrawn", statuses: ["withdrawn"], always: false },
];

export function pipelineGroups(apps: { status: string }[]): PipelineGroup[] {
  return GROUPS.map((g) => ({ g, count: apps.filter((a) => (g.statuses as string[]).includes(a.status)).length }))
    .filter(({ g, count }) => g.always || count > 0)
    .map(({ g, count }) => ({ label: g.label, status: g.statuses[0], count, sent: SENT_STATUSES.includes(g.statuses[0]) }));
}
