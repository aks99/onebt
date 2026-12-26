"use server";
import { revalidatePath } from "next/cache";
import { complianceNotice, generationId, replacingAttempt } from "@/lib/ai/server";
import { GENERIC_ERROR } from "@/lib/ui/copy";
import { isTalkLoadError } from "@/lib/pipeline/talkLoad";
import { lockedIdeaText } from "@/lib/phase2b-server";
import { STORY_LIMITS, lockedIdeaContext, tooLongMessage } from "@/lib/phase2b/limits";
import type { ActionResult } from "@/app/(app)/find/idea-lab/actions";
import { memberForAction } from "@/lib/workspace/access";
import { runMemberGeneration } from "@/lib/workspace/generate";
import { cardFromDraft, isStoryType, loadThemeOptions, validateCoreStory, type CoreStory } from "@/lib/workspace/stories";
import type { StoryType } from "@/lib/workspace/types";

// The Seven Core Stories (plan 5.3). Saving writes the member's own card; drafting only ever returns a draft for them to
// edit and save, it never writes. Every argument comes from the browser, so each is checked before it is used.

const fail = (code: string, message: string): { ok: false; code: string; message: string } => ({ ok: false, code, message });
const BAD_INPUT = fail("BAD_INPUT", "That did not look right. Reload the page and try again.");
const TRY_AGAIN = fail("TRY_AGAIN", GENERIC_ERROR);
const NOTES_MIN = 20;

type StoryRow = CoreStory & { id: string; created_at?: string };
const toRow = (r: Record<string, unknown>): StoryRow => ({
  id: String(r.id), prompt_key: String(r.prompt_key ?? ""), raw_notes: String(r.raw_notes ?? ""), title: String(r.title ?? ""), moment: String(r.moment ?? ""),
  turning_point: String(r.turning_point ?? ""), takeaway: String(r.takeaway ?? ""), placement: (r.placement as CoreStory["placement"]) ?? "middle",
  story_type: isStoryType(r.story_type) ? r.story_type : null, themes: Array.isArray(r.themes) ? r.themes.filter((t): t is string => typeof t === "string") : [],
  origin: typeof r.origin === "string" ? r.origin : "notes", ...(typeof r.created_at === "string" ? { created_at: r.created_at } : {}),
});

function writeFailure(error: { message?: string; code?: string }): { ok: false; code: string; message: string } {
  const m = error.message ?? "";
  if (/ROW_LIMIT_REACHED/.test(m)) return fail("ROW_LIMIT_REACHED", "Your Story Bank is full (100 stories). Delete one you no longer need, then save again. Your text is still on the page.");
  if (/ROW_TOO_LARGE/.test(m)) return fail("ROW_TOO_LARGE", "That story is too big to save. Shorten it and save again. Your text is still on the page.");
  if (error.code === "42501" || /row-level security/i.test(m)) return fail("MEMBERSHIP_REQUIRED", "Saving stories needs an active membership. Your text is still on the page.");
  return fail("SAVE_FAILED", "Could not save the story. Your text is still on the page. Try again.");
}

/** The Story bank screen is behind the story_extract switch, so its actions are too. */
async function storiesOpen(sb: { from: (t: string) => any }): Promise<{ ok: true } | { ok: false; code: string; message: string }> {
  const { data, error } = await sb.from("feature_flags").select("enabled").eq("key", "story_extract").maybeSingle();
  if (error) return TRY_AGAIN;
  return data?.enabled ? { ok: true } : fail("FEATURE_OFF", "Story cards are not open yet.");
}

export async function saveCoreStory(talkId: string, card: unknown): Promise<ActionResult<StoryRow>> {
  try {
    const me = await memberForAction(talkId);
    if (!me.ok) return me;
    const open = await storiesOpen(me.sb);
    if (!open.ok) return open;
    const v = validateCoreStory(card);
    if (!v.ok) return fail("BAD_CARD", v.message);
    const c = v.card;
    if (!c.story_type) return fail("BAD_CARD", "Choose which of the seven stories this is.");
    // An update keeps the row's origin (a card first made from a What's new item stays that).
    const fields = { prompt_key: c.prompt_key, raw_notes: c.raw_notes, title: c.title, moment: c.moment, turning_point: c.turning_point, takeaway: c.takeaway, placement: c.placement, story_type: c.story_type, themes: c.themes };
    const q = c.id
      ? me.sb.from("story_bank").update(fields).eq("id", c.id).eq("talk_id", me.talk.id).eq("user_id", me.userId)
      : me.sb.from("story_bank").insert({ ...fields, origin: "core_prompt", talk_id: me.talk.id, user_id: me.userId });
    const { data, error } = await q.select("*");
    if (error) return writeFailure(error);
    const row = Array.isArray(data) ? data[0] : null;
    if (!row) return c.id ? fail("NOT_FOUND", "That story is not here any more. Nothing was saved. Your text is still on the page.") : fail("SAVE_FAILED", "Could not save the story. Your text is still on the page. Try again.");
    for (const p of ["/write/stories", "/today", "/journey"]) revalidatePath(p);
    revalidatePath("/", "layout");
    return { ok: true, data: toRow(row) };
  } catch (e) { return isTalkLoadError(e) ? fail("TRY_AGAIN", "We could not load your talk just now. Nothing was saved. Try again.") : TRY_AGAIN; }
}

type Drafted = { title?: string; moment?: string; turning_point?: string; takeaway?: string; placement?: string; story_type?: string; themes?: string[]; missing?: string[] };

export async function draftStoryFromNotes(talkId: string, input: { storyType: StoryType; notes: string; replaces?: string }):
  Promise<ActionResult<{ card: CoreStory; missing: string[]; generation: string; notice: string | null }>> {
  try {
    if (!input || typeof input !== "object") return BAD_INPUT;
    const { storyType, notes, replaces } = input;
    if (!isStoryType(storyType) || typeof notes !== "string") return BAD_INPUT;
    if (replaces !== undefined && replaces !== null && typeof replaces !== "string") return BAD_INPUT;
    const me = await memberForAction(talkId);
    if (!me.ok) return me;
    const open = await storiesOpen(me.sb);
    if (!open.ok) return open;
    const own = notes.trim();
    if (own.length < NOTES_MIN) return fail("TEXT_TOO_SHORT", "Write a little more first (20 characters or more), then ask for a draft.");
    if (own.length > STORY_LIMITS.raw_notes.max) return fail("TOO_LONG", tooLongMessage(STORY_LIMITS.raw_notes.label, STORY_LIMITS.raw_notes.max));
    // The idea and its tags are read from the member's own rows, never taken from the browser.
    const [idea, themes] = await Promise.all([lockedIdeaText(me.sb, me.talk.id), loadThemeOptions(me.sb, me.talk.id)]);
    const r = await runMemberGeneration<Drafted>("story_card", {
      talkId: me.talk.id, attempt: replacingAttempt(replaces), idempotencyKey: `story:${me.talk.id}:${storyType}`,
      vars: { type_instruction: `Use story_type ${storyType}.`, themes: themes.length ? themes.join(", ") : "none", locked_idea: lockedIdeaContext(idea) || "none yet", note_kind: "core story note", note: own },
    });
    if (!r.ok) return { ok: false, code: r.code, message: r.message, detail: r.detail };
    const { card, missing } = cardFromDraft(r.result.output, storyType);
    // Only tags from the offered list are kept, at most three, whatever the model sent.
    const offered = new Map(themes.map((t) => [t.toLowerCase(), t]));
    const kept = card.themes.map((t) => offered.get(t.toLowerCase())).filter((t): t is string => !!t).slice(0, 3);
    return {
      ok: true,
      data: { card: { ...card, story_type: storyType, prompt_key: storyType, raw_notes: own, themes: [...new Set(kept)] }, missing, generation: generationId(r.result, replaces), notice: complianceNotice(r.result) },
    };
  } catch (e) { return isTalkLoadError(e) ? fail("TRY_AGAIN", "We could not load your talk just now. Nothing was sent or charged. Try again.") : TRY_AGAIN; }
}
