"use server";
import { revalidatePath } from "next/cache";
import { attemptToken, complianceNotice } from "@/lib/ai/server";
import type { ActionResult } from "@/app/(app)/find/idea-lab/actions";
import { renderDossier, type Answers } from "@/lib/find/interview";
import { avatarVars, parseAvatarProfile, type AvatarProfile } from "@/lib/workspace/avatar";
import { memberForAction } from "@/lib/workspace/access";
import { recordFieldVersion } from "@/lib/workspace/fields";
import { runMemberGeneration } from "@/lib/workspace/generate";
import { positioningText } from "@/lib/workspace/positioning";
import type { FieldSource, SentenceRow } from "@/lib/workspace/types";
import { GENERIC_ERROR } from "@/lib/ui/copy";

// Organizer and audience profile (plan 5.2). It reads only what the member saved on this talk. It never reads
// organizer_contacts (curator-only) and never fetches anything.

const NOTES_MAX = 4000;
const fail = (code: string, message: string) => ({ ok: false as const, code, message });
const bump = () => { for (const p of ["/find/avatar", "/today", "/find/pitch", "/journey"]) revalidatePath(p); };
const NO_PROFILE = fail("NO_PROFILE", "Write your organizer profile first. Your notes are saved next to it.");
const SOURCES: readonly string[] = ["system", "member", "polish"];

export async function generateAvatar(talkId: string): Promise<ActionResult<{ notice: string | null }>> {
  const m = await memberForAction(talkId);
  if (!m.ok) return m;
  const { sb, userId, talk } = m;
  const tryAgain = fail("TRY_AGAIN", "We could not load your saved work. Nothing was sent or charged. Try again.");
  try {
    const [existing, idea, dossier, sentences, stories, targets, research] = await Promise.all([
      sb.from("audience_avatars").select("talk_id, system_profile, idea_id, idea_revision").eq("talk_id", talk.id).maybeSingle(),
      sb.from("ideas").select("id, revision, title_working, throughline, belief_challenged, antagonist, evidence_notes, audience_action, why_this_speaker, talk_type").eq("talk_id", talk.id).eq("status", "locked").maybeSingle(),
      sb.from("idea_dossiers").select("answers, pasted_material").eq("talk_id", talk.id).order("updated_at", { ascending: false }).limit(1).maybeSingle(),
      sb.from("talk_sentences").select("key, sentence, complete").eq("talk_id", talk.id).limit(6),
      sb.from("story_bank").select("title, takeaway").eq("talk_id", talk.id).not("story_type", "is", null).order("created_at", { ascending: true }).limit(3),
      sb.from("target_list").select("priority, events:tracked_catalogue_events(name, theme, city)").eq("talk_id", talk.id).order("priority").limit(10),
      sb.from("organizer_research").select("event_name, theme, past_talks_notes, audience_profile, angle_fit").eq("talk_id", talk.id).order("updated_at", { ascending: false }).limit(5),
    ]);
    // A read that failed is not "nothing there": the attempt would be wrong and the prompt thinner than the member's work.
    if ([existing, idea, dossier, sentences, stories, targets, research].some((r) => r.error)) return tryAgain;
    if (!idea.data) return fail("IDEA_NOT_LOCKED", "Lock your idea first. The organizer profile is written from it.");

    const events = ((targets.data ?? []) as { events: unknown }[]).map((t) => (Array.isArray(t.events) ? t.events[0] : t.events)).filter(Boolean) as { name?: string; theme?: string; city?: string }[];
    const d = dossier.data as { answers?: Answers; pasted_material?: string | null } | null;
    const vars = avatarVars({
      idea: idea.data as Record<string, unknown>,
      positioning: positioningText((sentences.data ?? []) as SentenceRow[], (stories.data ?? []) as { title?: string; takeaway?: string }[]),
      dossier: d ? renderDossier(d.answers ?? {}, d.pasted_material) : "",
      events, research: (research.data ?? []) as Record<string, unknown>[],
    });

    // The attempt is the state of what this result will replace: the idea and revision the saved profile was written
    // for and the profile text itself. updated_at is not used, because saving notes touches it: a member who saves
    // notes between a failed save and the retry would move it and be charged twice. Notes never change these three
    // values, and a saved result changes system_profile, so the next click after a save is a new generation.
    const prev = existing.data as { system_profile?: unknown; idea_id?: string | null; idea_revision?: number | null } | null;
    const attempt = attemptToken([prev?.idea_id, prev?.idea_revision, prev?.system_profile]);
    const r = await runMemberGeneration<AvatarProfile>("audience_avatar", { talkId: talk.id, attempt, idempotencyKey: `avatar:${talk.id}`, vars });
    if (!r.ok) return r;

    const profile = parseAvatarProfile(r.result.output);
    if (!profile) return fail("BAD_OUTPUT", "Our system's answer could not be used. Try again; a retry is not charged again.");
    // Notes are not in this row, so a write on an existing profile leaves the member's notes as they were.
    const { data: saved, error } = await sb.from("audience_avatars").upsert(
      { talk_id: talk.id, user_id: userId, profile, system_profile: profile, idea_id: (idea.data as { id: string }).id, idea_revision: (idea.data as { revision: number }).revision },
      { onConflict: "talk_id" }).select("talk_id");
    if (error || !saved?.length) return fail("SAVE_FAILED", "Your profile was written but not saved. Try again; a retry is not charged again.");
    bump();
    return { ok: true, data: { notice: complianceNotice(r.result) } };
  } catch { return fail("TRY_AGAIN", GENERIC_ERROR); }
}

export async function saveAvatarNotes(talkId: string, notes: string, source?: FieldSource): Promise<ActionResult> {
  const m = await memberForAction(talkId);
  if (!m.ok) return m;
  if (typeof notes !== "string") return fail("BAD_INPUT", "That did not look right. Reload the page and try again.");
  if (notes.length > NOTES_MAX) return fail("TOO_LONG", `Your notes are ${notes.length.toLocaleString("en-US")} characters. The limit is 4,000. Shorten them; nothing was cut.`);
  const src: FieldSource = SOURCES.includes(source as string) ? (source as FieldSource) : "member";
  try {
    const { data, error } = await m.sb.from("audience_avatars").update({ notes }).eq("talk_id", m.talk.id).eq("user_id", m.userId).select("talk_id");
    if (error) return fail("SAVE_FAILED", "Your notes were not saved. Your text is still on the page. Try again.");
    if (!data?.length) return NO_PROFILE;
    await recordFieldVersion(m.sb, { userId: m.userId, talkId: m.talk.id, fieldKey: "avatar.notes", value: notes, source: src });
    bump();
    return { ok: true };
  } catch { return fail("TRY_AGAIN", GENERIC_ERROR); }
}

export async function resetAvatar(talkId: string): Promise<ActionResult> {
  const m = await memberForAction(talkId);
  if (!m.ok) return m;
  try {
    const { data: row, error } = await m.sb.from("audience_avatars").select("system_profile").eq("talk_id", m.talk.id).maybeSingle();
    if (error) return fail("TRY_AGAIN", "We could not load your profile. Nothing was changed. Try again.");
    const system = parseAvatarProfile((row as { system_profile?: unknown } | null)?.system_profile);
    if (!system) return NO_PROFILE;
    const { data, error: e2 } = await m.sb.from("audience_avatars").update({ profile: system }).eq("talk_id", m.talk.id).eq("user_id", m.userId).select("talk_id");
    if (e2 || !data?.length) return fail("SAVE_FAILED", "The profile was not changed. Try again.");
    bump();
    return { ok: true };
  } catch { return fail("TRY_AGAIN", GENERIC_ERROR); }
}
