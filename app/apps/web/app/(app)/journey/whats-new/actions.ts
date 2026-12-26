"use server";
import { revalidatePath } from "next/cache";
import { attemptToken, complianceNotice } from "@/lib/ai/server";
import { currentUser, supabaseServer } from "@/lib/supabase/server";
import { GENERIC_ERROR } from "@/lib/ui/copy";
import { isTalkLoadError } from "@/lib/pipeline/talkLoad";
import { safeHttpUrl } from "@/lib/security/safeUrl";
import { lockedIdeaText } from "@/lib/phase2b-server";
import { lockedIdeaContext } from "@/lib/phase2b/limits";
import type { ActionResult } from "@/app/(app)/find/idea-lab/actions";
import { memberForAction } from "@/lib/workspace/access";
import { runMemberGeneration } from "@/lib/workspace/generate";
import type { WhatsNewRow } from "@/lib/workspace/queries";
import { cardFromDraft, loadThemeOptions, validateCoreStory, type CoreStory } from "@/lib/workspace/stories";
import { UPDATE_BODY_MAX, UPDATE_LINK_MAX, isUpdateKind, kindLabel } from "@/components/whats-new/kinds";

// The What's new inbox (plan 5.3). A link is stored as text and never fetched. Nothing a member typed is cut: too long is refused.

const fail = (code: string, message: string): { ok: false; code: string; message: string } => ({ ok: false, code, message });
const BAD_INPUT = fail("BAD_INPUT", "That did not look right. Reload the page and try again.");
const TRY_AGAIN = fail("TRY_AGAIN", GENERIC_ERROR);
const isId = (v: unknown): v is string => typeof v === "string" && v.length > 0 && v.length <= 64;
const COLUMNS = "id, talk_id, kind, body, link, happened_on, status, draft, story_id, created_at";

type UpdateInput = { kind: string; body: string; happenedOn?: string | null; link?: string | null };
type Clean = { kind: WhatsNewRow["kind"]; body: string; happened_on: string | null; link: string | null };

const DAY = 86_400_000;
function cleanUpdate(input: unknown): { ok: true; v: Clean } | { ok: false; code: string; message: string } {
  if (!input || typeof input !== "object" || Array.isArray(input)) return BAD_INPUT;
  const { kind, body, happenedOn, link } = input as Record<string, unknown>;
  if (!isUpdateKind(kind) || typeof body !== "string") return BAD_INPUT;
  for (const v of [happenedOn, link]) if (v !== undefined && v !== null && typeof v !== "string") return BAD_INPUT;
  const text = body.trim();
  if (!text) return fail("BODY_REQUIRED", "Write what happened first.");
  if (text.length > UPDATE_BODY_MAX) return fail("TOO_LONG", `That is too long. The limit is ${UPDATE_BODY_MAX.toLocaleString("en-US")} characters. Shorten it and add it again. Nothing was saved.`);
  let day: string | null = null;
  if (typeof happenedOn === "string" && happenedOn.trim()) {
    day = happenedOn.trim();
    const t = /^\d{4}-\d{2}-\d{2}$/.test(day) ? Date.parse(`${day}T00:00:00Z`) : NaN;
    // A real calendar day: 2026-02-31 would roll over to March, so the date must read back the same.
    if (!Number.isFinite(t) || new Date(t).toISOString().slice(0, 10) !== day) return fail("BAD_DATE", "Use a real date, for example 2026-03-14.");
    if (t > Date.now() + DAY) return fail("BAD_DATE", "That date is in the future. Use the day it happened.");
  }
  let url: string | null = null;
  if (typeof link === "string" && link.trim()) {
    const raw = link.trim();
    if (raw.length > UPDATE_LINK_MAX) return fail("BAD_LINK", `The link can be ${UPDATE_LINK_MAX} characters at most.`);
    url = safeHttpUrl(raw);
    if (!url) return fail("BAD_LINK", "The link must start with http:// or https://.");
    if (url.length > UPDATE_LINK_MAX) return fail("BAD_LINK", `The link can be ${UPDATE_LINK_MAX} characters at most.`);
  }
  return { ok: true, v: { kind, body: text, happened_on: day, link: url } };
}

function writeFailure(error: { message?: string; code?: string }, what: string): { ok: false; code: string; message: string } {
  const m = error.message ?? "";
  if (/ROW_LIMIT_REACHED/.test(m)) return fail("ROW_LIMIT_REACHED", what === "story"
    ? "Your Story Bank is full (100 stories). Delete one you no longer need, then save again. Your text is still on the page."
    : "You have 300 updates here, which is the most this list holds. Archive one to make room, then add this again. Your text is still on the page.");
  if (error.code === "42501" || /row-level security/i.test(m)) return fail("MEMBERSHIP_REQUIRED", "Saving updates needs an active membership. Your text is still on the page.");
  return fail("SAVE_FAILED", "Could not save that. Your text is still on the page. Try again.");
}

function refresh() {
  for (const p of ["/journey/whats-new", "/today", "/journey", "/write/stories"]) revalidatePath(p);
  revalidatePath("/", "layout");
}

export async function addUpdate(talkId: string, input: UpdateInput): Promise<ActionResult<WhatsNewRow>> {
  try {
    const me = await memberForAction(talkId);
    if (!me.ok) return me;
    const c = cleanUpdate(input);
    if (!c.ok) return c;
    const { data, error } = await me.sb.from("whats_new_items").insert({ ...c.v, talk_id: me.talk.id, user_id: me.userId }).select(COLUMNS);
    if (error) return writeFailure(error, "update");
    const row = Array.isArray(data) ? data[0] : null;
    if (!row) return fail("SAVE_FAILED", "Could not save that. Your text is still on the page. Try again.");
    refresh();
    return { ok: true, data: row as WhatsNewRow };
  } catch (e) { return isTalkLoadError(e) ? fail("TRY_AGAIN", "We could not load your talk just now. Nothing was saved. Try again.") : TRY_AGAIN; }
}

// The browser sends a row id, so the row is read through the member's own client first and its talk is what is checked.
async function openItem(itemId: unknown) {
  if (!isId(itemId)) return BAD_INPUT;
  const user = await currentUser();
  if (!user) return fail("NOT_AUTHENTICATED", "Log in to use this.");
  const { data, error } = await (await supabaseServer()).from("whats_new_items").select(COLUMNS).eq("id", itemId).maybeSingle();
  if (error) return TRY_AGAIN;
  const item = data as WhatsNewRow | null;
  if (!item || item.status === "archived") return fail("NOT_FOUND", "That update is not here any more.");
  const me = await memberForAction(item.talk_id);
  return me.ok ? { ok: true as const, me, item } : me;
}

export async function editUpdate(itemId: string, input: UpdateInput): Promise<ActionResult<WhatsNewRow>> {
  try {
    const c = cleanUpdate(input);
    const o = await openItem(itemId);
    if (!o.ok) return o;
    if (!c.ok) return c;
    const { data, error } = await o.me.sb.from("whats_new_items").update(c.v).eq("id", o.item.id).eq("talk_id", o.item.talk_id).eq("user_id", o.me.userId).select(COLUMNS);
    if (error) return writeFailure(error, "update");
    const row = Array.isArray(data) ? data[0] : null;
    if (!row) return fail("NOT_FOUND", "That update is not here any more. Nothing was saved.");
    refresh();
    return { ok: true, data: row as WhatsNewRow };
  } catch (e) { return isTalkLoadError(e) ? fail("TRY_AGAIN", "We could not load your talk just now. Nothing was saved. Try again.") : TRY_AGAIN; }
}

export async function archiveUpdate(itemId: string): Promise<ActionResult> {
  try {
    const o = await openItem(itemId);
    if (!o.ok) return o;
    const { data, error } = await o.me.sb.from("whats_new_items").update({ status: "archived" }).eq("id", o.item.id).eq("talk_id", o.item.talk_id).eq("user_id", o.me.userId).select("id");
    if (error) return writeFailure(error, "update");
    if (!Array.isArray(data) || data.length === 0) return fail("NOT_FOUND", "That update is not here any more.");
    refresh();
    return { ok: true };
  } catch { return TRY_AGAIN; }
}

async function storiesOpen(sb: { from: (t: string) => any }): Promise<{ ok: true } | { ok: false; code: string; message: string }> {
  const { data, error } = await sb.from("feature_flags").select("enabled").eq("key", "story_extract").maybeSingle();
  if (error) return TRY_AGAIN;
  return data?.enabled ? { ok: true } : fail("FEATURE_OFF", "Story cards are not open yet.");
}

type Drafted = Record<string, unknown>;

export async function turnIntoStory(itemId: string, replaces?: string): Promise<ActionResult<{ item: WhatsNewRow; card: CoreStory; missing: string[]; notice: string | null }>> {
  try {
    if (replaces !== undefined && replaces !== null && typeof replaces !== "string") return BAD_INPUT;
    const o = await openItem(itemId);
    if (!o.ok) return o;
    const { me, item } = o;
    const open = await storiesOpen(me.sb);
    if (!open.ok) return open;
    if (item.status === "saved" && item.story_id) return fail("ALREADY_SAVED", "This one is already in your Story Bank.");
    const [idea, themes] = await Promise.all([lockedIdeaText(me.sb, item.talk_id), loadThemeOptions(me.sb, item.talk_id)]);
    // The retry identity is the row's state: until the draft is stored it does not move, so a retry after a failed save is not charged again.
    const r = await runMemberGeneration<Drafted>("story_card", {
      talkId: item.talk_id, attempt: attemptToken([item.id, item.body, item.draft, replaces ?? null]), idempotencyKey: `whatsnew:${item.id}`,
      vars: { type_instruction: "Suggest the best story_type.", themes: themes.length ? themes.join(", ") : "none", locked_idea: lockedIdeaContext(idea) || "none yet", note_kind: kindLabel(item.kind), note: item.body },
    });
    if (!r.ok) return { ok: false, code: r.code, message: r.message, detail: r.detail };
    const { card, missing } = cardFromDraft(r.result.output);
    const offered = new Map(themes.map((t) => [t.toLowerCase(), t]));
    const kept = [...new Set(card.themes.map((t) => offered.get(t.toLowerCase())).filter((t): t is string => !!t))].slice(0, 3);
    const draft = { title: card.title, moment: card.moment, turning_point: card.turning_point, takeaway: card.takeaway, placement: card.placement, story_type: card.story_type, themes: kept, missing };
    const { data, error } = await me.sb.from("whats_new_items").update({ draft, status: "drafted" }).eq("id", item.id).eq("talk_id", item.talk_id).eq("user_id", me.userId).select(COLUMNS);
    const row = Array.isArray(data) ? data[0] : null;
    if (error || !row) return fail("SAVE_FAILED", "The draft was made but could not be stored. Try again: asking again is not charged a second time.");
    refresh();
    return { ok: true, data: { item: row as WhatsNewRow, card: { ...card, themes: kept, raw_notes: item.body, origin: "whats_new" }, missing, notice: complianceNotice(r.result) } };
  } catch (e) { return isTalkLoadError(e) ? fail("TRY_AGAIN", "We could not load your talk just now. Nothing was sent or charged. Try again.") : TRY_AGAIN; }
}

export async function saveDraftToBank(itemId: string, card: unknown): Promise<ActionResult<{ storyId: string; already: boolean; item?: WhatsNewRow }>> {
  try {
    const v = validateCoreStory(card);
    const o = await openItem(itemId);
    if (!o.ok) return o;
    const { me, item } = o;
    const open = await storiesOpen(me.sb);
    if (!open.ok) return open;
    // Saved already: not saved a second time.
    if (item.status === "saved" && item.story_id) return { ok: true, data: { storyId: item.story_id, already: true } };
    if (!v.ok) return fail("BAD_CARD", v.message);
    const c = v.card;
    const fields = { raw_notes: item.body, title: c.title, moment: c.moment, turning_point: c.turning_point, takeaway: c.takeaway, placement: c.placement, story_type: c.story_type, themes: c.themes };
    // The story carries the item's id in its prompt_key. If an earlier press stored the story and then failed to link it, the
    // story is found again here and updated, so a second press never makes a second story.
    const marker = `whats_new:${item.id}`;
    const found = await me.sb.from("story_bank").select("id").eq("talk_id", item.talk_id).eq("user_id", me.userId).eq("prompt_key", marker).limit(1);
    if (found.error) return TRY_AGAIN;
    const existing = Array.isArray(found.data) ? (found.data[0] as { id: string } | undefined) : undefined;
    let storyId: string;
    if (existing) {
      const { data, error } = await me.sb.from("story_bank").update(fields).eq("id", existing.id).eq("talk_id", item.talk_id).eq("user_id", me.userId).select("id");
      if (error) return writeFailure(error, "story");
      if (!Array.isArray(data) || data.length === 0) return fail("SAVE_FAILED", "Could not save the story. Your text is still on the page. Try again.");
      storyId = existing.id;
    } else {
      const { data, error } = await me.sb.from("story_bank").insert({ ...fields, prompt_key: marker, origin: "whats_new", talk_id: item.talk_id, user_id: me.userId }).select("id");
      if (error) return writeFailure(error, "story");
      const row = Array.isArray(data) ? (data[0] as { id: string } | undefined) : undefined;
      if (!row) return fail("SAVE_FAILED", "Could not save the story. Your text is still on the page. Try again.");
      storyId = row.id;
    }
    const link = await me.sb.from("whats_new_items").update({ story_id: storyId, status: "saved" }).eq("id", item.id).eq("talk_id", item.talk_id).eq("user_id", me.userId).select(COLUMNS);
    const linked = Array.isArray(link.data) ? link.data[0] : null;
    if (link.error || !linked) return fail("LINK_FAILED", "Your story is in the Story Bank, but we could not mark this update as saved. Press Save to my Story Bank again. It will not be saved twice.");
    refresh();
    return { ok: true, data: { storyId, already: false, item: linked as WhatsNewRow } };
  } catch (e) { return isTalkLoadError(e) ? fail("TRY_AGAIN", "We could not load your talk just now. Nothing was saved. Try again.") : TRY_AGAIN; }
}
