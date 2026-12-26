// Application Pipeline rules (6.3, 13.4) as pure TypeScript: the application rubric, the Ready gate, status
// transitions, the follow-up restraint rules, the follow-up and feedback templates, the authorship meter and
// the CSV export. The database enforces the hard limits; these mirror them for instant UI feedback.

export type PipelineStatus = "planned" | "researching" | "drafting" | "ready" | "applied" | "follow_up_due" | "interview" | "accepted" | "declined" | "withdrawn" | "reapply";
export const STATUS_ORDER: PipelineStatus[] = ["planned", "researching", "drafting", "ready", "applied", "follow_up_due", "interview", "accepted", "declined", "withdrawn", "reapply"];
export const ACTIVE_DRAFT_STATUSES: PipelineStatus[] = ["drafting", "ready"];
export const SENT_STATUSES: PipelineStatus[] = ["applied", "follow_up_due", "interview", "accepted", "declined", "reapply"];

export const APPLICATION_RUBRIC = [
  { n: 1, name: "Idea statement", standard: "Clear, specific, single idea in 100 to 250 words; leads with the surprising claim, then evidence, then why now, then local and global relevance." },
  { n: 2, name: "One-sentence distillation", standard: "15 words or fewer, repeatable to a friend." },
  { n: 3, name: "Why now, why this audience", standard: "Uses the event's theme language; explains community impact." },
  { n: 4, name: "Why you", standard: "Domain authority, original work on the idea, peer credibility." },
  { n: 5, name: "Pitch video", standard: "Within the requested length; idea, why it matters, why you; standing, well lit, as if on stage." },
  { n: 6, name: "Bio", standard: "About 250 words or the form's limit, relevant to the idea, answers why trust this person." },
  { n: 7, name: "Coachability and commitment", standard: "Explicitly willing to be coached, 3 to 5 hours a week, rehearsal dates held." },
  { n: 8, name: "Compliance", standard: "No selling, no pay-to-play, no sponsor or organizer conflict, no prior TEDx on the same idea, no courses, coaches or products, no claim of having delivered this idea before." },
] as const;
export const GATE_CRITERIA = [1, 4, 8];

export interface ReadinessScore { criterion: number; level: 1 | 2 | 3 | 4; reason: string }
export interface Readiness { scores: ReadinessScore[]; gate_passed: boolean; linter: { flags: { rule: string; quote: string; why: string; fix: string }[]; blocking: boolean }; rewrites: { field: string; text: string }[]; organizer_eyes: string }

// The Ready gate (13.4): Level 3 or higher on criteria 1, 4 and 8, and no blocking linter flag.
export function readinessPassed(r: Readiness | null | undefined): { ok: boolean; failing: number[]; reason: string } {
  if (!r || !r.scores?.length) return { ok: false, failing: GATE_CRITERIA, reason: "Run the Readiness Review first." };
  const level = (n: number) => r.scores.find((s) => s.criterion === n)?.level ?? 1;
  const failing = GATE_CRITERIA.filter((n) => level(n) < 3);
  if (r.linter?.blocking) return { ok: false, failing, reason: "A compliance flag blocks this: fix the quoted line." };
  if (failing.length) return { ok: false, failing, reason: `Not ready yet: ${failing.map((n) => APPLICATION_RUBRIC[n - 1].name).join(", ")} below Level 3.` };
  return { ok: true, failing: [], reason: "Passes the gate." };
}

// What the readiness panel may say (ASTRA-19). The database drops the pass (and, before sending, the scores) when an
// answer or the event's requirements change, so a pass is shown only when the stored flag says so. Scores that would
// pass but no longer carry the flag are from an earlier version of the answers: they are never shown as a pass.
export type ReadinessPanel = { state: "not_checked" | "passed" | "not_ready" | "out_of_date"; reason: string };
export function readinessPanel(readiness: Readiness | null | undefined, passedFlag: boolean | null | undefined): ReadinessPanel {
  if (!readiness || !readiness.scores?.length) return { state: "not_checked", reason: "Run the Readiness Review first." };
  const verdict = readinessPassed(readiness);
  if (!verdict.ok) return { state: "not_ready", reason: verdict.reason };
  if (!passedFlag) return { state: "out_of_date", reason: "These scores are from an earlier version of your answers. Run the Readiness Review again." };
  return { state: "passed", reason: verdict.reason };
}

// One decision about an organizer's AI restriction (ASTRA-17), used by the screen and by every action that could put
// AI-written text into an application: prefill, personalization and accepting a suggestion. The database checks again.
export function aiDraftingProhibited(event: { ai_policy?: string | null } | null | undefined): boolean {
  return event?.ai_policy === "prohibited";
}
export const AI_PROHIBITED_MESSAGE = "This organizer asks applicants to write every answer themselves, so drafting is off here. The linter and the readiness review still work.";

// P2-M1: an application that was parked before it was ever sent. The database keeps it as "withdrawn"; what tells it
// apart from a real withdrawal is that nothing was ever sent (no applied date, no logged send).
export const PARKABLE_STATUSES: PipelineStatus[] = ["planned", "researching", "drafting", "ready"];
// A2-M14: the database now records parking (applications.parked_at). A row that carries that key is parked exactly
// when it is withdrawn and has the stamp, so a typed "Applied on" date can no longer turn a parked one into a sent one.
// A row without the key (an older read) still follows the old rule.
export function isParked(a: { status: string; applied_at?: string | null; send_logged_at?: string | null; parked_at?: string | null }): boolean {
  if ("parked_at" in a) return a.status === "withdrawn" && !!a.parked_at;
  return a.status === "withdrawn" && !a.applied_at && !a.send_logged_at;
}
/** "Applied on" can be changed only for an application that was sent (a withdrawn one counts when it was sent first). */
export function appliedDateEditable(a: { status: string; applied_at?: string | null; send_logged_at?: string | null; parked_at?: string | null }): boolean {
  return SENT_STATUSES.includes(a.status as PipelineStatus) || (a.status === "withdrawn" && !isParked(a));
}
export const APPLIED_DATE_UNSENT_MESSAGE = "This application has not been sent, so it has no sent date. The date is set when you tick the box that says you submitted the organizer form.";
export const APPLIED_DATE_REQUIRED_MESSAGE = "A sent application needs the date you sent it. Pick a day to change it. The old date was kept.";
/** A sent date must be a real day that is not in the future. `today` is the member's own day (YYYY-MM-DD). */
export function sentDateProblem(date: string, today: string): string | null {
  if (!isRealIsoDate(date)) return "That is not a real date. Pick the day from the calendar.";
  if (date > today) return "The date you sent it cannot be in the future. Pick today or an earlier day.";
  return null;
}
export const DRAFT_LIMIT_MESSAGE = "Your 5 draft places are full. Press Park this application on one of your other drafts (in Drafting or Ready on the Applications page), then save this answer again. What you typed is still on this page.";
export const REOPEN_LIMIT_MESSAGE = "Your 5 draft places are full, so this cannot be reopened yet. Press Park this application on one of your drafts in Drafting or Ready, then reopen it.";
/** Where a parked application returns to: Drafting when it holds answers, otherwise Planned. */
export function reopenTarget(answers: Record<string, string> | null | undefined): "drafting" | "planned" {
  return Object.values(answers ?? {}).some((t) => String(t ?? "").trim() !== "") ? "drafting" : "planned";
}

// A real calendar day written as YYYY-MM-DD (2026-02-30 is not one).
export function isRealIsoDate(v: unknown): v is string {
  if (typeof v !== "string" || !/^\d{4}-\d{2}-\d{2}$/.test(v)) return false;
  const d = new Date(v + "T00:00:00Z");
  return !Number.isNaN(d.getTime()) && d.toISOString().slice(0, 10) === v;
}

export interface TransitionContext { activeDrafts: number; readinessPassed: boolean; isThisActive: boolean; parked?: boolean }
// The one table of which moves exist (Astra audit, Phase 2 Priority 3). The server action, the board and the detail
// page all read it, so a button is never offered for a move the server refuses. Parking, reopening and "follow-up due"
// are not moves here: they have their own actions or are set by the daily job. An outcome is logged from a sent status.
const OUTCOMES: PipelineStatus[] = ["accepted", "declined", "withdrawn"];
export const ALLOWED_MOVES: Record<PipelineStatus, PipelineStatus[]> = {
  planned: ["researching", "drafting", "ready", "applied"], researching: ["drafting", "ready", "applied"], drafting: ["ready", "applied"], ready: ["drafting", "applied"],
  applied: ["interview", ...OUTCOMES], follow_up_due: ["interview", ...OUTCOMES], interview: [...OUTCOMES], reapply: [...OUTCOMES],
  accepted: [], declined: [], withdrawn: [],
};
// What the board shows as one-tap buttons: the usual next step. An outcome is logged on the application page, where the
// date and reason go with it; "applied" from Planned is the same page's Step 3.
export const BOARD_MOVES: Partial<Record<PipelineStatus, PipelineStatus[]>> = { planned: ["researching", "drafting"], researching: ["drafting"], drafting: ["ready", "applied"], ready: ["applied", "drafting"], applied: ["interview"], follow_up_due: ["interview"], interview: ["accepted", "declined"] };

// Which moves the board allows (6.3 quality gates; S3.6). "Mark applied anyway" is a confirmed move that does
// not count toward the 100 (the database sets counts_toward_100 from readiness_passed).
export function canMove(from: PipelineStatus, to: PipelineStatus, ctx: TransitionContext): { ok: boolean; reason?: string; confirm?: string } {
  if (from === to) return { ok: false, reason: "Already there." };
  // P2-M1: a parked application never jumps ahead (to accepted, applied and so on). It is reopened first.
  if (ctx.parked) return { ok: false, reason: "This application is parked. Reopen it first." };
  if (OUTCOMES.includes(to) && !SENT_STATUSES.includes(from)) return { ok: false, reason: "Log an outcome once the application has been sent." };
  if (!ALLOWED_MOVES[from]?.includes(to)) return { ok: false, reason: "That move is not available from here." };
  if (ACTIVE_DRAFT_STATUSES.includes(to) && !ctx.isThisActive && ctx.activeDrafts >= 5) return { ok: false, reason: "Finish or park one of your 5 drafts first." };
  if (to === "ready" && !ctx.readinessPassed) return { ok: false, reason: "Ready needs the Readiness Review to pass on idea statement, why you and compliance." };
  if (to === "applied" && !ctx.readinessPassed) return { ok: true, confirm: "The Readiness Review has not passed, so this one will not count toward your 100 ready applications. Did you submit it on the organizer's form?" };
  if (to === "applied") return { ok: true, confirm: "Did you submit it on the organizer's form?" };
  return { ok: true };
}

// What a member is told before an outcome is changed or withdrawn, because later screens read it. Empty when the change
// needs no warning. Changing away from accepted takes back what the acceptance set (applications_after_change, 0038).
export function outcomeChangeWarning(from: string, to: string): string {
  if (from === "accepted" && to !== "accepted") return "This application is marked accepted. Changing it takes the acceptance back: the event and date it set on your talk return to what they were, and the acceptance milestone goes with it. Change it?";
  if (to === "withdrawn" && from !== "withdrawn") return "Withdrawing marks this sent application as pulled back. It leaves your sent applications and no follow-up is offered for it. You can change the outcome later. Withdraw it?";
  return "";
}

export interface FollowUpInput { status: string; appliedAt: string | null; followUpSentAt: string | null; decisionDate: string | null; noEnquiries: boolean; hasPublicForm: boolean; today?: string }
export type FollowUpVerdict = "OK" | "NOT_APPLIED" | "ALREADY_SENT" | "ORGANIZER_SAYS_NO" | "BEFORE_DECISION_DATE" | "NO_PUBLIC_FORM" | "NO_SENT_DATE" | "TOO_EARLY";
// Mirrors public.follow_up_allowed (F1.3.7 v1.4).
export function followUpAllowed(a: FollowUpInput): FollowUpVerdict {
  const today = a.today ?? new Date().toISOString().slice(0, 10);
  if (a.status !== "applied" && a.status !== "follow_up_due") return "NOT_APPLIED";
  if (a.followUpSentAt) return "ALREADY_SENT";
  if (a.noEnquiries) return "ORGANIZER_SAYS_NO";
  if (a.decisionDate && a.decisionDate >= today) return "BEFORE_DECISION_DATE";
  if (!a.hasPublicForm) return "NO_PUBLIC_FORM";
  // A2-M15: without the date it was sent, the two weeks cannot be counted, so a follow-up is not allowed.
  if (!a.appliedAt) return "NO_SENT_DATE";
  if (daysBetween(a.appliedAt, today) < 14) return "TOO_EARLY";
  return "OK";
}
export const FOLLOW_UP_REASONS: Record<FollowUpVerdict, string> = {
  OK: "A short status enquiry is fine now.", NOT_APPLIED: "Follow-ups start once the application is sent.", ALREADY_SENT: "One follow-up per application. You have sent it.",
  ORGANIZER_SAYS_NO: "This organizer asked applicants not to enquire. We respect that.", BEFORE_DECISION_DATE: "The organizer gave a decision date. Wait for it.",
  NO_PUBLIC_FORM: "Follow-ups are only for applications made through a public form.", NO_SENT_DATE: "Add the date you sent it. Follow-ups open two weeks after that.", TOO_EARLY: "Give them two weeks. The follow-up date is set for you.",
};
function daysBetween(a: string, b: string) { return Math.round((new Date(b + "T00:00:00Z").getTime() - new Date(a + "T00:00:00Z").getTime()) / 86400000); }

// The follow-up is a status enquiry, never a second pitch (F1.3.7). A template, so the restraint is certain.
export function followUpDraft(p: { memberName: string; eventName: string; appliedAt: string | null; oneSentence: string | null }) {
  const when = p.appliedAt ? ` on ${new Date(p.appliedAt + "T00:00:00Z").toLocaleDateString("en-US", { day: "numeric", month: "long", timeZone: "UTC" })}` : "";
  return {
    subject: `${p.eventName} speaker application: a short check-in`,
    body: `Hello ${p.eventName} team,\n\nI applied to speak at ${p.eventName}${when}${p.oneSentence ? ` with the idea "${p.oneSentence}"` : ""}. I know you are reading many applications, so this is only a brief note to confirm it arrived and to say I am still very glad to be considered.\n\nIf there is anything you need from me, I am happy to send it.\n\nThank you for the work you put into the event.\n\n${p.memberName}`,
  };
}

// Feedback request after a decline (F1.3.9). Organizer opinions differ; the member chooses whether to send it.
export function feedbackRequestDraft(p: { memberName: string; eventName: string }) {
  return {
    subject: `${p.eventName}: thank you, and one question`,
    body: `Hello ${p.eventName} team,\n\nThank you for letting me know, and for the care you put into choosing this year's speakers.\n\nIf you have a minute at some point, I would value one line on what would have made my application stronger. No pressure at all if that is not something you do.\n\nI will follow the event and hope to apply again next year.\n\n${p.memberName}`,
  };
}

// Authorship meter (F1.3.15): share of characters the member typed versus AI text inserted and kept.
// Per field: a field the member wrote is all theirs; an AI field is split by the words still present from the
// AI original (kept) versus the rest (typed). Word-level, order-free, so a reworded sentence counts as typed.
export interface Authorship { typed_chars: number; ai_kept_chars: number; by_field: Record<string, { typed: number; kept: number }>; your_words_pct: number }
export function authorship(answers: Record<string, string>, sources: Record<string, string>, aiOriginals: Record<string, string>): Authorship {
  const by_field: Authorship["by_field"] = {}; let typed = 0, kept = 0;
  for (const [key, text] of Object.entries(answers)) {
    const t = (text ?? "").trim(); if (!t) continue;
    const src = sources[key] ?? "user"; const original = aiOriginals[key];
    if (src === "user" || !original) { by_field[key] = { typed: t.length, kept: 0 }; typed += t.length; continue; }
    const bag = new Map<string, number>();
    for (const w of original.toLowerCase().split(/\s+/).filter(Boolean)) bag.set(w, (bag.get(w) ?? 0) + 1);
    let k = 0;
    for (const w of t.split(/\s+/).filter(Boolean)) { const lw = w.toLowerCase(); const n = bag.get(lw) ?? 0; if (n > 0) { bag.set(lw, n - 1); k += w.length + 1; } }
    k = Math.min(k, t.length);
    by_field[key] = { typed: t.length - k, kept: k }; typed += t.length - k; kept += k;
  }
  const total = typed + kept;
  return { typed_chars: typed, ai_kept_chars: kept, by_field, your_words_pct: total === 0 ? 100 : Math.round((typed / total) * 100) };
}

// "From OneBigTalk" is the same label the drafts carry on screen, so the note and the app read alike (owner wording).
export function authorshipNote(a: Authorship) {
  return `Authorship note. ${a.your_words_pct}% of the characters in this application were typed by the applicant; ${100 - a.your_words_pct}% are marked "From OneBigTalk", drafted from the applicant's own notes and then kept after review. Every factual claim comes from the applicant.`;
}

// Pipeline CSV (F1.3.12).
export interface PipelineRow { event: string; city: string; status: string; applied_at: string; follow_up_at: string; follow_up_sent: string; outcome: string; outcome_at: string; event_date: string; deadline: string; readiness: string; counts_toward_100: string; notes: string }
export function pipelineCsv(rows: PipelineRow[]) {
  const cols: (keyof PipelineRow)[] = ["event", "city", "status", "applied_at", "follow_up_at", "follow_up_sent", "outcome", "outcome_at", "event_date", "deadline", "readiness", "counts_toward_100", "notes"];
  // A cell that starts with = + - @ or a tab would run as a formula in a spreadsheet; a leading apostrophe keeps it text.
  const safe = (v: string) => /^[=+\-@\t\r]/.test(v) ? `'${v}` : v;
  const esc = (raw: string) => { const v = safe(raw); return /[",\n\r]/.test(v) ? `"${v.replace(/"/g, '""')}"` : v; };
  return [cols.join(","), ...rows.map((r) => cols.map((c) => esc(String(r[c] ?? ""))).join(","))].join("\r\n") + "\r\n";
}

// Research step questions (6.3 quality gate).
export const RESEARCH_QUESTIONS = [
  { key: "theme_in_own_words", label: "The event's theme, in your own words", help: "Read their page. What are they asking for this year?" },
  { key: "past_talk_watched", label: "One past talk from this event you watched", help: "Speaker or title, and one thing you noticed about what they chose." },
  { key: "why_this_audience", label: "Why this audience, in this city", help: "Who will be in the room and why your idea matters to them." },
] as const;
export const RESEARCH_MIN = 20;
export function researchComplete(a: Record<string, string> | null | undefined) {
  return !!a && RESEARCH_QUESTIONS.every((q) => (a[q.key] ?? "").trim().length >= RESEARCH_MIN);
}

// P2-L5: what logging or correcting an outcome writes. Fields that belong to another outcome are cleared, so a
// change from declined to accepted leaves no rejection reason and no re-apply reminder behind (reapply_at drives a
// reminder email). The event date reaches the talk through the database trigger, not from here.
export type Outcome = "accepted" | "declined" | "withdrawn";
export function outcomePatch(app: { applied_at?: string | null; events?: { application_deadline?: string | null } | null }, i: { outcome: Outcome; date: string; reason: string; eventDate?: string | null; reapply?: boolean }): Record<string, unknown> {
  const reason = i.reason?.trim() || null;
  const patch: Record<string, unknown> = { status: i.outcome, outcome: i.outcome, outcome_at: i.date, outcome_reason: reason, rejection_reason: null, reapply_at: null };
  if (i.outcome === "accepted" && i.eventDate !== undefined) patch.event_date = i.eventDate || null;
  if (i.outcome === "declined") {
    patch.rejection_reason = reason;
    if (i.reapply) { const d = app.events?.application_deadline ?? app.applied_at; patch.reapply_at = d ? addDaysIso(d, 365 - 30) : null; }
  }
  return patch;
}
function addDaysIso(iso: string, n: number) { const d = new Date(iso + "T00:00:00Z"); d.setUTCDate(d.getUTCDate() + n); return d.toISOString().slice(0, 10); }
