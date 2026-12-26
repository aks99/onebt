import { AppShell } from "@/components/AppShell";
import { IdeaGrid, type IdeaRow } from "@/components/idea-lab/IdeaGrid";
import { InterviewForm } from "@/components/idea-lab/InterviewForm";
import { PriorStages, type StageRow } from "@/components/prior-stages/PriorStages";
import { PathAndQuestions, PickAndMatch, SaveEvents } from "@/components/onboarding/Steps";
import { TodayView } from "@/components/dashboard/TodayView";
import { JourneyView } from "@/components/dashboard/JourneyView";
import { TourPreviewControls, TourProvider } from "@/components/tour";
import { computeJourney, nextBestAction, weekMessage, type JourneyInput } from "@/lib/journey/recommender";
import { pipelineGroups, readinessItems } from "@/lib/journey/progress";
import { EventCard, type EventCardData } from "@/components/events/EventCard";
import { VerifyPanel, DiffPanel } from "@/components/curate/CuratorControls";
import { scoreEvent } from "@/lib/catalogue/matching";
import { Board, type BoardCard } from "@/components/pipeline/Board";
import { ApplicationDetail } from "@/components/pipeline/ApplicationDetail";
import { DEFAULT_FORM_FIELDS } from "@/lib/pipeline/formMapper";
import { OutlineEditor } from "@/components/write/OutlineEditor";
import { ScriptStudio } from "@/components/write/ScriptStudio";
import { Memorize } from "@/components/deliver/Memorize";
import { TimerScreen } from "@/components/deliver/TimerScreen";
import { SAMPLE_BEATS } from "@/components/deliver/sample-progress";
import { SAMPLE_SCRIPT } from "@/lib/deliver/sample";
import { Launch } from "@/components/amplify/Launch";
import { MembersTable } from "@/components/admin/MembersTable";
import { AiSettings } from "@/components/admin/AiSettings";
import { promptRuntime } from "@/lib/admin/promptRuntime";
import { AdminNav } from "@/components/admin/AdminNav";
import { Stat } from "@/components/admin/ui";
import { STANDARD_PLAN, datePlan } from "@/lib/amplify/rules";
import { PitchStudio } from "@/components/pipeline/PitchStudio";
import { TargetRow } from "@/components/events/TargetRow";
import { PromiseBuilder } from "@/components/promise/PromiseBuilder";
import { AvatarView } from "@/components/avatar/AvatarView";
import { StoryBank } from "@/components/write/StoryBank";
import { WhatsNewInbox } from "@/components/whats-new/WhatsNewInbox";
import { ScorecardView } from "@/components/scorecard/ScorecardView";
import { VisibilityView } from "@/components/visibility/VisibilityView";
import { StagePlan } from "@/components/plan/StagePlan";
import { MembersOnly } from "@/components/workspace/MembersOnly";
import { previewDataset, previewProfile } from "@/lib/preview/data";
import { avatarEdited, avatarStale, parseAvatarProfile } from "@/lib/workspace/avatar";
import { parseTicks, parseWeeks } from "@/lib/workspace/plan";
import { suggestLinks, toSnapshot } from "@/lib/workspace/visibility";
import type { WhatsNewRow } from "@/lib/workspace/queries";
import type { StoryCard } from "@/lib/phase2b-client";
import type { DimensionKey, SentenceRow } from "@/lib/workspace/types";

// Dev preview of the step-5 screens with fixture data, for the phone and desktop screenshots in the
// acceptance report. No database, no AI calls. Not linked from the product.
export const dynamic = "force-dynamic";

const score = (levels: number[]) => ({ scores: levels.map((l, i) => ({ criterion: i + 1, level: l as 1 | 2 | 3 | 4, reason: "Quoted words earned this level." })), gate_passed: true, fixes: ["Name the two hospital studies.", "Say who disagrees and why."] });
const ideas: IdeaRow[] = [
  { id: "1", talk_id: "t", status: "locked", title_working: "Hospital checklists fail without a stop rule", throughline: "Checklists fail when the most junior person cannot stop the room", score: score([4, 4, 3, 3, 3, 4, 4, 3, 3]), source: "llm", created_at: "", batch_id: "b" },
  { id: "2", talk_id: "t", status: "candidate", title_working: "Why hospitals reward silence", throughline: "Hospitals promote the people who never stop a surgeon", score: score([3, 3, 3, 3, 2, 3, 3, 3, 3]), source: "llm", created_at: "", batch_id: "b" },
  { id: "3", talk_id: "t", status: "candidate", title_working: "The 3 am rule", throughline: "Every safety rule should be tested at 3 am by the most tired nurse", score: score([3, 4, 2, 3, 2, 3, 3, 2, 3]), source: "user", created_at: "", batch_id: "b" },
];
const stages: StageRow[] = [
  { id: "s1", month: 3, year: 2025, city: "Mumbai", country_code: "IN", organization: "Hospital leadership summit", audience_size: 400, topic: "Leading hospital teams", result_line: "invited back", link: null },
  { id: "s2", month: 9, year: 2024, city: "Pune", country_code: "IN", organization: "Nurses' association", audience_size: 60, topic: "Why surgical checklists fail", result_line: null, link: null },
];
const input: JourneyInput = { path: "apply", stage: "apply", ideaCount: 2, ideaLocked: true, dossierChars: 900, trackedEvents: 3, applications: [{ status: "drafting", eventName: "TEDxWilson Park", deadline: "2026-11-10" }, { status: "applied", eventName: "TEDxPune", appliedAt: "2026-10-20", followUpAt: "2026-11-03" }], priorStages: 2, briefChars: 0, briefSaved: false, outlineFinal: false, scriptLocked: false, fitToTime: null, beatsMastered: 0, beatsTotal: 0, published: false, launchSteps: 0, weekCompleted: 2, weekTarget: 3, weekPaused: false, now: new Date("2026-11-01T12:00:00Z") };

const ev: EventCardData = { id: "e1", name: "TEDxWilson Park", city: "Edinburgh", country_code: "GB", event_date: "2027-03-14", event_type: "standard", theme: "Thresholds", application_status: "open", application_deadline: "2026-12-09", deadline_time: "23:59", deadline_timezone: "Europe/London", deadline_timezone_status: "stated", last_verified_at: "2026-10-30T00:00:00Z", source: "google_sheet", curator_verified: true, expired: false };
const match = scoreEvent({ title: "Hospital checklists fail without a stop rule", throughline: "Checklists fail when the most junior person cannot stop the room", belief: null }, { city: "Edinburgh", region: "Scotland", country_code: "GB", travel_radius_km: 800 }, { ...ev, region: "Scotland", lat: 55.95, lng: -3.19, theme_history: [], tags: ["health"], status_label: null, local_connection_required: null, pitch_video_required: true, talk_length_target: "8 min" }, new Date("2026-11-01T12:00:00Z"));

// The six speaker brand screens, fed from the paid sample member in the preview dataset (lib/preview/data): the same
// rows the preview roles show, so a fixture here cannot drift from the rules. Dates in it are relative to today.
function workspaceFixtures() {
  const p = previewProfile("paid");
  const t = previewDataset("paid").tables;
  const sentences = Object.fromEntries((t.talk_sentences as unknown as SentenceRow[]).map((r) => [r.key, { parts: r.parts, sentence: r.sentence, mode: r.mode, source: r.source, complete: r.complete }]));
  const avatar = t.audience_avatars[0] as { profile: unknown; idea_id: string; idea_revision: number; notes: string };
  const locked = t.ideas.find((i) => i.status === "locked") as { id: string; revision: number };
  const scorecards = t.readiness_scorecards as unknown[];
  const planRow = t.stage_plans[0] as { id: string; starts_on: string; where_start: string; weeks: unknown; tailored: boolean; anchor_dimension: DimensionKey };
  const check = t.workspace_checklists[0] as { ticks: unknown; runs: number };
  return {
    talkId: p.talkId, sentences, avatar, locked, scorecards,
    stories: t.story_bank as unknown as StoryCard[], updates: t.whats_new_items as unknown as WhatsNewRow[],
    snapshot: toSnapshot(t.visibility_checks[0]),
    plan: { id: planRow.id, starts_on: planRow.starts_on, where_start: planRow.where_start, weeks: parseWeeks(planRow.weeks), tailored: planRow.tailored },
    anchor: planRow.anchor_dimension, checklist: { ticks: parseTicks(check.ticks), runs: check.runs },
  };
}

export default function DevScreens() {
  const ws = workspaceFixtures();
  const action = nextBestAction(input);
  const journeyStages = computeJourney(input);
  return (
    <TourProvider mode="preview" route="/dev/screens" user={{ id: "dev-preview", firstName: "Ash" }}>
      <AppShell talkTitle="Checklists">
        <div className="flex flex-col gap-10">
          <div className="flex flex-wrap items-center justify-between gap-3">
            <span className="t-metadata text-[var(--text-muted)]">Dev screens preview</span>
            <TourPreviewControls />
          </div>
          <section id="today" className="flex flex-col gap-4">
            <TodayView
              talkId="t"
              action={action}
              stages={journeyStages}
              celebrations={[]}
              week={{ completed: input.weekCompleted, target: input.weekTarget, paused: input.weekPaused, message: weekMessage(input, false) }}
              deadlines={[{ id: "a1", name: "TEDxWilson Park", deadline: "2026-11-10", deadlineTime: "23:59", timezone: "Europe/London", timezoneStatus: "stated", verifiedAt: "2026-10-30T00:00:00Z" }]}
              deadlinesHidden={false}
              savedTargetsCount={1}
              trackedEvents={input.trackedEvents}
              pipeline={pipelineGroups(input.applications)}
              applicationsCount={input.applications.length}
              readiness={readinessItems(input)}
            />
          </section>
          <section id="journey" className="flex flex-col gap-4">
            <JourneyView
              talkId="t"
              action={action}
              stages={journeyStages}
              celebrations={[]}
              milestones={[{ key: "idea_locked", label: "Idea locked", date: "1 Nov" }]}
              milestoneEmpty={{ text: "Your first milestone is a locked idea. It is earned, not ticked.", href: "/find/idea-lab", action: "Open the Idea Lab" }}
              applications={input.applications.map((a, i) => ({ id: `dev-app-${i}`, line: `${a.eventName}: ${a.status.replace(/_/g, " ")}` }))}
            />
          </section>
        <section id="idea-lab" className="flex flex-col gap-4"><h1 className="t-page-title">Idea Lab</h1><IdeaGrid ideas={ideas} /></section>
        <section id="interview"><InterviewForm talkId="t" initial={{ controversy: "Surgeons say checklists slow them down; nurses say the checklist is the only moment they are allowed to speak. The disagreement is about who may stop the room." }} /></section>
        <section id="prior-stages"><PriorStages talkId="t" stages={stages} lockedIdeaText="Hospital checklists fail without a stop rule" hasMemberAccess overlaps={{ s2: { score: 0.52, isOverlap: true, sharedWords: ["checklists", "fail"] } }} /></section>
        <section id="event-finder" className="flex flex-col gap-4"><h1 className="t-page-title">Event Finder</h1><EventCard ev={ev} match={match} state={{ targeted: false, tracked: false, watched: true }} showDeadline /><EventCard ev={{ ...ev, id: "e2", name: "TEDxPune", city: "Pune", country_code: "IN", application_status: "announced", application_deadline: null }} match={null} state={{ targeted: true, tracked: true, watched: false }} showDeadline={false} /></section>
        <section id="curator" className="flex flex-col gap-4"><h1 className="t-page-title">Curator Console</h1>
          <DiffPanel runId="r1" rows={[{ id: 1, entity: "event", record_key: "tedx-wilson-park-2027", field: "deadline", before: "2026-11-09", after: "2026-11-16", confidence: 0.8, status: "pending", name: "TEDxWilson Park" }, { id: 2, entity: "event", record_key: "tedx-newone-2027", field: "*", before: null, after: "new", confidence: 0.7, status: "pending", name: "TEDxNewOne" }]} />
          <VerifyPanel rows={[{ id: "e1", name: "TEDxWilson Park", city: "Edinburgh", country_code: "GB", event_date: "2027-03-14", application_status: "open", application_deadline: "2026-12-09", curator_verified: false, needs_review: true, confidence: 0.8, last_verified_at: null, interest: 3, stale_days: 12, event_url: "https://www.ted.com/tedx/events/x", form_url: null, status_source_url: null }]} />
        </section>
        <section id="targets" className="flex flex-col gap-4"><h1 className="t-page-title">Targets</h1>
          <TargetRow showDeadline t={{ eventId: "e1", priority: 1, note: "Theme fits; ask Priya about the venue", name: "TEDxWilson Park", city: "Edinburgh", country_code: "GB", event_date: "2027-03-14", application_status: "invitation_only", application_deadline: "2027-01-09", expired: false, appStatus: null }} />
        </section>
        <section id="pitch"><PitchStudio hasLockedIdea hasSample={false} packsLeft={null} pack={{ id: "p1", version: 1, stale: false, created_at: "2026-11-01T12:00:00Z", pitch_kit: null, field_sources: { one_sentence: "user" }, ai_fields: { one_sentence: "Checklists fail without a stop rule" }, fields: { titles: ["Why checklists fail without a stop rule", "The stop rule", "Who may stop the room"], one_sentence: "Checklists fail when the most junior person cannot stop the room", idea_statement: "Hospitals adopted checklists and the errors did not fall as far as promised.", pitch_video_script_90s: "It is 3 am in an operating theatre in Pune. A nurse sees the count is wrong and says nothing." } }} /></section>
        <section id="pipeline" className="flex flex-col gap-4"><h1 className="t-page-title">Applications</h1>
          <Board cards={[{ id: "a1", status: "planned", name: "TEDxPune", city: "Pune", deadline: "2026-11-22", appliedAt: null, followUpAt: null, followUpSent: false, outcomeAt: null, eventDate: null, readinessLevel: null, readinessPassed: false, counts: false, stale: false, expired: false }, { id: "a2", status: "drafting", name: "TEDxWilson Park", city: "Edinburgh", deadline: "2026-11-10", appliedAt: null, followUpAt: null, followUpSent: false, outcomeAt: null, eventDate: null, readinessLevel: 2, readinessPassed: false, counts: false, stale: false, expired: false }, { id: "a3", status: "applied", name: "TEDxLeeds", city: "Leeds", deadline: null, appliedAt: "2026-10-29", followUpAt: "2026-11-12", followUpSent: false, outcomeAt: null, eventDate: null, readinessLevel: 3, readinessPassed: true, counts: true, stale: false, expired: false }] as BoardCard[]} />
          <ApplicationDetail app={{ id: "a2", status: "drafting", answers: { one_sentence: "Checklists fail when the most junior person cannot stop the room", bio: "Ash leads hospital teams in Pune." }, answer_sources: { one_sentence: "llm", bio: "user" }, ai_originals: { one_sentence: "Checklists fail when the most junior person cannot stop the room" }, research_answers: { theme_in_own_words: "Thresholds: the moment before a decision becomes irreversible" }, readiness: { scores: [1, 2, 3, 4, 5, 6, 7, 8].map((n) => ({ criterion: n, level: (n === 3 ? 2 : 3) as 2 | 3, reason: "Quoted words earned this level." })), gate_passed: true, linter: { flags: [{ rule: "R1", quote: "my course", why: "Reads as selling.", fix: "my work with teams" }], blocking: false }, rewrites: [], organizer_eyes: "A clear idea from someone who has done the work; the theme fit is thin." }, readiness_passed: true, applied_at: null, follow_up_at: null, follow_up_sent_at: null, follow_up_draft: null, decision_date: null, no_enquiries: false, outcome: null, outcome_at: null, outcome_reason: null, event_date: null, notes: null, authorship: { your_words_pct: 38 }, counts_toward_100: false, stale: false, feedback_requested_at: null }} ev={{ id: "e1", name: "TEDxWilson Park", city: "Edinburgh", country_code: "GB", theme: "Thresholds", form_url: "https://example.org/apply", application_deadline: "2026-12-09", ai_policy: "unknown", ai_policy_snippet: null, talk_length_target: "8 min", local_connection_required: null, pitch_video_required: true, expired: false }} fields={DEFAULT_FORM_FIELDS} hasPack hasMemberAccess tailoredLeft={7} />
        </section>
        <section id="write" className="flex flex-col gap-6">
          <OutlineEditor talkId="t" versionId="o1" status="draft" slotMinutes={10} hasBrief outlinesLeft={4} hasScript={false} versions={[{ id: "o1", version: 1, status: "draft", source: "llm", created_at: "2026-11-01T12:00:00Z", finalized_at: null }]} doc={{ sections: [{ id: "s1", kind: "hook", purpose: "Make them care", talking_points: [{ id: "p1", kind: "story", text: "The night the nurse saw the count was wrong and said nothing", source: "brief", consent: "pseudonymized" }, { id: "p2", kind: "number", text: "3 of 10 checklists skipped (to confirm)", source: "brief", consent: "not_a_story" }], story_slot: true, target_seconds: 70, target_words: 175, ending_point: false }, { id: "s2", kind: "idea", purpose: "State the idea in full", talking_points: [{ id: "p3", kind: "claim", text: "Checklists fail when the most junior person cannot stop the room", source: "idea_card", consent: "not_a_story" }], story_slot: false, target_seconds: 90, target_words: 225, ending_point: true }] }} />
          <ScriptStudio talkId="t" scriptId="sc1" draft={null} outlineFinal outlineChangedAfterScript={false} versionId="v2" lockedVersionId={null} slotMinutes={10} targetWpm={150} measuredWpm={null} deadline={null} hasMemberAccess draftsLeft={2} passesLeft={27}
            outline={{ sections: [{ id: "s1", kind: "hook", purpose: "Make them care", talking_points: [{ id: "p1", kind: "story", text: "The night the nurse did not speak", source: "brief", consent: "pseudonymized" }], story_slot: true, target_seconds: 70, target_words: 175, ending_point: false }] }}
            doc={{ sections: [{ id: "s1", kind: "hook", title: "Opening", text: "It is 3 am in an operating theatre in Pune. A nurse sees the count is wrong and says nothing. In 3 of 10 surgeries the checklist is skipped, not because people are careless but because the most junior person in the room has no way to stop it.", target_seconds: 70, ending_point: false, covered_point_ids: ["p1"], uncovered: [] }] }}
            versions={[{ id: "v2", version: 2, source: "llm", pass_key: "kill_the_jargon", word_count: 1480, est_seconds: 592, post_lock: false, created_at: "2026-11-01T12:00:00Z", rubric: null }, { id: "v1", version: 1, source: "llm", pass_key: null, word_count: 1610, est_seconds: 644, post_lock: false, created_at: "2026-11-01T11:00:00Z", rubric: null }]}
            rubric={{ scores: [1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11].map((n) => ({ criterion: n, level: (n === 9 ? 2 : 3) as 2 | 3, reason: "Quoted words earned this level." })), lock_gate_passed: false, quirks: [], strongest_line: "A nurse sees the count is wrong and says nothing.", weakest_line: "The close summarizes.", next_step: "Rewrite the last 150 words as the picture of the world with the idea adopted." }} />
        </section>
        <section id="deliver" className="flex flex-col gap-6">
          <Memorize talkId="t" sample={false} scriptLocked lockedVersion={7} slotMinutes={5} title="The ninety-second repair" rows={SAMPLE_BEATS.map((b, i) => ({ ...b, state: (["cold", "known", "learning", "new"] as const)[i % 4], next_review_at: i % 4 === 3 || i % 4 === 2 ? "2026-11-01" : "2026-11-05", interval_days: [14, 7, 3, 1][i % 4], hits: 3 - (i % 4), misses: i % 3, due: i % 4 >= 2 }))} />
          <TimerScreen talkId="t" sample={false} beats={SAMPLE_BEATS} doc={SAMPLE_SCRIPT} slotMinutes={5} targetWpm={150} measuredWpm={147} wordCount={700} runs={[{ id: "r1", started_at: "2026-11-01T09:00:00Z", duration_s: 292, beat_reached: 13, word_count: 700, wpm: 144, under_slot: true }, { id: "r2", started_at: "2026-10-31T09:00:00Z", duration_s: 318, beat_reached: 13, word_count: 700, wpm: 132, under_slot: false }]} />
        </section>
        <section id="amplify" className="flex flex-col gap-6">
          <Launch talkId="t" publication="published" publishedUrl="https://www.youtube.com/watch?v=abcDEF123" publishedAt="2026-12-03T10:00:00Z" eventName="TEDxWilson Park" eventDate="2026-11-14" year={2026} organizerTimeline="Four to six weeks after the event" windowStart="2026-12-01" windowEnd="2026-12-20" todayIso="2026-12-08" displayName="Ash Goel" hasMemberAccess ideaLocked publishedTalks={1}
            plan={datePlan(STANDARD_PLAN, "2026-12-07").map((i, k) => ({ ...i, done: k < 4 }))}
            kit={{ personal_email: "I gave a talk at TEDxWilson Park, an independently organized TEDx event, about why hospital checklists fail without a stop rule. Three asks: watch it, leave a comment with the moment that landed, and forward it to one person who runs a room where the junior voice is the quiet one.\nhttps://www.youtube.com/watch?v=abcDEF123", linkedin_post: "Checklists fail when the most junior person cannot stop the room. At 3 am in Pune a nurse saw the count was wrong and said nothing. My talk at TEDxWilson Park, an independently organized TEDx event, is about the stop rule that changes that.\nhttps://www.youtube.com/watch?v=abcDEF123", email_signature_line: "Spoke at TEDxWilson Park 2026, an independently organized TEDx event https://www.youtube.com/watch?v=abcDEF123", ten_second_angles: ["The nurse who said nothing", "Why the junior voice is the safety system", "A stop rule in one sentence"] }}
            pack={{ titles: ["Why checklists fail without a stop rule | Ash Goel | TEDxWilson Park", "The stop rule | Ash Goel | TEDxWilson Park", "Who may stop the room | Ash Goel | TEDxWilson Park"], description: "A nurse saw the count was wrong and said nothing. Checklists fail when the most junior person cannot stop the room.", bio: "Ash Goel has spent twelve years inside operating theatres. He trained as a nurse. He has read every checklist study since 2009. He runs a small clinic. He lives in Pune.", tags: ["checklists", "safety", "hospitals", "hierarchy", "speaking up"] }} />
        </section>
        <section id="admin" className="flex flex-col gap-4">
          <h1 className="t-page-title">Admin</h1>
          <AdminNav />
          <div className="grid grid-cols-2 gap-3 md:grid-cols-4"><Stat label="MRR" value="$1,207.00" note="71 active subscriptions, 2 past due" /><Stat label="Founding seats left" value="4 of 30" note="26 founding members active" /><Stat label="Members" value={312} note="spark 228 · founding 26 · regular 58 · 41 in trial" /><Stat label="System cost this month" value="$96.40" note="4,120 credits settled" /></div>
          <MembersTable query="" selected="u1" allowances={{ idea_batches_used: 2, idea_batches_allowed: 4, outlines_used: 1, outlines_allowed: 3, script_drafts_used: 0, script_drafts_allowed: 3, editing_passes_used: 6, editing_passes_allowed: 30, tailored_applications_used: 3, tailored_applications_allowed: 10 }}
            timeline={[{ at: "2026-11-01T10:00:00Z", kind: "milestone", label: "script_locked" }, { at: "2026-10-30T09:00:00Z", kind: "activity", label: "timed_run" }, { at: "2026-10-28T09:00:00Z", kind: "milestone", label: "outline_finalized" }]}
            rows={[{ user_id: "u1", email: "ash@example.com", display_name: "Ash Goel", role: "member", access: "active", plan: "founding", billing_period: "twelve_month", founding_price: true, trial_ends_at: null, plan_ends_at: "2027-11-01T00:00:00Z", extension_active: false, region: "IN", stage: "rehearse", path: "apply", ideas_locked: 1, prior_stages: 9, applications_sent: 12, ready_applications: 11, credits_this_month: 84, last_activity_at: "2026-11-01T10:00:00Z", created_at: "2026-10-01T00:00:00Z" }, { user_id: "u2", email: "sush@example.com", display_name: "Sush", role: "member", access: "active", plan: "spark", billing_period: null, founding_price: false, trial_ends_at: "2026-11-03T00:00:00Z", plan_ends_at: null, extension_active: false, region: "US", stage: "position", path: "apply", ideas_locked: 0, prior_stages: 0, applications_sent: 0, ready_applications: 0, credits_this_month: 10, last_activity_at: "2026-10-31T10:00:00Z", created_at: "2026-10-31T00:00:00Z" }]} />
          <AiSettings models={{ sonnet: { id: "claude-sonnet-5-5", inputPerMTok: 3, outputPerMTok: 15 }, haiku: { id: "claude-haiku-5-5", inputPerMTok: 1, outputPerMTok: 5 } }} actions={[{ key: "idea_generator", model: "sonnet", credits: 10, plan: "spark", gates: ["dossier_min_300"], lint: true, version: "v1", fairUse: null, flag: null }, { key: "script_rubric", model: "haiku", credits: 5, plan: "member", gates: [], lint: false, version: "v1", fairUse: "readiness cap 60", flag: null }]} flags={[{ key: "prompter", enabled: false, note: "F3.8 deferred", updated_at: "2026-11-01T00:00:00Z" }, { key: "run_log", enabled: false, note: "F3.9 deferred", updated_at: "2026-11-01T00:00:00Z" }]} promptRuntime={promptRuntime([])} promptVersions={[]} evalRuns={[]} costByModel={[{ model: "claude-sonnet-5-5", calls: 812, cost_usd: 71.2 }, { model: "claude-haiku-5-5", calls: 3410, cost_usd: 25.2 }]} />
        </section>
        <section id="speaker-promise" className="flex flex-col gap-4"><h1 className="t-page-title">Speaker Promise</h1><PromiseBuilder talkId={ws.talkId} wpm={150} saved={ws.sentences} /></section>
        <section id="avatar"><AvatarView talkId={ws.talkId} profile={parseAvatarProfile(ws.avatar.profile)} notes={ws.avatar.notes} hasLockedIdea stale={avatarStale({ idea_id: ws.avatar.idea_id, idea_revision: ws.avatar.idea_revision }, ws.locked)} edited={avatarEdited(ws.avatar)} /></section>
        <section id="avatar-empty"><AvatarView talkId={ws.talkId} profile={null} notes="" hasLockedIdea stale={false} edited={false} /></section>
        <section id="story-bank"><StoryBank talkId={ws.talkId} initial={ws.stories} lockedIdea="The ninety-second repair" core={{ access: true, plan: null, themes: ["repair", "silence", "neighbours", "apology"] }} /></section>
        <section id="whats-new" className="flex flex-col gap-4"><h1 className="t-page-title">What&apos;s new</h1><WhatsNewInbox talkId={ws.talkId} initial={ws.updates} themes={["repair", "silence", "neighbours"]} stories /></section>
        <section id="scorecard"><ScorecardView talkId={ws.talkId} latest={ws.scorecards[0] ?? null} previous={ws.scorecards.slice(1)} /></section>
        <section id="visibility"><VisibilityView talkId={ws.talkId} snapshot={ws.snapshot} suggestions={suggestLinks("https://priya.example.org", "")} hasName hasIdea /></section>
        <section id="stage-plan"><StagePlan talkId={ws.talkId} plan={ws.plan} planError={false} suggestion={{ anchor: ws.anchor, source: "scorecard" }} checklist={ws.checklist} /></section>
        <section id="stage-plan-empty"><StagePlan talkId={ws.talkId} plan={null} planError={false} suggestion={{ anchor: "hook_clarity", source: "workspace" }} checklist={{ ticks: {}, runs: 0 }} /></section>
        <section id="members-only"><MembersOnly title="Readiness Scorecard" lead="See how your material reads on eight points an organizer looks at, and the three things to fix first." points={["A score out of 100 for each point, from what you have saved", "Three fixes, each one a link to the place to do it"]} plan={null} /></section>
        <section id="onboarding-path"><PathAndQuestions /></section>
        <section id="onboarding-pick"><PickAndMatch path="apply" ideas={ideas.map((i) => ({ id: i.id, title_working: i.title_working, throughline: i.throughline, score: i.score }))} /></section>
        <section id="onboarding-events"><SaveEvents talkId="t" path="apply" showDeadlines={false} matches={[{ id: "e1", name: "TEDxWilson Park", city: "Edinburgh", country_code: "GB", theme: "Thresholds", application_deadline: "2026-12-09", event_date: "2027-03-14", tracked: false, reasons: ["theme \"Thresholds\"", "accepts applications from your region", "event Mar 2027"] }, { id: "e2", name: "TEDxPune", city: "Pune", country_code: "IN", theme: null, application_deadline: "2027-01-15", event_date: "2027-05-02", tracked: true, reasons: ["open call", "in your country", "event May 2027"] }]} /></section>
      </div>
      </AppShell>
    </TourProvider>
  );
}
