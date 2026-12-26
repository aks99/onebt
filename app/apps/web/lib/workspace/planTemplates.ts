import { DIMENSIONS, DIMENSION_TIE_ORDER, type DimensionKey, type PlanWeek } from "./types";
import { DIMENSION_LABELS } from "./scorecard";

// The 30-day plan with no generation at all (plan 5.6): a focus week for each of the eight dimensions, a fixed pitching
// week and a fixed last week. Every action is one plain sentence that takes about 30 minutes; the link is a screen of
// the product that does it, or null when the action is done away from the screen.

export interface PlanAction { id: string; text: string; href: string | null }

const FOCUS: Record<DimensionKey, [PlanAction, PlanAction, PlanAction]> = {
  idea_originality: [
    { id: "idea_originality.1", text: "Write the belief your idea challenges in one plain sentence.", href: "/find/idea-lab" },
    { id: "idea_originality.2", text: "Write who disagrees with your idea and what they would say.", href: "/find/idea-lab" },
    { id: "idea_originality.3", text: "Read your idea aloud, change what does not sound like you, then lock it.", href: "/find/idea-lab" },
  ],
  hook_clarity: [
    { id: "hook_clarity.1", text: "Write your idea in 15 words or fewer.", href: "/find/idea-lab" },
    { id: "hook_clarity.2", text: "Say your idea to one person and write down what they repeat back.", href: null },
    { id: "hook_clarity.3", text: "Save the short version you could say at a party.", href: "/find/promise" },
  ],
  story_strength: [
    { id: "story_strength.1", text: "Pick one true story from your life and save it as a story card.", href: "/write/stories" },
    { id: "story_strength.2", text: "Add the turning point and the takeaway to a story that lacks them.", href: "/write/stories" },
    { id: "story_strength.3", text: "Save one more story of a different type.", href: "/write/stories" },
  ],
  bio_authority: [
    { id: "bio_authority.1", text: "Open your bio with your idea, not your titles.", href: "/find/pitch" },
    { id: "bio_authority.2", text: "Write why you are the person to give this talk.", href: "/find/pitch" },
    { id: "bio_authority.3", text: "Log one stage you have already spoken on.", href: "/find/prior-stages" },
  ],
  video_presence: [
    { id: "video_presence.1", text: "Add the link to your pitch video.", href: "/find/pitch" },
    { id: "video_presence.2", text: "Tick the shot checklist items you already meet and fix one that you do not.", href: "/find/pitch" },
    { id: "video_presence.3", text: "Answer the self-review questions about your video in a few words each.", href: "/find/pitch" },
  ],
  target_fit: [
    { id: "target_fit.1", text: "Track three events whose theme fits your idea.", href: "/find/events" },
    { id: "target_fit.2", text: "Read the organizer's theme for one tracked event and note what it asks for.", href: "/find/events" },
    { id: "target_fit.3", text: "Save your organizer and audience profile.", href: "/find/avatar" },
  ],
  pitch_sharpness: [
    { id: "pitch_sharpness.1", text: "Refresh your Pitch Pack so it matches your latest idea.", href: "/find/pitch" },
    { id: "pitch_sharpness.2", text: "Bring your idea statement to between 150 and 260 words.", href: "/find/pitch" },
    { id: "pitch_sharpness.3", text: "Finish your Speaker Promise.", href: "/find/promise" },
  ],
  stage_readiness: [
    { id: "stage_readiness.1", text: "Save your Idea Brief.", href: "/write/brief" },
    { id: "stage_readiness.2", text: "Log one stage you have already spoken on.", href: "/find/prior-stages" },
    { id: "stage_readiness.3", text: "Time one full run of your talk and note where it ran long.", href: "/deliver/timer" },
  ],
};

const PITCHING: [PlanAction, PlanAction, PlanAction] = [
  { id: "pitching.1", text: "Read your organizer and audience profile as the organizer would.", href: "/find/avatar" },
  { id: "pitching.2", text: "Check that your Pitch Pack says the same thing as your idea.", href: "/find/pitch" },
  { id: "pitching.3", text: "Start one application and run your pitch check first.", href: "/find/applications" },
];
const WRAP_UP: [PlanAction, PlanAction, PlanAction] = [
  { id: "wrapup.1", text: "Check your Visibility Score and note the lowest area.", href: "/journey/visibility" },
  { id: "wrapup.2", text: "Run a fresh Readiness Scorecard and compare it with the last one.", href: "/journey/scorecard" },
  { id: "wrapup.3", text: "Pick one fix from the new scorecard and do it.", href: "/journey/scorecard" },
];

export const PITCHING_LABEL = "Pitching";
export const WRAP_UP_LABEL = "Visibility and scorecard";

/** The three template actions of a dimension's focus week (copies, so callers cannot change the templates). */
export function focusActions(key: DimensionKey): PlanAction[] { return FOCUS[key].map((a) => ({ ...a })); }

const week = (n: 1 | 2 | 3 | 4, focus: string, actions: readonly PlanAction[]): PlanWeek => ({
  week: n, focus, actions: actions.map((a) => ({ id: a.id, text: a.text, href: a.href, done: false, done_at: null })),
});

/** Four weeks of three actions. A second focus equal to the anchor moves to the next dimension in the tie order. */
export function buildWeeks(anchor: DimensionKey, second: DimensionKey): PlanWeek[] {
  const a = DIMENSIONS.includes(anchor) ? anchor : DIMENSION_TIE_ORDER[0];
  let b = DIMENSIONS.includes(second) ? second : DIMENSION_TIE_ORDER[1];
  if (b === a) b = DIMENSION_TIE_ORDER.find((k) => k !== a) as DimensionKey;
  return [week(1, DIMENSION_LABELS[a], FOCUS[a]), week(2, DIMENSION_LABELS[b], FOCUS[b]), week(3, PITCHING_LABEL, PITCHING), week(4, WRAP_UP_LABEL, WRAP_UP)];
}
