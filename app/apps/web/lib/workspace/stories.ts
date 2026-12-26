import { STORY_LIMITS, tooLongMessage } from "@/lib/phase2b/limits";
import { PLACEMENTS, type Placement } from "@/lib/phase2b-client";
import type { StoryType } from "./types";

// The seven core stories (plan 5.3): their order, prompts, the card a member edits and the rules a card must pass before
// it is saved. Pure, so the page, the actions and the screens read one set of rules. The count follows migration 0041:
// a type counts once it has a title and a moment.

export const CORE_STORY_TYPES: { type: StoryType; label: string; prompt: string }[] = [
  { type: "origin", label: "Origin", prompt: "Where did this idea start for you?" },
  { type: "turning_point", label: "Turning point", prompt: "When did you change your mind?" },
  { type: "proof", label: "Proof", prompt: "When did you see it work?" },
  { type: "failure_lesson", label: "Failure or lesson", prompt: "When did you get it wrong?" },
  { type: "audience_win", label: "Client or audience win", prompt: "Who used this and what changed for them?" },
  { type: "contrarian", label: "Contrarian insight", prompt: "What do most people in your field get wrong?" },
  { type: "vision", label: "Vision", prompt: "What does the world look like if this idea spreads?" },
];
export const STORY_TYPE_VALUES: readonly StoryType[] = CORE_STORY_TYPES.map((t) => t.type);
export const isStoryType = (v: unknown): v is StoryType => typeof v === "string" && (STORY_TYPE_VALUES as readonly string[]).includes(v);
export const storyTypeLabel = (t: StoryType | null | undefined) => CORE_STORY_TYPES.find((x) => x.type === t)?.label ?? "";

export const MAX_THEMES = 5;
export const THEME_MAX_CHARS = 40;

export interface CoreStory {
  id?: string; prompt_key: string; raw_notes: string; title: string; moment: string; turning_point: string; takeaway: string;
  placement: Placement; story_type: StoryType | null; themes: string[]; origin: string;
}

export const blankCoreStory = (type: StoryType | null, raw_notes = ""): CoreStory => ({
  prompt_key: type ?? "custom", raw_notes, title: "", moment: "", turning_point: "", takeaway: "", placement: "middle", story_type: type, themes: [], origin: "core_prompt",
});

const COMMON = new Set(("the a an and or but of to in on at for with from by as is are was were be been being it its this that these those i me my we our you your they their " +
  "he she his her them not no yes do does did done have has had can could will would should may might must about into over under than then so if when what which who whom " +
  "how why where there here out up down off more most some any all each every very just also only own same other such too one two get got make made like most people thing things").split(" "));

/** Up to ten short lower-case tags for the themes of a story, from the idea's title words, the belief it challenges and its key points. */
export function themeOptions(idea: { title?: string | null; beliefChallenged?: string | null } | null | undefined, keyPoints: readonly string[] | null | undefined): string[] {
  const out: string[] = [];
  const take = (text: unknown) => {
    if (typeof text !== "string") return;
    for (const raw of text.toLowerCase().split(/[^a-z0-9'-]+/)) {
      const w = raw.replace(/^[-']+|[-']+$/g, "");
      if (w.length < 4 || w.length > THEME_MAX_CHARS || COMMON.has(w) || /^\d+$/.test(w) || out.includes(w)) continue;
      out.push(w);
      if (out.length >= 10) return;
    }
  };
  take(idea?.title); take(idea?.beliefChallenged);
  for (const k of Array.isArray(keyPoints) ? keyPoints : []) { if (out.length >= 10) break; take(k); }
  return out.slice(0, 10);
}

export type CoreStoryCheck = { ok: true; card: CoreStory } | { ok: false; message: string };
const BAD_CARD = "That story card did not look right. Reload the page and try again.";

/** The card as the server will keep it, or one plain message. Over-long text is refused and never cut. */
export function validateCoreStory(input: unknown): CoreStoryCheck {
  if (!input || typeof input !== "object" || Array.isArray(input)) return { ok: false, message: BAD_CARD };
  const x = input as Record<string, unknown>;
  const str = (v: unknown, fallback = ""): string | null => (v === undefined || v === null ? fallback : typeof v === "string" ? v.trim() : null);
  const [prompt_key, raw_notes, title, moment, turning_point, takeaway] = [str(x.prompt_key), str(x.raw_notes), str(x.title), str(x.moment), str(x.turning_point), str(x.takeaway)];
  if (prompt_key === null || raw_notes === null || title === null || moment === null || turning_point === null || takeaway === null) return { ok: false, message: BAD_CARD };
  const values = { prompt_key, raw_notes, title, moment, turning_point, takeaway };
  for (const key of ["title", "moment", "turning_point", "takeaway", "raw_notes", "prompt_key"] as const) {
    const { label, max } = STORY_LIMITS[key];
    if (values[key].length > max) return { ok: false, message: tooLongMessage(label, max) };
  }
  if (!title) return { ok: false, message: "Give the story a title before you save it." };
  const placement = x.placement === undefined || x.placement === null ? "middle" : x.placement;
  if (typeof placement !== "string" || !(PLACEMENTS as string[]).includes(placement)) return { ok: false, message: "Choose where the story sits: hook, middle, close or backup." };
  const story_type = x.story_type === undefined || x.story_type === null ? null : x.story_type;
  if (story_type !== null && !isStoryType(story_type)) return { ok: false, message: "That kind of story is not one of the seven." };
  if (x.themes !== undefined && x.themes !== null && !Array.isArray(x.themes)) return { ok: false, message: BAD_CARD };
  const themes: string[] = [];
  for (const t of (x.themes as unknown[] | undefined | null) ?? []) {
    if (typeof t !== "string") return { ok: false, message: BAD_CARD };
    const tag = t.trim();
    if (!tag) continue;
    if (tag.length > THEME_MAX_CHARS) return { ok: false, message: `A theme can be ${THEME_MAX_CHARS} characters at most. Shorten "${tag.slice(0, 20)}..." and save again. Nothing was saved.` };
    if (!themes.some((e) => e.toLowerCase() === tag.toLowerCase())) themes.push(tag);
  }
  if (themes.length > MAX_THEMES) return { ok: false, message: `Keep at most ${MAX_THEMES} themes per story. Remove some and save again. Nothing was saved.` };
  const id = typeof x.id === "string" && x.id && x.id.length <= 64 ? x.id : undefined;
  if (x.id !== undefined && x.id !== null && id === undefined) return { ok: false, message: BAD_CARD };
  const origin = typeof x.origin === "string" ? x.origin : "core_prompt";
  return { ok: true, card: { ...(id ? { id } : {}), prompt_key: prompt_key || story_type || "custom", raw_notes, title, moment, turning_point, takeaway, placement: placement as Placement, story_type, themes, origin } };
}

type Counted = { story_type?: string | null; title?: string | null; moment?: string | null; created_at?: string | null };
const complete = (r: Counted) => !!r.title?.trim() && !!r.moment?.trim();

/**
 * The story that fills each slot: the newest complete one of its type, else the newest started one. Rows come newest
 * first from the page, so an equal or missing date keeps the earlier row.
 */
export function coreSlots<T extends Counted>(rows: readonly T[]): Record<StoryType, { row: T; complete: boolean } | null> {
  const slots = Object.fromEntries(STORY_TYPE_VALUES.map((t) => [t, null])) as Record<StoryType, { row: T; complete: boolean } | null>;
  for (const row of rows) {
    if (!isStoryType(row.story_type)) continue;
    const mine = { row, complete: complete(row) };
    const held = slots[row.story_type];
    const newer = !held ? true : mine.complete !== held.complete ? mine.complete
      : !!row.created_at && !!held.row.created_at && row.created_at > held.row.created_at;
    if (newer) slots[row.story_type] = mine;
  }
  return slots;
}

/** Types with a title and a moment: the same rule as workspace_facts. */
export const coreCount = (rows: readonly Counted[]): number => Object.values(coreSlots(rows)).filter((s) => s?.complete).length;

const MODEL_MISSING_CAP = 5;
/** A stored or model-made draft as a card. Anything of the wrong shape becomes empty text, never a throw. */
export function cardFromDraft(raw: unknown, fallbackType: StoryType | null = null): { card: CoreStory; missing: string[] } {
  const x = raw && typeof raw === "object" && !Array.isArray(raw) ? (raw as Record<string, unknown>) : {};
  const s = (v: unknown, max: number) => (typeof v === "string" ? v.trim().slice(0, max) : "");
  const type = isStoryType(x.story_type) ? x.story_type : fallbackType;
  const themes = Array.isArray(x.themes) ? x.themes.filter((t): t is string => typeof t === "string" && !!t.trim() && t.trim().length <= THEME_MAX_CHARS).map((t) => t.trim()).slice(0, MAX_THEMES) : [];
  const missing = Array.isArray(x.missing) ? x.missing.filter((m): m is string => typeof m === "string" && !!m.trim()).slice(0, MODEL_MISSING_CAP).map((m) => m.trim().slice(0, 300)) : [];
  return {
    card: {
      ...blankCoreStory(type), title: s(x.title, STORY_LIMITS.title.max), moment: s(x.moment, STORY_LIMITS.moment.max), turning_point: s(x.turning_point, STORY_LIMITS.turning_point.max),
      takeaway: s(x.takeaway, STORY_LIMITS.takeaway.max), placement: (PLACEMENTS as string[]).includes(x.placement as string) ? (x.placement as Placement) : "middle", themes,
    },
    missing,
  };
}

/** The idea and key points a story's tags are offered from, read through the member's own client. A failed read gives no tags. */
export async function loadThemeOptions(sb: { from: (t: string) => any }, talkId: string): Promise<string[]> {
  try {
    const { data: idea } = await sb.from("ideas").select("id, title_working, belief_challenged").eq("talk_id", talkId).eq("status", "locked").limit(1).maybeSingle();
    if (!idea) return [];
    const { data: ex } = await sb.from("idea_expansions").select("key_points").eq("idea_id", idea.id).order("created_at", { ascending: false }).limit(1).maybeSingle();
    return themeOptions({ title: idea.title_working, beliefChallenged: idea.belief_challenged }, Array.isArray(ex?.key_points) ? ex.key_points : []);
  } catch { return []; }
}
