import type { PreviewRole } from "./gate";
import { SAMPLE_SCRIPT } from "@/lib/deliver/sample";
import { splitBeats, type BeatRow, type BeatState } from "@/lib/deliver/rules";
import { RUBRIC, type Scorecard } from "@/lib/find/ideaRules";
import { APPLICATION_RUBRIC, type Readiness } from "@/lib/pipeline/rules";
import type { FormField, PitchFields } from "@/lib/pipeline/formMapper";
import { SCRIPT_RUBRIC, estimateSeconds, scriptWords, type OutlineDoc, type ScriptDoc, type ScriptRubric } from "@/lib/write/rules";
import { STANDARD_PLAN, type PlanItem } from "@/lib/amplify/rules";
import { compose, isComplete, wordCount } from "@/lib/workspace/sentences";
import { dimensionRules, mergeScorecard, type ModelDimension } from "@/lib/workspace/scorecard";
import { appendHistory, basisMark, evaluatePages, scoreVisibility, type PageFetch } from "@/lib/workspace/visibility";
import { applyTick, countDone, countTotal, pickAnchor } from "@/lib/workspace/plan";
import { buildWeeks } from "@/lib/workspace/planTemplates";
import type { DimensionKey, FieldSource, RuleEvidence, ScorecardRow, SentenceKey, StoryType } from "@/lib/workspace/types";

// Sample data for the no-login preview roles. Everything here is invented: the people, the events and the numbers.
// Nothing is read from or written to the database. The three roles are:
//
//   admin  an admin who is also a paid member with a talk, so /admin and every member screen render;
//   paid   a paid Founding Member well into the journey (idea locked, applications out, script locked, rehearsing);
//   trial  a free-plan (Spark) member whose 3-day trial has ended, with starter progress, so the upgrade prompts
//          and the plan gates are the ones a real free member sees.
//
// Every access answer below follows the same rules as the database functions (has_member_access, has_paid_plan,
// is_spark_free, has_full_catalogue_access), so a screen gates in preview exactly as it does for a real member.

type Row = Record<string, unknown>;
export interface PreviewDataset { tables: Record<string, Row[]>; rpc: Record<string, (args: Record<string, unknown>) => unknown> }

// ---------------------------------------------------------------------------------------------------------------
// Ids. Real UUIDs (version 4 shape), so screens that check the shape of an id accept them.
const uuid = (group: number, n: number) => `0b7e0000-${group.toString(16).padStart(4, "0")}-4000-8000-${n.toString(16).padStart(12, "0")}`;

export const PREVIEW_IDS = {
  users: { admin: uuid(1, 1), paid: uuid(1, 2), trial: uuid(1, 3) } as Record<PreviewRole, string>,
  talks: { admin: uuid(2, 1), paid: uuid(2, 2), trial: uuid(2, 3) } as Record<PreviewRole, string>,
  ideas: [uuid(3, 1), uuid(3, 2), uuid(3, 3), uuid(3, 4)],
  events: [uuid(4, 1), uuid(4, 2), uuid(4, 3), uuid(4, 4), uuid(4, 5), uuid(4, 6)],
  applications: [uuid(5, 1), uuid(5, 2), uuid(5, 3), uuid(5, 4), uuid(5, 5)],
  organizers: [uuid(6, 1), uuid(6, 2)],
  script: uuid(7, 1),
  scriptVersions: [uuid(7, 11), uuid(7, 12), uuid(7, 13)],
  outline: uuid(8, 1),
  outlineVersions: [uuid(8, 11), uuid(8, 12)],
  brief: uuid(9, 1),
  pitchPack: uuid(10, 1),
  reviews: [uuid(11, 1), uuid(11, 2), uuid(11, 3)],
  purchases: [uuid(12, 1), uuid(12, 2), uuid(12, 3)],
  members: [uuid(13, 1), uuid(13, 2), uuid(13, 3), uuid(13, 4)],
  drills: ["read_cover_recite", "cue_cards", "blank_fill", "chaining"],
  prints: ["beat-map", "cue-cards"],
  scorecards: [uuid(21, 1), uuid(21, 2)],
  stories: [uuid(22, 1), uuid(22, 2), uuid(22, 3), uuid(22, 4), uuid(22, 5), uuid(22, 6), uuid(22, 7)],
  whatsNew: [uuid(23, 1), uuid(23, 2), uuid(23, 3)],
  stagePlan: uuid(24, 1),
  fieldVersions: [uuid(25, 1), uuid(25, 2), uuid(25, 3), uuid(25, 4), uuid(25, 5), uuid(25, 6)],
} as const;

// ---------------------------------------------------------------------------------------------------------------
// Who each role is. The plan, the admin flag and the entitlements are stated once here and everything else
// (membership row, access functions, allowances) is derived from it.
export interface PreviewAllowances { ideaBatches: number; tailoredApplications: number; outlines: number; scriptDrafts: number; editingPasses: number }
export interface PreviewProfile {
  role: PreviewRole;
  userId: string;
  talkId: string;
  email: string;
  displayName: string;
  /** The app role in user_roles. */
  appRole: "admin" | "member";
  isAdmin: boolean;
  plan: "spark" | "founding" | "regular";
  billingPeriod: "monthly" | "six_month" | "twelve_month" | null;
  foundingPrice: boolean;
  subscriptionStatus: "active" | null;
  /** Mirrors has_paid_plan. */
  paidPlan: boolean;
  /** Mirrors has_member_access: paid plan, active trial, extension, or staff. */
  memberAccess: boolean;
  /** Mirrors has_full_catalogue_access. */
  fullCatalogue: boolean;
  /** Mirrors is_spark_free: on the free plan with the trial over. */
  sparkFree: boolean;
  trialActive: boolean;
  /** Monthly allowances (allowance_defaults in the database) and what this sample member has used. */
  allowances: PreviewAllowances;
  allowancesUsed: PreviewAllowances;
  /** AI credits settled this month, as the admin member list shows them. */
  aiCreditsThisMonth: number;
  stage: "discover" | "rehearse";
}

const MEMBER_ALLOWANCES: PreviewAllowances = { ideaBatches: 10, tailoredApplications: 15, outlines: 5, scriptDrafts: 3, editingPasses: 30 };
const FREE_ALLOWANCES: PreviewAllowances = { ideaBatches: 1, tailoredApplications: 0, outlines: 0, scriptDrafts: 0, editingPasses: 0 };

const PROFILES: Record<PreviewRole, PreviewProfile> = {
  admin: {
    role: "admin", userId: PREVIEW_IDS.users.admin, talkId: PREVIEW_IDS.talks.admin, email: "preview.admin@onebigtalk.example", displayName: "Avery Admin",
    appRole: "admin", isAdmin: true, plan: "founding", billingPeriod: "twelve_month", foundingPrice: true, subscriptionStatus: "active",
    paidPlan: true, memberAccess: true, fullCatalogue: true, sparkFree: false, trialActive: false,
    allowances: MEMBER_ALLOWANCES, allowancesUsed: { ideaBatches: 2, tailoredApplications: 3, outlines: 1, scriptDrafts: 1, editingPasses: 4 }, aiCreditsThisMonth: 46, stage: "rehearse",
  },
  paid: {
    role: "paid", userId: PREVIEW_IDS.users.paid, talkId: PREVIEW_IDS.talks.paid, email: "preview.paid@onebigtalk.example", displayName: "Priya Member",
    appRole: "member", isAdmin: false, plan: "founding", billingPeriod: "monthly", foundingPrice: true, subscriptionStatus: "active",
    paidPlan: true, memberAccess: true, fullCatalogue: true, sparkFree: false, trialActive: false,
    allowances: MEMBER_ALLOWANCES, allowancesUsed: { ideaBatches: 2, tailoredApplications: 3, outlines: 1, scriptDrafts: 1, editingPasses: 4 }, aiCreditsThisMonth: 46, stage: "rehearse",
  },
  trial: {
    role: "trial", userId: PREVIEW_IDS.users.trial, talkId: PREVIEW_IDS.talks.trial, email: "preview.trial@onebigtalk.example", displayName: "Sam Starter",
    appRole: "member", isAdmin: false, plan: "spark", billingPeriod: null, foundingPrice: false, subscriptionStatus: null,
    paidPlan: false, memberAccess: false, fullCatalogue: false, sparkFree: true, trialActive: false,
    allowances: FREE_ALLOWANCES, allowancesUsed: { ideaBatches: 1, tailoredApplications: 0, outlines: 0, scriptDrafts: 0, editingPasses: 0 }, aiCreditsThisMonth: 3, stage: "discover",
  },
};

export function previewProfile(role: PreviewRole): PreviewProfile { return PROFILES[role]; }

/** The signed-in user the auth guards see. Same fields the app reads from a Supabase user. */
export function previewUser(role: PreviewRole) {
  const p = PROFILES[role];
  return {
    id: p.userId, email: p.email, aud: "authenticated", role: "authenticated",
    // Before any landing cutoff, so the post-onboarding landing stays on its default.
    created_at: "2026-09-01T09:00:00.000000Z", updated_at: "2026-09-01T09:00:00.000000Z",
    app_metadata: { provider: "email", providers: ["email"], preview: true }, user_metadata: { preview_role: role },
  };
}


// ---------------------------------------------------------------------------------------------------------------
// Dates are written relative to today, so a deadline in the sample is always still ahead.
const DAY = 86400000;
// The Monday of the week of `d`, as the app keys a week (lib/talks.ts). Kept here so this file imports no server code.
function mondayIso(d: Date) {
  const u = new Date(Date.UTC(d.getUTCFullYear(), d.getUTCMonth(), d.getUTCDate()));
  u.setUTCDate(u.getUTCDate() - ((u.getUTCDay() + 6) % 7));
  return u.toISOString().slice(0, 10);
}
const dayFrom = (now: Date, offset: number) => new Date(now.getTime() + offset * DAY).toISOString().slice(0, 10);
const timeFrom = (now: Date, offset: number) => new Date(now.getTime() + offset * DAY).toISOString();

const TALK_TITLE = "The ninety-second repair";
const THROUGHLINE = "A relationship is decided by the repair, not the rupture, and the repair has a ninety-second window.";

// ---------------------------------------------------------------------------------------------------------------
// The catalogue: six invented, independently organized events.
const FORM_FIELDS: FormField[] = [
  { key: "idea_statement", label: "Your idea in 200 words", limit_type: "words", limit: 200, required: true },
  { key: "one_sentence", label: "Your idea in one sentence", limit_type: "chars", limit: 140, required: true },
  { key: "why_you", label: "Why are you the person to give this talk?", limit_type: "words", limit: 150, required: true },
  { key: "bio_150", label: "Short bio", limit_type: "words", limit: 150, required: false },
];

function events(now: Date): Row[] {
  const base = (i: number, name: string, city: string, region: string, country: string, lat: number, lng: number, organizer: number) => ({
    id: PREVIEW_IDS.events[i], tedx_event_id: `preview-${i + 1}`, name, city, region, country_code: country, lat, lng, venue: `${city} Civic Hall`,
    source: "curator", curator_verified: true, expired: false, needs_review: false, organizer_id: PREVIEW_IDS.organizers[organizer],
    event_url: `https://events.example.org/${name.toLowerCase()}`, organizer_website_url: `https://${name.toLowerCase()}.example.org`,
    form_url: `https://${name.toLowerCase()}.example.org/apply`, form_type: "google_form", form_fields: FORM_FIELDS,
    status_source_url: `https://${name.toLowerCase()}.example.org/speakers`, past_speakers_url: `https://${name.toLowerCase()}.example.org/past`,
    deadline_time: "23:59", deadline_timezone: "Europe/London", deadline_timezone_status: "stated", status_label: null, call_opens_on: null, end_date: null,
    attendee_tier: "100", confidence: 0.9, ai_policy: "allowed_with_disclosure", ai_policy_snippet: "Tell us about any writing tools you used to prepare your application.",
    ai_policy_source_url: `https://${name.toLowerCase()}.example.org/faq`, criteria_snippet: "We look for one clear idea the audience has not heard before.",
    status_evidence: "Speaker applications are open.", local_connection_required: false, pitch_video_required: false, talk_length_target: "up to 12 minutes",
    last_verified_at: timeFrom(now, -4), organizers: { name: `${name} organizing team`, website_url: `https://${name.toLowerCase()}.example.org`, website_domain: `${name.toLowerCase()}.example.org`, instagram: null, linkedin_page: null },
  });
  return [
    { ...base(0, "TEDxRiverbend", "Bristol", "England", "GB", 51.45, -2.59, 0), event_type: "standard", event_date: dayFrom(now, 150), theme: "Repair", theme_history: [{ year: 2025, theme: "Small things" }], application_status: "open", application_deadline: dayFrom(now, 18) },
    { ...base(1, "TEDxHarborview", "Cardiff", "Wales", "GB", 51.48, -3.18, 0), event_type: "standard", event_date: dayFrom(now, 170), theme: "The conversation we avoid", theme_history: [], application_status: "open", application_deadline: dayFrom(now, 9) },
    { ...base(2, "TEDxLakeshoreWomen", "Manchester", "England", "GB", 53.48, -2.24, 1), event_type: "women", event_date: dayFrom(now, 120), theme: "Mend", theme_history: [{ year: 2025, theme: "Rupture and repair" }], application_status: "open", application_deadline: dayFrom(now, 31), pitch_video_required: true },
    { ...base(3, "TEDxNorthfieldUniversity", "Leeds", "England", "GB", 53.8, -1.55, 1), event_type: "university", event_date: dayFrom(now, 200), theme: "Unfinished", theme_history: [], application_status: "rolling", application_deadline: null, local_connection_required: true, status_evidence: "Applications are read as they arrive." },
    { ...base(4, "TEDxOldMillSalon", "Bath", "England", "GB", 51.38, -2.36, 0), event_type: "salon", event_date: dayFrom(now, 95), theme: "Neighbours", theme_history: [], application_status: "announced", application_deadline: null, call_opens_on: dayFrom(now, 21), status_evidence: "The speaker call opens next month." },
    { ...base(5, "TEDxCedarValley", "Dublin", "Leinster", "IE", 53.35, -6.26, 1), event_type: "standard", event_date: dayFrom(now, 240), theme: "What we owe each other", theme_history: [], application_status: "closed", application_deadline: dayFrom(now, -12), status_evidence: "Applications for this edition have closed." },
  ];
}

// The projection a member's application or target carries of its event.
const tracked = (e: Row) => ({
  id: e.id, name: e.name, city: e.city, country_code: e.country_code, theme: e.theme, form_url: e.form_url, form_fields: e.form_fields, event_date: e.event_date,
  application_status: e.application_status, application_deadline: e.application_deadline, deadline_time: e.deadline_time, deadline_timezone: e.deadline_timezone,
  deadline_timezone_status: e.deadline_timezone_status, last_verified_at: e.last_verified_at, expired: e.expired, ai_policy: e.ai_policy, ai_policy_snippet: e.ai_policy_snippet,
  talk_length_target: e.talk_length_target, local_connection_required: e.local_connection_required, pitch_video_required: e.pitch_video_required,
});

// ---------------------------------------------------------------------------------------------------------------
// Ideas.
const scorecard = (levels: number[], now: Date): Scorecard & { scored_at: string; field_sources: Record<string, "user" | "llm"> } => ({
  scores: RUBRIC.map((r, i) => ({ criterion: r.n, level: (levels[i % levels.length] ?? 3) as 1 | 2 | 3 | 4, reason: `Sample note on "${r.name}": read against the quoted standard.` })),
  gate_passed: levels.every((l) => l >= 3),
  fixes: levels.every((l) => l >= 3) ? [] : ["Name who would argue against this, and give the strongest version of their case."],
  similar_talks_to_check: ["Search for existing talks on apology and repair before you apply."],
  scored_at: timeFrom(now, -20),
  field_sources: { title_working: "user", throughline: "user", belief_challenged: "llm" },
});

function ideas(p: PreviewProfile, now: Date): Row[] {
  const common = { talk_id: p.talkId, user_id: p.userId, revision: 1, source: "idea_spark", batch_id: uuid(3, 100), talk_type: "big_idea", risk_notes: null };
  return [
    { ...common, id: PREVIEW_IDS.ideas[0], status: "locked", title_working: TALK_TITLE, throughline: THROUGHLINE,
      belief_challenged: "Most people think a relationship breaks because of what was said. It breaks because of what was not said in the minute after.",
      antagonist: "People who believe an apology only counts once everything has been talked through in full.",
      evidence_notes: "Eleven years of silence with a neighbour, ended with one sentence. Couples research on repair attempts still needs a source.",
      audience_action: "The next time a conversation goes wrong, say one plain sentence within ninety seconds and stop.",
      why_this_speaker: "I lived the eleven-year version and have since tested the one-sentence repair with forty people I interviewed.",
      score: scorecard([4, 3, 3, 4, 3, 4], now), created_at: timeFrom(now, -30) },
    { ...common, id: PREVIEW_IDS.ideas[1], status: "candidate", title_working: "Give up the point, keep the person", throughline: "Being right tomorrow costs less than being right tonight.",
      belief_challenged: "That conceding a point is the same as losing the argument.", antagonist: "Debate coaches and anyone trained to win the room.",
      evidence_notes: "Stories from the interviews; no numbers yet.", audience_action: "Postpone one point this week.", why_this_speaker: "Mediator for a residents' association for six years.",
      score: scorecard([3, 3, 2, 3, 2, 3], now), created_at: timeFrom(now, -29) },
    { ...common, id: PREVIEW_IDS.ideas[2], status: "candidate", title_working: "An explanation is not an apology", throughline: "Repairs fail when they turn into a case for the defence.",
      belief_challenged: "That a good apology explains why it happened.", antagonist: "People who feel an unexplained apology is hollow.",
      evidence_notes: "Three interview stories.", audience_action: "Say sorry without the word because.", why_this_speaker: "Same interviews, same fence.",
      score: scorecard([3, 4, 2, 3, 2, 3], now), created_at: timeFrom(now, -28) },
    { ...common, id: PREVIEW_IDS.ideas[3], status: "candidate", title_working: "Forty centimetres", throughline: "The size of a grudge has nothing to do with the size of its cause.",
      belief_challenged: "That long feuds start with large wrongs.", antagonist: null, evidence_notes: null, audience_action: null, why_this_speaker: null,
      score: null, created_at: timeFrom(now, -27) },
  ];
}

const EXPANSION = {
  idea_id: PREVIEW_IDS.ideas[0], thesis: THROUGHLINE, why_it_matters: "Most estrangements are not chosen. They are the result of a minute nobody used.",
  key_points: ["The rupture is rarely the cause", "The window is short and it closes with a story", "One sentence, then stop"],
  story_candidates: [{ moment: "Walking across to the neighbour after eleven years", sensory_detail: "The fence post, still forty centimetres over", change: "He answered with a joke, and the silence ended" }],
  evidence_to_find: ["A published study on repair attempts in close relationships", "How quickly people form a fixed account of an argument"],
  contrast: { what_is: "We wait until we have the whole explanation ready.", what_could_be: "We say one true sentence while it is still small." },
};

const DOSSIER_ANSWERS: Record<string, string> = {
  controversy: "Whether an apology has to come with a full explanation to count. One side says a short apology is evasive. The other, where I stand, says the explanation is usually a defence wearing a costume.",
  misconception: "People think relationships end over the thing that happened. In the forty interviews I ran, almost nobody could recall the original offence in detail, but everyone recalled the silence afterwards.",
  why_matters: "Loneliness among adults who live near family and old friends keeps rising. A lot of it is estrangement nobody decided on, and it is cheaper to prevent than to mend ten years later.",
  disagrees: "Therapists who say naming the small thing lets the large pattern go unaddressed. Their strongest case: a quick repair can become a way of never having the real conversation.",
  how_done: "Over two years I interviewed forty people in Bristol and Cardiff who had ended a silence of five years or more, and I wrote down the first sentence each of them said.",
  lived_moment: "Standing at my neighbour's gate in March, eleven years after the fence post, saying I was rude about the fence and I have missed talking to you, and watching him look at the post.",
  original_work: "The collection of forty first sentences. As far as I can find nobody has gathered what people actually say at the moment a long silence ends.",
  first_step: "The next time a conversation goes wrong they say one plain sentence about the small thing within ninety seconds, and then they stop talking.",
};

// ---------------------------------------------------------------------------------------------------------------
// Applications.
const readiness = (pass: boolean): Readiness => ({
  scores: APPLICATION_RUBRIC.map((r) => ({ criterion: r.n, level: (pass ? 3 : r.n === 3 ? 2 : 3) as 1 | 2 | 3 | 4, reason: `Sample note on "${r.name}".` })),
  gate_passed: pass,
  linter: { flags: [], blocking: false },
  rewrites: pass ? [] : [{ field: "why_you", text: "Lead with the forty interviews, then the fence." }],
  organizer_eyes: "A clear single idea with a story only this speaker has. The why-now paragraph could use the event's own theme words.",
});

const ANSWERS = {
  idea_statement: "A relationship is not decided by the rupture. It is decided by the repair, and the repair has a window of about ninety seconds. I spent eleven years not speaking to a neighbour over a fence post, and two years interviewing forty people who ended silences like mine. Nearly all of them ended it with one short sentence about a small thing.",
  one_sentence: "Relationships are decided in the ninety seconds after the argument, not by the argument.",
  why_you: "I lived the eleven-year version, then collected the first sentences of forty people who ended a long silence.",
  bio_150: "Priya Member mediates for a residents' association in Bristol and collects the first sentences people say when a long silence ends.",
};

function applications(p: PreviewProfile, evs: Row[], now: Date): Row[] {
  const blank = { user_id: p.userId, talk_id: p.talkId, event_name_manual: null, answers: {}, answer_sources: {}, ai_originals: {}, research_answers: null, readiness: null, readiness_passed: false,
    applied_at: null, follow_up_at: null, follow_up_sent_at: null, follow_up_draft: null, decision_date: null, no_enquiries: false, outcome: null, outcome_at: null, outcome_reason: null,
    event_date: null, notes: null, authorship: null, counts_toward_100: false, stale: false, feedback_requested_at: null, pitch_variant_id: null, parked_at: null, cycle_year: now.getUTCFullYear() };
  const research = { theme_in_own_words: "They are asking what it takes to mend something instead of replacing it.", past_talk_watched: "Last year's talk on repair cafes: she opened with an object in her hand.", why_this_audience: "A city audience that mostly lives close to people it has stopped talking to." };
  const forEvent = (i: number) => ({ event_id: evs[i].id, events: tracked(evs[i]), event_date: evs[i].event_date });
  if (p.role === "trial") {
    return [{ ...blank, ...forEvent(0), id: PREVIEW_IDS.applications[0], status: "planned", created_at: timeFrom(now, -2), updated_at: timeFrom(now, -2) }];
  }
  return [
    { ...blank, ...forEvent(0), id: PREVIEW_IDS.applications[0], status: "drafting", research_answers: research, answers: { idea_statement: ANSWERS.idea_statement, one_sentence: ANSWERS.one_sentence },
      answer_sources: { idea_statement: "member", one_sentence: "member" }, authorship: { your_words_pct: 92 }, notes: "Theme is Repair. Lead with the fence.", created_at: timeFrom(now, -9), updated_at: timeFrom(now, -1) },
    { ...blank, ...forEvent(1), id: PREVIEW_IDS.applications[1], status: "ready", research_answers: research, answers: ANSWERS, answer_sources: { idea_statement: "member", one_sentence: "member", why_you: "member", bio_150: "bio_150" },
      readiness: readiness(true), readiness_passed: true, authorship: { your_words_pct: 88 }, created_at: timeFrom(now, -14), updated_at: timeFrom(now, -2) },
    { ...blank, ...forEvent(2), id: PREVIEW_IDS.applications[2], status: "applied", research_answers: research, answers: ANSWERS, answer_sources: { idea_statement: "member", one_sentence: "member", why_you: "member", bio_150: "member" },
      readiness: readiness(true), readiness_passed: true, applied_at: dayFrom(now, -12), follow_up_at: dayFrom(now, 9), counts_toward_100: true, authorship: { your_words_pct: 95 }, created_at: timeFrom(now, -25), updated_at: timeFrom(now, -12) },
    { ...blank, ...forEvent(3), id: PREVIEW_IDS.applications[3], status: "declined", research_answers: research, answers: ANSWERS, readiness: readiness(true), readiness_passed: true, applied_at: dayFrom(now, -40),
      outcome: "declined", outcome_at: dayFrom(now, -6), outcome_reason: "They chose speakers with a link to the university.", decision_date: dayFrom(now, -6), counts_toward_100: true, created_at: timeFrom(now, -48), updated_at: timeFrom(now, -6) },
    { ...blank, ...forEvent(4), id: PREVIEW_IDS.applications[4], status: "planned", created_at: timeFrom(now, -3), updated_at: timeFrom(now, -3) },
  ];
}

// ---------------------------------------------------------------------------------------------------------------
// Write: brief, outline, script. The script is the app's own sample script, so the drills and the timer have text.
const BRIEF_ANSWERS: Record<string, string> = {
  idea: "A relationship is not decided by the argument. It is decided by what happens in the ninety seconds after it, and one plain sentence in that window closes the gap.",
  belief: "Most people believe a rift is about the thing that happened, and that a real apology needs a full explanation. Therapists who favour talking everything through would disagree with me.",
  story: "My neighbour moved a fence post forty centimetres. We did not speak for eleven years. One March morning I walked over and said one sentence, and he answered with a joke.",
  evidence: "Forty interviews with people who ended a silence of five years or more. I still need a published source on how fast people fix their account of an argument.",
  action: "Say one sentence about the small thing within ninety seconds, then stop.",
  why_me: "I lived the eleven-year version and collected the first sentences of forty people who ended theirs.",
  not_claiming: "I am not claiming this mends abuse or betrayal, and I am not selling a method or a course.",
};

const outlineDoc = (): OutlineDoc => ({
  sections: SAMPLE_SCRIPT.sections.map((s, i) => ({
    id: s.id, kind: s.kind, purpose: ["Open inside the eleven-year silence", "Show the audience their own fence post", "State the idea and name it", "Give the three parts and the proof", "Say what changes if it is true", "Land on the fence"][i] ?? s.title,
    talking_points: [
      { id: `${s.id}-p1`, kind: i === 0 || i === 3 ? "story" : "claim", text: s.text.split(". ")[0].slice(0, 140), source: "brief", consent: i === 0 || i === 3 ? "named_with_permission" : "not_a_story" },
      { id: `${s.id}-p2`, kind: i === 3 ? "to_find" : "example", text: i === 3 ? "A published source on repair attempts" : `${s.title}: one concrete example`, source: i === 3 ? "to_find" : "idea_card", consent: "not_a_story" },
    ],
    story_slot: i === 0 || i === 3, target_seconds: s.target_seconds, target_words: Math.round((s.target_seconds / 60) * 150), ending_point: s.ending_point,
  })),
});

const scriptDoc = (): ScriptDoc => ({ sections: SAMPLE_SCRIPT.sections.map((s) => ({ ...s, covered_point_ids: [`${s.id}-p1`, `${s.id}-p2`] })) });

const scriptRubric = (): ScriptRubric => ({
  scores: SCRIPT_RUBRIC.map((r, i) => ({ criterion: r.n, level: (i % 3 === 0 ? 4 : 3) as 1 | 2 | 3 | 4, reason: `Sample note on "${r.name}".` })),
  lock_gate_passed: true, quirks: [],
  strongest_line: "Eleven years is a long time to be angry about forty centimetres.",
  weakest_line: "It has three parts.",
  next_step: "Time one full run aloud before you change another word.",
});

const BEAT_STATES: BeatState[] = ["cold", "known", "known", "learning", "learning", "new"];
function beatRows(now: Date): BeatRow[] {
  return splitBeats(scriptDoc(), 150).map((b, i) => {
    const state = BEAT_STATES[i % BEAT_STATES.length];
    const due = state === "new" || (state === "learning" && i % 2 === 0);
    return { ...b, id: uuid(14, i + 1), stage_note: i === 0 ? "Stand still for the first line." : null, state, next_review_at: dayFrom(now, due ? 0 : 3), interval_days: state === "cold" ? 14 : state === "known" ? 7 : state === "learning" ? 3 : 1, hits: state === "new" ? 0 : 3, misses: state === "learning" ? 1 : 0, due };
  });
}

const PITCH_FIELDS: PitchFields = {
  titles: [TALK_TITLE, "One sentence, then stop", "Forty centimetres"],
  one_sentence: ANSWERS.one_sentence,
  idea_statement: ANSWERS.idea_statement,
  why_now: "More adults than ever live near people they no longer speak to. Most of those silences were never decided; they set while nobody was looking.",
  why_you: ANSWERS.why_you,
  accomplishment: "Collected the first sentences of forty people who ended a silence of five years or more.",
  bio_150: ANSWERS.bio_150,
  bio_250: `${ANSWERS.bio_150} She began the project after ending an eleven-year silence with her own neighbour.`,
  youtube_bio: "Priya Member mediates for a residents' association in Bristol. She collects the first sentences people say when a long silence ends.",
  links: "https://priya.example.org",
};

// ---------------------------------------------------------------------------------------------------------------
// Flags: every feature flag the screens ask about is on in preview, so no screen sends the visitor back to Today.
const FLAG_KEYS = ["workspace_v2", "phase2_amplify", "phase2b", "story_extract", "title_workshop", "slides_checklist", "interview_prep", "interview_feedback", "event_intel", "stage_ladder", "clip_plan", "quote_cards", "quote_carousel", "press_kit", "article_pitches", "talk_stats", "outcome_capture"];

// ---------------------------------------------------------------------------------------------------------------
// The five-stage workspace and the six speaker brand features (migration 0041). Paid and admin members have a worked
// example of each. The free member has none of it: the screens show the members-only page and nothing half-real.
// Every computed value comes from the app's own rules (sentences, scorecard, visibility, plan), never from a typed
// number, so a sample cannot contradict the rules a screen applies to it.
const NEW_TABLES = ["talk_sentences", "audience_avatars", "story_bank", "whats_new_items", "readiness_scorecards", "visibility_checks", "stage_plans", "workspace_checklists", "field_versions", "workspace_step_marks"] as const;

const AVATAR_PROFILE = {
  organizer: {
    looks_for: ["One idea the audience has not heard before, said in a sentence", "A story only this speaker can tell", "A sign that the speaker has already held a room"],
    rejects: [
      { reason: "The idea reads like a method or a course", tied_to: "Your idea is an observation about repair. Keep any step-by-step language out of the pitch." },
      { reason: "The pitch explains the topic and has no personal story", tied_to: "You have the fence story. Open the pitch with it." },
    ],
  },
  audience: {
    who: "Adults in a mid-sized city who live near family, friends or neighbours they no longer speak to",
    cares_about: ["Mending something before it sets", "A small thing they can do this week", "Hearing from someone who has been there"],
  },
  myths: [
    { myth: "A real apology has to explain everything", how_the_talk_answers: "The talk shows that the first sentence only has to be short and true." },
    { myth: "It is wiser to wait until you are calm", how_the_talk_answers: "The talk gives the ninety-second window and says why waiting closes it." },
  ],
  pitch_angles: ["Eleven years of silence ended with one sentence", "What forty people said first when a long silence ended", "The ninety-second repair, in one line"],
  needs_from_speaker: ["A published source for the ninety-second window", "One sentence on who this talk is not for"],
};

// What our system might answer for each of the eight points. Only the merge below turns these into scores.
const MODEL_DIMENSIONS: ModelDimension[] = [
  { key: "idea_originality", level: 3, reason: "The idea names a belief it challenges and who disagrees.", fix: "Add the strongest case against your idea in one plain sentence." },
  { key: "hook_clarity", level: 2, reason: "The idea sentence runs past fifteen words, so it is hard to repeat.", fix: "Cut your idea sentence to fifteen words or fewer." },
  { key: "story_strength", level: 3, reason: "Four core stories are saved, each with a clear moment.", fix: "Finish the audience story with a turning point and a takeaway." },
  { key: "bio_authority", level: 3, reason: "The bio opens with the idea, and two earlier stages are logged.", fix: "Add the result of your Cardiff talk to your bio." },
  { key: "video_presence", level: 1, reason: "No pitch video link is saved and the shot checklist is empty.", fix: "Add your pitch video link and tick the shots you already meet." },
  { key: "target_fit", level: 3, reason: "Three events are tracked and the organizer profile is saved.", fix: "Read one tracked event's theme and note what it asks for." },
  { key: "pitch_sharpness", level: 2, reason: "The idea statement is shorter than most organizers read.", fix: "Bring your idea statement to between 150 and 260 words." },
  { key: "stage_readiness", level: 2, reason: "The brief and prior stages are in place; the pitch self-review is empty.", fix: "Type a short self-review of your pitch." },
];

function workspaceData(p: PreviewProfile, now: Date, full: boolean, tracked: number): { tables: Record<string, Row[]>; fact: (talkId: unknown) => unknown } {
  const none = Object.fromEntries(NEW_TABLES.map((t) => [t, [] as Row[]])) as Record<string, Row[]>;
  // The free member has no pitch pack, no stories and no new rows: the facts say so, and the shell still shows.
  if (!full) return { tables: none, fact: (talkId) => (talkId === p.talkId ? factsOf(none, false) : null) };
  const own = { talk_id: p.talkId, user_id: p.userId };
  const ago = (d: number) => timeFrom(now, -d);

  // Sentences: the text and the "complete" flag come from compose and isComplete.
  const sentence = (key: SentenceKey, parts: Record<string, string>, source: FieldSource, days: number, free?: string): Row => {
    const mode = free === undefined ? "builder" : "freeform";
    const text = free ?? compose(key, parts);
    return { ...own, key, parts, sentence: text, mode, source, complete: isComplete(key, parts, mode, text), created_at: ago(days + 1), updated_at: ago(days) };
  };
  const talk_sentences = [
    sentence("promise", { who: "people who have stopped speaking to someone close", verb: "see", what: "the ninety seconds after an argument as a window", result: "say one plain sentence and stop" }, "member", 12),
    sentence("divergent", { usual: "that a good apology explains everything", instead: "that the apology that works is one short sentence" }, "system", 11),
    sentence("party", {}, "polish", 10, "It is about the ninety seconds after an argument, and why one short sentence in that window mends more than a long explanation does later."),
    sentence("thesis", { belief: "a relationship breaks over what was said", claim: "it breaks over the silence after" }, "member", 6),
    sentence("hook", { assumed: "the argument", claim: "the ninety seconds after it" }, "member", 9),
    sentence("bio", { name: p.displayName, role: "community mediator", work: "collects the first sentences people say when a long silence ends", proof: "She has interviewed forty people in Bristol and Cardiff", pronoun: "She", place: "Bristol" }, "member", 8),
  ];

  // Story Bank: four of the seven core types written, one started, one older notes story, one saved from What's new.
  const story = (n: number, type: StoryType | null, title: string, moment: string, turning_point: string, takeaway: string, themes: string[], placement: string, origin: string, days: number, prompt_key: string): Row =>
    ({ id: PREVIEW_IDS.stories[n], ...own, prompt_key, raw_notes: "", title, moment, turning_point, takeaway, placement, story_type: type, themes, origin, created_at: ago(days), updated_at: ago(days) });
  const story_bank = [
    story(0, "origin", "The fence post", "In March eleven years ago my neighbour moved a fence post forty centimetres onto my side. I said nothing and so did he.", "A year in, I stopped using the front door when his car was outside.", "A small wrong grows when nobody names it.", ["silence", "neighbours"], "hook", "core_prompt", 20, "origin"),
    story(1, "turning_point", "The gate in March", "Eleven years later I walked to his gate and said one sentence about the fence.", "He looked at the post, then at me, and made a joke.", "The first sentence only has to be true and short.", ["repair", "courage"], "middle", "core_prompt", 19, "turning_point"),
    story(2, "proof", "Forty first sentences", "I wrote down the first sentence of forty people who ended a silence of five years or more.", "Thirty-one of them used fewer than fifteen words.", "Repair is short.", ["repair", "evidence"], "middle", "core_prompt", 18, "proof"),
    story(3, "failure_lesson", "The long apology", "Years before, I wrote my sister a three-page apology and she never replied.", "I read it aloud and heard a defence.", "An explanation is not an apology.", ["apology"], "close", "core_prompt", 17, "failure_lesson"),
    story(4, "audience_win", "The residents' meeting", "", "", "", [], "middle", "core_prompt", 5, "audience_win"),
    story(5, null, "The second fence", "A resident asked me to help with a hedge that had gone over a boundary.", "", "", [], "backup", "notes", 30, "notes_1"),
    story(6, null, "The radio call", "After a local radio segment a listener wrote that she had called her brother that night.", "She said she kept it to one sentence.", "A short sentence travels.", ["repair"], "backup", "whats_new", 2, `whats_new:${PREVIEW_IDS.whatsNew[2]}`),
  ];

  const whats_new_items = [
    { id: PREVIEW_IDS.whatsNew[0], ...own, kind: "win", body: "A local radio show asked me to talk about the forty interviews next month.", link: "https://radio.example.org/segments/repair", happened_on: dayFrom(now, -3), status: "new", draft: null, story_id: null, created_at: ago(3), updated_at: ago(3) },
    { id: PREVIEW_IDS.whatsNew[1], ...own, kind: "update", body: "On Saturday I met my neighbour at the fence. We talked about his tomatoes for ten minutes and neither of us mentioned the post.", link: null, happened_on: dayFrom(now, -5), status: "drafted",
      draft: { title: "The tomatoes", moment: "On Saturday I met my neighbour at the fence and we talked about his tomatoes for ten minutes.", turning_point: "Neither of us mentioned the post.", takeaway: "After a repair, the ordinary talk comes back first.", placement: "close", story_type: "audience_win", themes: ["repair", "neighbours"], missing: ["How long was it since you last spoke like this?"] },
      story_id: null, created_at: ago(5), updated_at: ago(5) },
    { id: PREVIEW_IDS.whatsNew[2], ...own, kind: "media", body: "After the radio segment a listener wrote to say she called her brother that night and kept it to one sentence.", link: null, happened_on: dayFrom(now, -2), status: "saved", draft: null, story_id: PREVIEW_IDS.stories[6], created_at: ago(2), updated_at: ago(2) },
  ];

  // The scorecard: the saved facts above, run through the real rules, then merged with sample model answers.
  const sentenceDone = (k: SentenceKey) => talk_sentences.find((r) => r.key === k)?.complete === true;
  const coreStories = story_bank.filter((r) => r.story_type).map((r) => ({ type: r.story_type as StoryType, title: String(r.title), moment: String(r.moment), turningPoint: String(r.turning_point), takeaway: String(r.takeaway) }));
  const evidence: RuleEvidence = {
    ideaLocked: true, ideaGatePassed: true, beliefChallenged: "Most people think a relationship breaks because of what was said.", ideaSentence: THROUGHLINE, whyYou: ANSWERS.why_you,
    partySaved: sentenceDone("party"), promiseComplete: sentenceDone("promise"), coreStories, bio: String(PITCH_FIELDS.bio_150), priorStages: 2,
    pitchVideoLink: false, shotsTicked: 0, selfReviewAnswers: 0, trackedEvents: tracked, savedEventsActionable: Math.min(tracked, 2), avatarSaved: true,
    pitchPack: true, pitchPackStale: false, ideaStatementWords: wordCount(ANSWERS.idea_statement), briefReady: true, accepted: false,
    scriptLocked: true, fitToTime: true, beatsMastered: 0, beatsTotal: 0,
  };
  // The first run was a basic check made before the party version, the audience profile and the later stories existed.
  const earlier: RuleEvidence = { ...evidence, partySaved: false, promiseComplete: false, avatarSaved: false, coreStories: coreStories.slice(0, 2), priorStages: 1 };
  const run = (id: string, days: number, hash: string, e: RuleEvidence, model: ModelDimension[] | null): Row => {
    const m = mergeScorecard(dimensionRules(e), model);
    return { id, ...own, method: m.method, overall: m.overall, lowest_dimension: m.lowest_dimension, dimensions: m.dimensions, top_fixes: m.top_fixes, evidence_hash: hash, llm_call_id: null, created_at: ago(days) };
  };
  const readiness_scorecards = [run(PREVIEW_IDS.scorecards[0], 2, "preview-run-2", evidence, MODEL_DIMENSIONS), run(PREVIEW_IDS.scorecards[1], 16, "preview-run-1", earlier, null)];
  const latest = readiness_scorecards[0] as unknown as ScorecardRow;

  // Visibility: two pages and a talk link, read by the real checks, plus the member's own answers.
  const page = (path: string, title: string, description: string, linkTexts: string[]): PageFetch => ({ ok: true, finalUrl: `https://priya.example.org${path}`, title, description, ogTitle: "", ogDescription: "", h1: p.displayName, linkTexts });
  const automated = evaluatePages({
    name: p.displayName, ideaSentence: THROUGHLINE,
    pages: [page("/", `${p.displayName}, community mediator`, `${p.displayName} collects the first sentences people say when a long silence ends.`, ["Talks", "Press", "Contact"]), page("/talks", `Talks | ${p.displayName}`, "A relationship is decided by the repair, and the repair has a ninety-second window.", ["Home", "Contact me"])],
    talk: { ok: true, host: "video.example.org", title: `The ninety-second repair, a talk by ${p.displayName}`, author: p.displayName },
    workspace: { priorStage: true, bioSaved: true },
  });
  const self_audit = { self_search_first_page: "yes", self_first_result_yours: "yes", self_nothing_outdated: "partly", self_linkedin_headline: "partly", self_same_photo: "no", self_bio_leads_idea: "yes", self_third_party: "no", self_find_speaking: "partly", self_topics_listed: "no" };
  const scored = scoreVisibility(automated, self_audit);
  const checked = ago(4);
  const visibility_checks = [{
    ...own, links: { website: "https://priya.example.org/", pages: ["https://priya.example.org/talks"], talk: "https://video.example.org/watch/the-ninety-second-repair" },
    automated, self_audit, pillars: scored.pillars, score: scored.score, checked_at: checked,
    review: {
      headline: "A curator finds a clear idea and a real body of work, but little that shows you speaking.",
      pillars: [
        { key: "search", finding: "Your name finds your own site first, and the title says what you do." },
        { key: "positioning", finding: "The idea shows in the title and description of your pages." },
        { key: "proof", finding: "A talks section and a contact link are there; no one else vouches for the work in public." },
        { key: "footprint", finding: "The talk link opens and carries your name; your topics are not listed anywhere public." },
      ],
      fixes: [{ pillar: "proof", text: "Ask one person who has heard you speak to write two lines you can show." }, { pillar: "footprint", text: "List your three talk topics on your website." }, { pillar: "positioning", text: "Use one photo and one description everywhere." }],
      at: checked, based_on: { mark: basisMark(checked, self_audit), checked_at: checked, answered: Object.keys(self_audit).length },
    },
    history: appendHistory([{ at: ago(20), score: Math.max(0, scored.score - 14) }], checked, scored.score), created_at: ago(20), updated_at: checked,
  }];

  // The plan starts from the latest scorecard's lowest and second lowest areas; a few actions are ticked.
  const { anchor, second, source } = pickAnchor({ scorecard: latest, rules: null });
  let weeks = buildWeeks(anchor, second);
  for (const id of [weeks[0].actions[0].id, weeks[0].actions[1].id, weeks[1].actions[0].id]) weeks = applyTick(weeks, id, true, ago(1)).weeks;
  const stage_plans = [{
    id: PREVIEW_IDS.stagePlan, ...own, status: "active", anchor_dimension: anchor, anchor_source: source, scorecard_id: latest.id, starts_on: dayFrom(now, -6),
    where_start: "I start with the short version of my idea. Everything else in my pitch leans on it.", weeks, actions_total: countTotal(weeks), actions_done: countDone(weeks), tailored: false, created_at: ago(6), updated_at: ago(1),
  }];

  const workspace_checklists = [{ ...own, key: "before_pitch", ticks: { idea_sentence: true, theme_read: true, bio_opens_idea: true }, runs: 1, last_reset_at: ago(20), created_at: ago(30), updated_at: ago(3) }];

  // Previous versions: one pitch box and one sentence, each with all three sources.
  const version = (n: number, field_key: string, value: string, source: FieldSource, days: number): Row => ({ id: PREVIEW_IDS.fieldVersions[n], ...own, field_key, value, source, llm_call_id: null, created_at: ago(days) });
  const field_versions = [
    version(0, "pitch.one_sentence", "Relationships are decided by a repair window, not by the argument.", "system", 16),
    version(1, "pitch.one_sentence", "Relationships are decided in the ninety seconds after an argument.", "polish", 15),
    version(2, "pitch.one_sentence", ANSWERS.one_sentence, "member", 14),
    version(3, "sentence.promise", "I help people see repair as a short window.", "system", 13),
    version(4, "sentence.promise", "I help people see the ninety seconds after an argument as a window, so they say one plain sentence.", "polish", 12.5),
    version(5, "sentence.promise", String(talk_sentences[0].sentence), "member", 12),
  ];

  const tables: Record<string, Row[]> = {
    talk_sentences,
    audience_avatars: [{ ...own, profile: AVATAR_PROFILE, system_profile: AVATAR_PROFILE, notes: "Ask the Cardiff organizers whether they want a local example.", idea_id: PREVIEW_IDS.ideas[0], idea_revision: 1, created_at: ago(15), updated_at: ago(7) }],
    story_bank, whats_new_items, readiness_scorecards, visibility_checks, stage_plans, workspace_checklists, field_versions, workspace_step_marks: [],
  };
  return { tables, fact: (talkId) => (talkId === p.talkId ? factsOf(tables, true) : null) };
}

// workspace_facts, in the snake_case shape of the database function (0041), computed from the same rows.
function factsOf(t: Record<string, Row[]>, pitchPack: boolean) {
  const text = (v: unknown) => typeof v === "string" && v.trim() !== "";
  const newest = (a: Row, b: Row) => String(b.created_at).localeCompare(String(a.created_at));
  const latest = [...t.readiness_scorecards].sort(newest)[0];
  const share = (r: Row) => Number(r.actions_done) / Math.max(Number(r.actions_total), 1);
  const plan = [...t.stage_plans].sort((a, b) => share(b) - share(a) || newest(a, b))[0];
  const visibility = t.visibility_checks[0];
  return {
    sentences: Object.fromEntries(t.talk_sentences.map((r) => [r.key, r.complete])),
    core_story_types: [...new Set(t.story_bank.filter((r) => r.story_type != null && text(r.title) && text(r.moment)).map((r) => r.story_type))],
    avatar: t.audience_avatars.some((r) => Object.keys((r.profile ?? {}) as object).length > 0),
    pitch_pack: pitchPack,
    scorecards: t.readiness_scorecards.length,
    latest_scorecard: latest ? { id: latest.id, overall: latest.overall, lowest: latest.lowest_dimension, created_at: latest.created_at } : null,
    visibility_score: visibility ? (visibility.score ?? null) : null,
    plan: plan ? { id: plan.id, done: plan.actions_done, total: plan.actions_total, status: plan.status } : null,
    whats_new_open: t.whats_new_items.filter((r) => r.status === "new").length,
    skipped: t.workspace_step_marks.map((r) => r.step_key),
  };
}

// ---------------------------------------------------------------------------------------------------------------
// Admin screens: counts and dates only, for a small invented member base.
function adminData(now: Date, evs: Row[]) {
  const subs = [
    { id: "sub_preview_1", email: PROFILES.paid.email, status: "active", plan: "founding", period: "monthly", founding: true, amount_cents: 1700, monthly_cents: 1700, period_end: timeFrom(now, 19), cancel_at: null, canceled_at: null },
    { id: "sub_preview_2", email: PROFILES.admin.email, status: "active", plan: "founding", period: "twelve_month", founding: true, amount_cents: 14700, monthly_cents: 1225, period_end: timeFrom(now, 210), cancel_at: null, canceled_at: null },
    { id: "sub_preview_3", email: "jordan@members.example", status: "past_due", plan: "regular", period: "monthly", founding: false, amount_cents: 9700, monthly_cents: 9700, period_end: timeFrom(now, -2), cancel_at: null, canceled_at: null },
  ];
  const addons = [
    { id: PREVIEW_IDS.purchases[0], email: PROFILES.paid.email, kind: "application_review", amount_cents: 49700, purchased_at: timeFrom(now, -9), review_status: "returned", due_at: dayFrom(now, -2), refunded_at: null },
    { id: PREVIEW_IDS.purchases[1], email: PROFILES.paid.email, kind: "script_review", amount_cents: 49700, purchased_at: timeFrom(now, -3), review_status: "submitted", due_at: dayFrom(now, 4), refunded_at: null },
    { id: PREVIEW_IDS.purchases[2], email: PROFILES.admin.email, kind: "application_review", amount_cents: 49700, purchased_at: timeFrom(now, -21), review_status: "returned", due_at: dayFrom(now, -14), refunded_at: null },
  ];
  const member = (i: number, email: string, name: string, over: Row) => ({
    user_id: PREVIEW_IDS.members[i], email, display_name: name, role: "member", access: "active", plan: "spark", billing_period: null, founding_price: false, trial_ends_at: null, plan_ends_at: null,
    extension_active: false, region: "GB", stage: "discover", path: "apply", ideas_locked: 0, prior_stages: 0, applications_sent: 0, ready_applications: 0, credits_this_month: 0,
    last_activity_at: timeFrom(now, -i - 1), created_at: timeFrom(now, -30 - i * 7), ...over,
  });
  const forRole = (p: PreviewProfile) => ({
    user_id: p.userId, email: p.email, display_name: p.displayName, role: p.appRole, access: "active", plan: p.plan, billing_period: p.billingPeriod, founding_price: p.foundingPrice,
    trial_ends_at: p.plan === "spark" ? timeFrom(now, -2) : null, plan_ends_at: p.paidPlan ? timeFrom(now, p.billingPeriod === "twelve_month" ? 210 : 19) : null, extension_active: false, region: "GB",
    stage: p.stage, path: "apply", ideas_locked: 1, prior_stages: p.role === "trial" ? 0 : 2, applications_sent: p.role === "trial" ? 0 : 2, ready_applications: p.role === "trial" ? 0 : 2,
    credits_this_month: p.aiCreditsThisMonth, last_activity_at: timeFrom(now, 0), created_at: timeFrom(now, -60),
  });
  const members = [
    forRole(PROFILES.admin), forRole(PROFILES.paid), forRole(PROFILES.trial),
    member(0, "jordan@members.example", "Jordan Reyes", { plan: "regular", billing_period: "monthly", stage: "write", ideas_locked: 1, applications_sent: 6, ready_applications: 5, credits_this_month: 31, plan_ends_at: timeFrom(now, -2) }),
    member(1, "mei@members.example", "Mei Tanaka", { plan: "founding", billing_period: "six_month", founding_price: true, stage: "apply", ideas_locked: 1, applications_sent: 11, ready_applications: 9, credits_this_month: 58, plan_ends_at: timeFrom(now, 96) }),
    member(2, "olu@members.example", "Olu Adeyemi", { trial_ends_at: timeFrom(now, 2), stage: "position", credits_this_month: 4 }),
    member(3, "curator@onebigtalk.example", "Casey Curator", { role: "curator", stage: null, path: null }),
  ];
  return {
    members,
    funnel: [
      { step: "Signed up", members: 64 }, { step: "Idea locked", members: 41 }, { step: "Brief written", members: 27 }, { step: "Applied", members: 22 },
      { step: "Script locked", members: 9 }, { step: "Accepted", members: 3 }, { step: "Published", members: 1 },
    ],
    overview: {
      mrr_cents: 61200, active_subscriptions: 18, past_due: 1, founding_seats_remaining: 12, founding_active: 18, members_by_plan: { spark: 44, founding: 18, regular: 2 }, trials_active: 7,
      ai_cost_total_usd: 38.42, credits_settled_this_month: 912,
      ai_cost_this_month: [{ action: "idea_spark", calls: 61, cost_usd: 9.15, errors: 1 }, { action: "script_draft", calls: 14, cost_usd: 16.8, errors: 0 }, { action: "readiness_review", calls: 37, cost_usd: 7.4, errors: 0 }, { action: "pitch_pack", calls: 22, cost_usd: 5.07, errors: 2 }],
      allowances_this_month: { idea_batches: 61, tailored_applications: 48, outlines: 19, script_drafts: 14, editing_passes: 87 },
      reviews_open: 1, reviews_overdue: 0, events_total: 412, events_verified: 268, events_with_deadline: 173,
    },
    aiSettings: {
      flags: FLAG_KEYS.map((key) => ({ key, enabled: true, note: "Sample flag, on in preview", updated_at: timeFrom(now, -14) })),
      prompt_versions: [], eval_runs: [],
      cost_by_model_30d: [{ model: "sample-large", calls: 96, cost_usd: 31.2 }, { model: "sample-small", calls: 241, cost_usd: 7.22 }],
    },
    audit: [
      { id: 4, at: timeFrom(now, -1), actor_email: PROFILES.admin.email, actor_role: "admin", action: "set_flag", resource_type: "feature_flag", resource_id: "press_kit", details: { enabled: true } },
      { id: 3, at: timeFrom(now, -2), actor_email: "curator@onebigtalk.example", actor_role: "curator", action: "event.verify", resource_type: "event", resource_id: String(evs[0].id), details: { status: "open" } },
      { id: 2, at: timeFrom(now, -5), actor_email: PROFILES.admin.email, actor_role: "admin", action: "set_plan", resource_type: "membership", resource_id: PREVIEW_IDS.members[1], details: { plan: "founding", period: "six_month" } },
      { id: 1, at: timeFrom(now, -9), actor_email: null, actor_role: null, action: "plan_purchased", resource_type: "membership", resource_id: PROFILES.paid.userId, details: { plan: "founding" } },
    ],
    auditNames: {
      users: Object.fromEntries(members.map((m) => [m.user_id, m.email])),
      events: Object.fromEntries(evs.map((e) => [String(e.id), String(e.name)])), owners: {},
    },
    billing: {
      unmatched_checkouts: [], unpaid_renewals: [],
      founding_seats_remaining: 12, revenue_this_month_cents: 160400, tax_this_month_cents: 12800, refunds_this_month_cents: 1700, disputes_this_month_cents: 0,
      overlapping_subscriptions: [], subscriptions: subs, addons,
      invoices: [
        { id: "in_preview_1", email: PROFILES.paid.email, amount_paid_cents: 1700, tax_cents: 136, refunded_cents: 0, disputed_cents: 0, status: "paid", paid_at: timeFrom(now, -11), url: null },
        { id: "in_preview_2", email: PROFILES.paid.email, amount_paid_cents: 49700, tax_cents: 3976, refunded_cents: 0, disputed_cents: 0, status: "paid", paid_at: timeFrom(now, -9), url: null },
        { id: "in_preview_3", email: "mei@members.example", amount_paid_cents: 7700, tax_cents: 616, refunded_cents: 1700, disputed_cents: 0, status: "partially_refunded", paid_at: timeFrom(now, -20), url: null },
      ],
    },
    reports: {
      outcomes: { applied: 86, interview: 9, accepted: 3, declined: 31, ready_sent: 71 }, discovered_in_app_pct: 64,
      event_coverage: { total: 412, verified: 268, with_deadline: 173, deadline_coverage_pct: 42, open_calls: 57, stale_60d: 38 },
      allowance_burn: { idea_batches_pct: 34, tailored_applications_pct: 18, outlines_pct: 21, script_drafts_pct: 26, editing_passes_pct: 16, members_with_usage: 20 },
      churn: [{ plan: "founding", period: "monthly", total: 11, canceled: 1, churn_pct: 9.1 }, { plan: "founding", period: "twelve_month", total: 7, canceled: 0, churn_pct: 0 }, { plan: "regular", period: "monthly", total: 2, canceled: 0, churn_pct: 0 }],
      practice_this_week: { runs: 23, members_with_runs: 8 },
    },
    reportsV2: {
      funnel: { total_members: 64, onboarded_talks: 58, ideas_locked: 41, applied_members: 22, scripts_locked: 9, published_talks: 1 },
      ai_usage: { calls_30d: 337, total_tokens_30d: 2840000, estimated_cost_usd_30d: 38.42, by_action: [{ action: "idea_spark", calls: 61, cost_usd: 9.15 }, { action: "script_draft", calls: 14, cost_usd: 16.8 }, { action: "readiness_review", calls: 37, cost_usd: 7.4 }] },
      cohorts: [], generated_at: timeFrom(now, 0),
    },
    cohorts: [{ cohort_key: "GB", member_count: 38, total_applications: 61, accepted_count: 2, acceptance_rate: 0.0328 }, { cohort_key: "IE", member_count: 21, total_applications: 25, accepted_count: 1, acceptance_rate: 0.04 }],
  };
}

// ---------------------------------------------------------------------------------------------------------------
function build(role: PreviewRole, now: Date): PreviewDataset {
  const p = PROFILES[role];
  const full = role !== "trial";
  const evs = events(now);
  const apps = applications(p, evs, now);
  const ideaRows = full ? ideas(p, now) : ideas(p, now).slice(0, 3).map((i) => ({ ...i, score: i.status === "locked" ? i.score : null }));
  const admin = adminData(now, evs);
  const periodStart = `${now.getUTCFullYear()}-${String(now.getUTCMonth() + 1).padStart(2, "0")}-01`;
  const resetsAt = new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth() + 1, 1)).toISOString();
  const doc = scriptDoc();
  const words = scriptWords(doc);
  const seconds = estimateSeconds(words, 142);
  const beats = full ? beatRows(now) : [];
  const plan: PlanItem[] = STANDARD_PLAN.map((item, i) => ({ ...item, id: `preview-plan-${i + 1}`, done: i < 2 }));
  const version = (i: number, n: number, source: string, passKey: string | null, daysAgo: number, rubric: ScriptRubric | null) => ({
    id: PREVIEW_IDS.scriptVersions[i], script_id: PREVIEW_IDS.script, version: n, source, pass_key: passKey, word_count: words, est_seconds: seconds, post_lock: false,
    created_at: timeFrom(now, -daysAgo), rubric, rubric_slot_minutes: rubric ? 6 : null, rubric_wpm: rubric ? 142 : null, doc,
    scripts: { talk_id: p.talkId, user_id: p.userId, locked_version_id: PREVIEW_IDS.scriptVersions[2] },
  });
  const spark = evs.filter((e) => e.application_status === "open").slice(0, 3)
    // The free plan's preview carries no deadline details, as the database function returns it.
    .map((e) => ({ ...e, application_deadline: null, deadline_time: null, deadline_timezone: null, deadline_timezone_status: "unknown" }));
  const targets = (full ? [0, 2, 4] : [0, 1]).map((i, n) => ({ user_id: p.userId, talk_id: p.talkId, event_id: evs[i].id, priority: n + 1, note: n === 0 ? "Theme fits. Apply first." : "", created_at: timeFrom(now, -8 + n), events: tracked(evs[i]) }));

  const ws = workspaceData(p, now, full, targets.length);
  const tables: Record<string, Row[]> = {
    user_roles: [{ user_id: p.userId, role: p.appRole, access: "active" }],
    profiles: [{
      user_id: p.userId, display_name: p.displayName, ui_mode: "guided", segment: "professional", expertise_line: "Community mediator who studies how long silences end",
      city: "Bristol", region: "England", country_code: "GB", travel_radius_km: 300, hometown: "Cardiff", alma_mater: "Northfield University", places_lived: ["Cardiff", "Leeds"],
      expectation_acknowledged_at: timeFrom(now, full ? -58 : -4), deadline_reminders: true,
    }],
    memberships: [{
      user_id: p.userId, plan: p.plan, billing_period: p.billingPeriod, founding_price: p.foundingPrice, paused_until: null, extension_active: false, extension_until: null,
      // The free member's 3-day trial ended two days ago: the plan gates are closed, as they are for a real free member.
      trial_ends_at: p.plan === "spark" ? timeFrom(now, -2) : null, plan_ends_at: p.paidPlan ? timeFrom(now, p.billingPeriod === "twelve_month" ? 210 : 19) : null, created_at: timeFrom(now, full ? -60 : -5),
    }],
    subscriptions: p.paidPlan ? [{ id: `sub_preview_${role}`, user_id: p.userId, status: p.subscriptionStatus, plan: p.plan, period: p.billingPeriod, cancel_at: null, canceled_at: null, current_period_end: timeFrom(now, 19), updated_at: timeFrom(now, -11) }] : [],
    invoices: p.paidPlan ? [{ id: `in_preview_${role}`, user_id: p.userId, subscription_id: `sub_preview_${role}`, amount_paid_cents: 1700, refunded_cents: 0, status: "paid", paid_at: timeFrom(now, -11) }] : [],
    public_counts: [{ open_calls: 57, founding_seats_remaining: 12 }],
    feature_flags: FLAG_KEYS.map((key) => ({ key, enabled: true, note: "Sample flag, on in preview", updated_at: timeFrom(now, -14) })),
    allowances: [{
      user_id: p.userId, period_start: periodStart, resets_at: resetsAt,
      idea_batches_allowed: p.allowances.ideaBatches, idea_batches_used: p.allowancesUsed.ideaBatches,
      tailored_applications_allowed: p.allowances.tailoredApplications, tailored_applications_used: p.allowancesUsed.tailoredApplications,
      outlines_allowed: p.allowances.outlines, outlines_used: p.allowancesUsed.outlines,
      script_drafts_allowed: p.allowances.scriptDrafts, script_drafts_used: p.allowancesUsed.scriptDrafts,
      editing_passes_allowed: p.allowances.editingPasses, editing_passes_used: p.allowancesUsed.editingPasses,
      fair_use_scorecards_used: full ? 7 : 1,
    }],
    talks: [{
      id: p.talkId, user_id: p.userId, title: TALK_TITLE, path: "apply", stage: p.stage, idea_id: PREVIEW_IDS.ideas[0], slot_minutes: 6, target_wpm: 150, measured_wpm: full ? 142 : null,
      event_id: null, event_date: null, event_name_manual: null, events: null, publication: "not_delivered", published_url: null, published_at: null, archived_at: null, created_at: timeFrom(now, full ? -60 : -5),
    }],
    ideas: ideaRows,
    idea_expansions: full ? [{ ...EXPANSION, created_at: timeFrom(now, -26) }] : [],
    idea_dossiers: [{ talk_id: p.talkId, user_id: p.userId, answers: full ? DOSSIER_ANSWERS : { controversy: DOSSIER_ANSWERS.controversy, lived_moment: DOSSIER_ANSWERS.lived_moment }, pasted_material: "Community mediator in Bristol. Spent two years interviewing people who ended long silences with family, friends and neighbours.", updated_at: timeFrom(now, -4) }],
    catalogue_events: evs,
    events: evs,
    tracked_catalogue_events: evs.map(tracked),
    application_calls: evs.map((e, i) => ({ event_id: e.id, edition_year: now.getUTCFullYear() + 1, status: e.application_status, status_source_url: e.status_source_url, needs_review: false, id: uuid(15, i + 1) })),
    event_topics: evs.flatMap((e, i) => (["relationships", "community", i % 2 ? "psychology" : "conflict"]).map((tag) => ({ event_id: e.id, tag, accepted: true }))),
    organizers: [],
    target_list: targets,
    event_watches: full ? [{ user_id: p.userId, event_id: evs[5].id }] : [],
    applications: apps,
    pitch_packs: full ? [{ id: PREVIEW_IDS.pitchPack, talk_id: p.talkId, user_id: p.userId, version: 2, fields: PITCH_FIELDS, ai_fields: PITCH_FIELDS, field_sources: { one_sentence: "user", why_you: "user" }, stale: false, pitch_kit: { length_seconds: 90, checklist: {}, self_review: {}, link: null }, created_at: timeFrom(now, -16) }] : [],
    pitch_variants: [],
    writing_samples: full ? [{ id: uuid(16, 1), user_id: p.userId }] : [],
    prior_stages: full ? [
      { id: uuid(17, 1), user_id: p.userId, month: 5, year: now.getUTCFullYear() - 1, city: "Bristol", country_code: "GB", organization: "Residents' Association Annual Meeting", audience_size: 120, topic: "Ending a ten-year dispute over a shared wall", result_line: "Two neighbouring streets agreed a shared repair fund", link: null },
      { id: uuid(17, 2), user_id: p.userId, month: 10, year: now.getUTCFullYear() - 2, city: "Cardiff", country_code: "GB", organization: "Mediation Network Conference", audience_size: 300, topic: "What forty people said first", result_line: null, link: null },
    ] : [],
    idea_briefs: [full
      ? { id: PREVIEW_IDS.brief, talk_id: p.talkId, user_id: p.userId, version: 2, revision: 1, answers: BRIEF_ANSWERS, is_draft: false, char_count: Object.values(BRIEF_ANSWERS).join("").length, completeness: null, created_at: timeFrom(now, -22) }
      : { id: PREVIEW_IDS.brief, talk_id: p.talkId, user_id: p.userId, version: 1, revision: 1, answers: { idea: BRIEF_ANSWERS.idea, story: BRIEF_ANSWERS.story }, is_draft: true, char_count: (BRIEF_ANSWERS.idea + BRIEF_ANSWERS.story).length, completeness: null, created_at: timeFrom(now, -1) }],
    outlines: full ? [{ id: PREVIEW_IDS.outline, talk_id: p.talkId, user_id: p.userId, structure_template: "ted_four_beat" }] : [],
    outline_versions: full ? [
      { id: PREVIEW_IDS.outlineVersions[1], outline_id: PREVIEW_IDS.outline, version: 2, status: "final", source: "user", created_at: timeFrom(now, -19), finalized_at: timeFrom(now, -18), doc: outlineDoc(), outlines: { talk_id: p.talkId } },
      { id: PREVIEW_IDS.outlineVersions[0], outline_id: PREVIEW_IDS.outline, version: 1, status: "draft", source: "llm", created_at: timeFrom(now, -20), finalized_at: null, doc: outlineDoc(), outlines: { talk_id: p.talkId } },
    ] : [],
    scripts: full ? [{ id: PREVIEW_IDS.script, talk_id: p.talkId, user_id: p.userId, locked_version_id: PREVIEW_IDS.scriptVersions[2], outline_version_id: PREVIEW_IDS.outlineVersions[1], draft_doc: null, draft_outline_version_id: null, organizer_script_deadline: null }] : [],
    script_versions: full ? [version(2, 3, "user", null, 8, scriptRubric()), version(1, 2, "llm", "kill_the_jargon", 10, null), version(0, 1, "llm", null, 12, null)] : [],
    claims: full ? [
      { id: uuid(18, 1), script_version_id: PREVIEW_IDS.scriptVersions[2], section_id: "s1", text: "My neighbour and I did not speak for eleven years.", claim_type: "personal", risk: "low", status: "verified", source_url: null, note: "My own account.", r5_flag: false, overclaim_flag: false, created_at: timeFrom(now, -7) },
      { id: uuid(18, 2), script_version_id: PREVIEW_IDS.scriptVersions[2], section_id: "s3", text: "The repair has a window. About ninety seconds.", claim_type: "statistic", risk: "high", status: "needs_source", source_url: null, note: null, r5_flag: false, overclaim_flag: true, created_at: timeFrom(now, -7) },
    ] : [],
    timed_runs: full ? [{ id: uuid(19, 1), talk_id: p.talkId, duration_s: 318, script_version_id: PREVIEW_IDS.scriptVersions[2], started_at: timeFrom(now, -2) }] : [],
    launch_plans: full ? [{ talk_id: p.talkId, user_id: p.userId, plan, copy_kit: {}, upload_pack: {}, organizer_timeline: null, expected_upload_window: null }] : [],
    milestones: full
      ? [{ talk_id: p.talkId, key: "idea_locked", earned_at: timeFrom(now, -30) }, { talk_id: p.talkId, key: "outline_finalized", earned_at: timeFrom(now, -18) }, { talk_id: p.talkId, key: "first_application_sent", earned_at: timeFrom(now, -12) }, { talk_id: p.talkId, key: "script_locked", earned_at: timeFrom(now, -8) }, { talk_id: p.talkId, key: "first_run_under_time", earned_at: timeFrom(now, -2) }]
      : [{ talk_id: p.talkId, key: "idea_locked", earned_at: timeFrom(now, -3) }],
    week_commitments: [
      { user_id: p.userId, week_start: mondayIso(now), target: 3, completed: full ? 2 : 1, paused: false },
      { user_id: p.userId, week_start: mondayIso(new Date(now.getTime() - 7 * DAY)), target: 3, completed: 3, paused: false },
    ],
    activity_log: [{ user_id: p.userId, created_at: timeFrom(now, 0) }],
    celebration_dismissals: [],
    reviews: full ? [
      { id: PREVIEW_IDS.reviews[0], user_id: p.userId, purchase_id: PREVIEW_IDS.purchases[0], kind: "application_review", status: "returned", opened_at: null, created_at: timeFrom(now, -9), purchased_at: timeFrom(now, -9), submitted_at: timeFrom(now, -8), due_at: dayFrom(now, -2), returned_at: timeFrom(now, -3),
        application_id: PREVIEW_IDS.applications[1], script_id: null, submission_text: ANSWERS.idea_statement, submission_notes: "Is the why-now strong enough?",
        result: { organizer_eyes: "One clear idea and a story nobody else has. I would shortlist this. The why-now paragraph is the weakest part.", edits: [{ location: "Why now", before: "More adults than ever live near people they no longer speak to.", after: "In this city, one adult in four lives within a mile of someone they have stopped speaking to.", reason: "Make it local and countable, with a source." }], next_step: "Find the source for the local number, then send it." } },
      { id: PREVIEW_IDS.reviews[1], user_id: p.userId, purchase_id: PREVIEW_IDS.purchases[1], kind: "script_review", status: "submitted", created_at: timeFrom(now, -3), purchased_at: timeFrom(now, -3), submitted_at: timeFrom(now, -2), due_at: dayFrom(now, 4), returned_at: null,
        application_id: null, script_id: PREVIEW_IDS.script, submission_text: SAMPLE_SCRIPT.sections[0].text, submission_notes: null, result: null },
    ] : [],
    organizer_claims: [],
    ...ws.tables,
  };

  const admins = role === "admin";
  const rpc: PreviewDataset["rpc"] = {
    // Access, by the database's rules.
    has_member_access: () => p.memberAccess,
    has_paid_plan: () => p.paidPlan,
    // A paid plan that is not paused, an access extension, or staff. No sample member has a pause or an extension (see
    // memberships above; a test holds that), so the plan and the role are the whole answer here.
    has_paid_member_access: () => p.paidPlan || p.isAdmin,
    has_full_catalogue_access: () => p.fullCatalogue,
    is_spark_free: () => p.sparkFree,
    trial_limit_check: () => true,
    follow_up_allowed: () => "OK",
    // Reads the screens make through functions.
    spark_event_preview: () => spark,
    finder_event_by_id: (a) => evs.find((e) => e.id === a.p_event) ?? evs[0],
    ready_applications_sent: () => apps.filter((a) => a.counts_toward_100).length,
    ready_applications_detail: () => { const sent = apps.filter((a) => a.counts_toward_100).length; return [{ sent, remaining: 100 - sent, extension_eligible: false }]; },
    beat_summary: () => ({ mastered: beats.filter((b) => b.state === "known" || b.state === "cold").length, total: beats.length, due: beats.filter((b) => b.due).length }),
    beat_map: () => beats,
    recent_runs: () => (full ? [
      { id: uuid(19, 1), started_at: timeFrom(now, -2), duration_s: 318, beat_reached: beats.length, word_count: words, wpm: 142, under_slot: true },
      { id: uuid(19, 2), started_at: timeFrom(now, -5), duration_s: 371, beat_reached: beats.length, word_count: words, wpm: 122, under_slot: false },
    ] : []),
    prior_stage_overlap: () => [{ score: 0.12, is_overlap: false, shared_words: ["silence"] }],
    published_talk_count: () => 0,
    cohort_stats_summary: () => (admins ? admin.cohorts : []),
    my_calendar_token: () => "preview-calendar-token",
    // P2-M6: the preview is read-only, so reading a review marks nothing.
    mark_review_opened: () => null,
    set_talk_event_date: () => null,
    // Migration 0041: everything the progress bar needs about the new features, null for a talk that is not this member's.
    workspace_facts: (a) => ws.fact(a.p_talk),
    // Migration 0039: saves that answer with what they did. The preview stores nothing and says "saved", as its other saves do.
    save_idea_brief: (a) => ({ status: "saved", id: PREVIEW_IDS.brief, version: 1, revision: Number(a.p_revision ?? 1), is_draft: a.p_final !== true, char_count: 0 }),
    save_brief_completeness: () => true,
    save_idea_score: () => "saved",
    save_launch_kit: () => "saved",
    // P2-M7: the one allowances reader. The same numbers as the sample allowances row, plus free_plan (trial over).
    my_allowances: () => ({
      period_start: periodStart, resets_at: resetsAt,
      idea_batches_allowed: p.allowances.ideaBatches, idea_batches_used: p.allowancesUsed.ideaBatches,
      tailored_applications_allowed: p.allowances.tailoredApplications, tailored_applications_used: p.allowancesUsed.tailoredApplications,
      outlines_allowed: p.allowances.outlines, outlines_used: p.allowancesUsed.outlines,
      script_drafts_allowed: p.allowances.scriptDrafts, script_drafts_used: p.allowancesUsed.scriptDrafts,
      editing_passes_allowed: p.allowances.editingPasses, editing_passes_used: p.allowancesUsed.editingPasses,
      free_plan: p.sparkFree,
    }),
    // Admin reads: sample numbers for the admin role, nothing for anyone else (they never reach these screens).
    admin_funnel: () => (admins ? admin.funnel : null),
    admin_overview: () => (admins ? admin.overview : null),
    admin_ai_settings: () => (admins ? admin.aiSettings : null),
    admin_audit: () => (admins ? admin.audit : null),
    admin_audit_names: () => (admins ? admin.auditNames : null),
    admin_billing: () => (admins ? admin.billing : null),
    admin_members: (a) => {
      if (!admins) return null;
      const q = typeof a.p_query === "string" ? a.p_query.trim().toLowerCase() : "";
      return q ? admin.members.filter((m) => `${m.email} ${m.display_name ?? ""}`.toLowerCase().includes(q)) : admin.members;
    },
    admin_member_timeline: () => (admins ? [
      { at: timeFrom(now, -2), kind: "activity", label: "practice_block" }, { at: timeFrom(now, -8), kind: "milestone", label: "script_locked" },
      { at: timeFrom(now, -12), kind: "milestone", label: "first_application_sent" }, { at: timeFrom(now, -30), kind: "milestone", label: "idea_locked" },
    ] : null),
    admin_member_allowances: () => (admins ? { idea_batches_used: 2, idea_batches_allowed: 10, tailored_applications_used: 3, tailored_applications_allowed: 15, outlines_used: 1, outlines_allowed: 5, script_drafts_used: 1, script_drafts_allowed: 3, editing_passes_used: 4, editing_passes_allowed: 30 } : null),
    admin_reports: () => (admins ? admin.reports : null),
    admin_reports_v2: () => (admins ? admin.reportsV2 : null),
  };
  // Staff see every review and every claim; a member sees their own. The admin's queue holds the paid sample
  // member's two reviews and one of the admin's own.
  if (admins) {
    const own = { ...tables.reviews[0], id: PREVIEW_IDS.reviews[2], purchase_id: PREVIEW_IDS.purchases[2], created_at: timeFrom(now, -21), purchased_at: timeFrom(now, -21), submitted_at: timeFrom(now, -20), due_at: dayFrom(now, -14), returned_at: timeFrom(now, -15) };
    tables.reviews = [...tables.reviews.map((r) => ({ ...r, user_id: PROFILES.paid.userId })), own];
    tables.organizer_claims = [{ id: uuid(20, 1), event_id: evs[4].id, status: "pending", created_at: timeFrom(now, -1), claimant_name: "Robin Hale", claimant_email: "robin@tedxoldmillsalon.example.org", claimant_role: "Lead organizer", review_note: null, email_domain: "tedxoldmillsalon.example.org", official_domain: "tedxoldmillsalon.example.org", domain_matches_event: true, proposed_updates: { application_status: "open" }, events: { id: evs[4].id, name: evs[4].name, city: evs[4].city, country_code: evs[4].country_code, event_date: evs[4].event_date, ted_event_url: evs[4].event_url, public_contact_email: null } }];
  }
  return { tables, rpc };
}

// One dataset per role per day: the dates inside are relative to today. The client hands out copies, so a page
// that sorts or edits what it was given cannot change what the next request sees.
const cache = new Map<string, PreviewDataset>();
export function previewDataset(role: PreviewRole, now: Date = new Date()): PreviewDataset {
  const key = `${role}:${now.toISOString().slice(0, 10)}`;
  let found = cache.get(key);
  if (!found) {
    if (cache.size >= 12) cache.clear(); // yesterday's entries
    found = build(role, now);
    cache.set(key, found);
  }
  return found;
}
