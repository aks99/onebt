import { createHash } from "node:crypto";
import { briefReady } from "@/lib/journey/recommender";
import type { Talk } from "@/lib/talks";
import type { WorkspaceSb } from "./access";
import { journeyStateFor } from "./load";
import { dimensionRules } from "./scorecard";
import { hasTemplatePlaceholder, wordCount } from "./sentences";
import type { RuleEvidence, StoryType } from "./types";

// What the Readiness Scorecard reads (plan 5.4). Server side, through the member's own client. Every read must succeed:
// an unreadable table is not "nothing filled in", so any failure gives null and nothing is scored or charged.

// The shot checklist and the self-review questions as the Pitch Studio saves them (components/pipeline/PitchStudio.tsx).
export const SHOT_ITEMS = ["Standing, not sitting", "Well lit, light on your face", "Eye-line at the lens", "Dressed as you would be on stage", "Quiet room, no echo", "Phone or camera at eye height", "The first sentence is the idea", "Finished under the time"] as const;
export const SELF_REVIEW_KEYS = ["first_sentence", "under_time", "three_beats", "redo"] as const;
const STORY_TYPES: readonly StoryType[] = ["origin", "turning_point", "proof", "failure_lesson", "audience_win", "contrarian", "vision"];

/** The model input allows 30,000 characters; the prompt text and shared preamble add to the evidence, so it stops here. */
export const EVIDENCE_MAX_CHARS = 26_000;
export const NO_FOOTAGE_NOTE = "No footage was seen. Video presence comes only from the typed checklist, the typed self-review and the links listed.";

type Obj = Record<string, unknown>;
const isObj = (v: unknown): v is Obj => typeof v === "object" && v !== null && !Array.isArray(v);
const str = (v: unknown): string => (typeof v === "string" ? v.trim() : Array.isArray(v) ? v.filter((x) => typeof x === "string").join("\n").trim() : "");

interface Gathered { rules: RuleEvidence; wide: Obj }

async function gather(sb: WorkspaceSb, userId: string, talk: Talk): Promise<Gathered | null> {
  try {
    const [state, idea, sentences, stories, packs, avatar, events, stages] = await Promise.all([
      journeyStateFor(userId, talk),
      sb.from("ideas").select("id, title_working, throughline, belief_challenged, antagonist, evidence_notes, audience_action, why_this_speaker, talk_type, score").eq("talk_id", talk.id).eq("status", "locked").limit(1).maybeSingle(),
      sb.from("talk_sentences").select("key, sentence, complete").eq("talk_id", talk.id).limit(6),
      sb.from("story_bank").select("story_type, title, moment, turning_point, takeaway").eq("talk_id", talk.id).in("story_type", [...STORY_TYPES]).order("created_at", { ascending: true }).limit(50),
      sb.from("pitch_packs").select("id, version, fields, stale, pitch_kit").eq("talk_id", talk.id).order("version", { ascending: false }).limit(1).maybeSingle(),
      sb.from("audience_avatars").select("profile").eq("talk_id", talk.id).maybeSingle(),
      sb.from("target_list").select("event_id, events:tracked_catalogue_events(name, theme, application_deadline)").eq("talk_id", talk.id).limit(30),
      sb.from("prior_stages").select("organization, topic, result_line").eq("user_id", userId).order("created_at", { ascending: false }).limit(10),
    ]);
    if (state.hadError || [idea, sentences, stories, packs, avatar, events, stages].some((r) => r.error)) return null;
    const input = state.input;

    const ideaRow = (idea.data ?? null) as Obj | null;
    // Only finished sentences: a half-filled one still shows its bracketed blanks and is neither a bio nor evidence.
    const sentenceRows = ((sentences.data ?? []) as Obj[]).filter((r) => r.complete === true && typeof r.sentence === "string" && !hasTemplatePlaceholder(r.sentence));
    const sentenceOf = (key: string) => sentenceRows.find((r) => r.key === key);
    const pack = (packs.data ?? null) as Obj | null;
    const fields: Obj = isObj(pack?.fields) ? pack!.fields as Obj : {};
    const kit: Obj = isObj(pack?.pitch_kit) ? pack!.pitch_kit as Obj : {};
    const checklist: Obj = isObj(kit.checklist) ? kit.checklist as Obj : {};
    const review: Obj = isObj(kit.self_review) ? kit.self_review as Obj : {};
    const coreStories = ((stories.data ?? []) as Obj[]).filter((s) => STORY_TYPES.includes(s.story_type as StoryType)).map((s) => ({
      type: s.story_type as StoryType, title: str(s.title), moment: str(s.moment), turningPoint: str(s.turning_point), takeaway: str(s.takeaway),
    }));
    const shotsTicked = SHOT_ITEMS.filter((k) => checklist[k] === true).length;
    const answers = SELF_REVIEW_KEYS.filter((k) => str(review[k]).length > 0).length;
    const link = str(kit.link);
    const ideaSentence = str(ideaRow?.throughline) || str(sentenceOf("hook")?.sentence) || str(fields.one_sentence);
    const bio = str(fields.bio_150) || str(sentenceOf("bio")?.sentence);
    const profile = (avatar.data as { profile?: unknown } | null)?.profile;
    const accepted = input.applications.some((a) => a.status === "accepted") || talk.path === "invited" || talk.path === "published";

    const rules: RuleEvidence = {
      ideaLocked: !!ideaRow, ideaGatePassed: isObj(ideaRow?.score) && (ideaRow!.score as Obj).gate_passed === true,
      beliefChallenged: str(ideaRow?.belief_challenged), ideaSentence, whyYou: str(fields.why_you) || str(ideaRow?.why_this_speaker),
      partySaved: !!sentenceOf("party"), promiseComplete: !!sentenceOf("promise"),
      coreStories, bio, priorStages: input.priorStages,
      pitchVideoLink: link.length > 0, shotsTicked, selfReviewAnswers: answers,
      trackedEvents: input.trackedEvents, savedEventsActionable: input.savedEventsActionable ?? 0, avatarSaved: isObj(profile) && Object.keys(profile).length > 0,
      pitchPack: !!pack, pitchPackStale: pack?.stale === true, ideaStatementWords: wordCount(str(fields.idea_statement)),
      briefReady: briefReady(input), accepted, scriptLocked: input.scriptLocked, fitToTime: input.fitToTime,
      beatsMastered: input.beatsMastered, beatsTotal: input.beatsTotal,
    };

    const wide: Obj = {
      note: NO_FOOTAGE_NOTE,
      idea: ideaRow ? Object.fromEntries(["title_working", "throughline", "belief_challenged", "antagonist", "evidence_notes", "audience_action", "why_this_speaker", "talk_type"].map((k) => [k, str(ideaRow[k])])) : null,
      sentences: sentenceRows.map((r) => ({ key: r.key, text: str(r.sentence) })),
      core_stories: coreStories.map((s) => ({ type: s.type, title: s.title, moment: s.moment, turning_point: s.turningPoint, takeaway: s.takeaway })),
      pitch_pack: pack ? { stale: rules.pitchPackStale, ...Object.fromEntries(["one_sentence", "idea_statement", "why_now", "why_you", "accomplishment", "bio_150", "bio_250", "youtube_bio", "links"].map((k) => [k, str(fields[k])])) } : null,
      prior_stages: ((stages.data ?? []) as Obj[]).map((s) => [str(s.organization), str(s.topic), str(s.result_line)].filter(Boolean).join(": ")),
      tracked_events: ((events.data ?? []) as Obj[]).map((t) => {
        const e = isObj(t.events) ? t.events : {};
        return { name: str(e.name), theme: str(e.theme), deadline: str(e.application_deadline) };
      }),
      kit: { shots_ticked: SHOT_ITEMS.filter((k) => checklist[k] === true), shots_total: SHOT_ITEMS.length, video_link_listed: link.length > 0, ...(link ? { video_link: link } : {}),
        self_review: Object.fromEntries(SELF_REVIEW_KEYS.filter((k) => str(review[k])).map((k) => [k, str(review[k])])) },
      write: { brief_saved: input.briefSaved, outline_final: input.outlineFinal, script_locked: input.scriptLocked },
      deliver: { fits_slot: input.fitToTime, beats_mastered: input.beatsMastered, beats_total: input.beatsTotal, accepted },
      avatar_saved: rules.avatarSaved,
      rule_results: dimensionRules(rules).map((d) => ({ key: d.key, rules_pct: d.rulesPct, checks: d.checks.map((c) => ({ id: c.id, ok: c.ok })) })),
    };
    return { rules, wide };
  } catch { return null; }
}

/** Null when any read failed. */
export async function loadRuleEvidence(sb: WorkspaceSb, userId: string, talk: Talk): Promise<RuleEvidence | null> {
  return (await gather(sb, userId, talk))?.rules ?? null;
}

// ----- the size cap -----
const mapStrings = (v: unknown, f: (s: string) => string): unknown =>
  typeof v === "string" ? f(v) : Array.isArray(v) ? v.map((x) => mapStrings(x, f)) : isObj(v) ? Object.fromEntries(Object.entries(v).map(([k, x]) => [k, mapStrings(x, f)])) : v;
const lengths = (v: unknown, out: number[] = []): number[] => {
  if (typeof v === "string") out.push(v.length);
  else if (Array.isArray(v)) v.forEach((x) => lengths(x, out));
  else if (isObj(v)) Object.values(v).forEach((x) => lengths(x, out));
  return out;
};
const cut = (s: string, n: number) => (s.length <= n ? s : `${s.slice(0, /[\uD800-\uDBFF]/.test(s[n - 1] ?? "") ? n - 2 : n - 1).trimEnd()}…`);

/** Shortens the longest texts first until the JSON fits: every text longer than a shared limit is cut to that limit, so a
 * long idea statement gives way before a short title does. The JSON itself is never cut in half. */
export function fitEvidence(value: unknown, max = EVIDENCE_MAX_CHARS): string {
  let json = JSON.stringify(value);
  if (json.length <= max) return json;
  const all = lengths(value);
  let lo = 8, hi = Math.max(8, ...all);
  let best: unknown = mapStrings(value, (s) => cut(s, lo));
  while (lo < hi) {
    const mid = Math.ceil((lo + hi) / 2);
    const trial = mapStrings(value, (s) => cut(s, mid));
    if (JSON.stringify(trial).length <= max) { lo = mid; best = trial; } else hi = mid - 1;
  }
  json = JSON.stringify(best);
  // Even at the smallest limit it can be too big (very many short items): drop the lists' tails rather than split the JSON.
  if (json.length > max && isObj(best)) {
    const shrunk: Obj = { ...best };
    for (const k of ["tracked_events", "prior_stages", "sentences"]) if (Array.isArray(shrunk[k])) shrunk[k] = (shrunk[k] as unknown[]).slice(0, 5);
    json = JSON.stringify(shrunk);
  }
  return json;
}

// ----- the hash -----
const stable = (v: unknown): unknown => (Array.isArray(v) ? v.map(stable) : isObj(v) ? Object.fromEntries(Object.keys(v).sort().map((k) => [k, stable(v[k])])) : v);
/** Same content, same hash, whatever the key order. Accepts the evidence JSON text or the value itself. 64 hex characters. */
export function evidenceHash(evidence: unknown): string {
  let value = evidence;
  if (typeof evidence === "string") { try { value = JSON.parse(evidence); } catch { value = evidence; } }
  return createHash("sha256").update(JSON.stringify(stable(value))).digest("hex");
}

export interface ScorecardEvidence { rules: RuleEvidence; evidenceJson: string; hash: string }
/** The rule facts plus the wider evidence text for the prompt. Null when any read failed. */
export async function scorecardEvidence(sb: WorkspaceSb, userId: string, talk: Talk): Promise<ScorecardEvidence | null> {
  const got = await gather(sb, userId, talk);
  if (!got) return null;
  const evidenceJson = fitEvidence(got.wide);
  return { rules: got.rules, evidenceJson, hash: evidenceHash(evidenceJson) };
}
