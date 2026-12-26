"use client";
import { useBlurSave } from "@/components/ui/useBlurSave";
import { useAutosave } from "@/components/ui/useAutosave";
import { InlineConfirm } from "@/components/ui/InlineConfirm";
import Link from "next/link";
import { useRef, useState, useTransition } from "react";
import { unstable_rethrow, useRouter } from "next/navigation";
import { AIDraftBlock, Button, Card, LinterFlag, RubricChip, StatusBadge, usDate, type PipelineStatus } from "@onebigtalk/ui";
import { acceptVariantField, applyReadinessFix, archiveApplication, dismissVariantField, authorshipNoteFor, checkReadiness, draftFollowUp, logOutcome, markFeedbackRequested, markFollowUpSent, moveStatus, personalize, prefillFromPack, reopenApplication, saveAnswer, saveResearch, updateDates } from "@/app/(app)/find/applications/actions";
import { ALLOWED_MOVES, APPLICATION_RUBRIC, APPLIED_DATE_REQUIRED_MESSAGE, FOLLOW_UP_REASONS, PARKABLE_STATUSES, RESEARCH_MIN, RESEARCH_QUESTIONS, aiDraftingProhibited, appliedDateEditable, authorship, followUpAllowed, isParked, outcomeChangeWarning, readinessPanel, researchComplete, type FollowUpVerdict, type Readiness } from "@/lib/pipeline/rules";
import { expectedAnswer, knownAnswers, noteSaved, noteServer } from "@/lib/pipeline/answerSync";
import { countFor, overLimit, type FormField } from "@/lib/pipeline/formMapper";
import { Gate, gateFor } from "@/components/Gate";
import { CopyButton } from "@/components/amplify/shared";
import { useServerFields, useServerState } from "@/components/ui/useServerState";
import { safeHttpUrl } from "@/lib/security/safeUrl";
import { useMemo } from "react";
import { SaveStatus, type SaveState } from "@/components/ui/SaveStatus";
import { ErrorNote } from "@/components/ui/ErrorNote";
import { StepFooter } from "@/components/ui/StepFooter";
import { AiActionNote } from "@/components/ui/AiActionNote";
import { useUiMode } from "@/components/ui/GuidedHint";
import { AUTOSAVE_NOTE, GENERIC_ERROR, aiNote } from "@/lib/ui/copy";
import { applicationStepText } from "@/lib/pipeline/steps";
import { LIMITS } from "@/lib/pipeline/limits";
import { LimitCounter } from "@/components/pipeline/LimitCounter";

export interface AppDetail {
  id: string; status: PipelineStatus; answers: Record<string, string>; answer_sources: Record<string, string>; ai_originals: Record<string, string>; research_answers: Record<string, string> | null;
  readiness: Readiness | null; readiness_passed: boolean; applied_at: string | null; follow_up_at: string | null; follow_up_sent_at: string | null; follow_up_draft: string | null; decision_date: string | null; no_enquiries: boolean;
  outcome: string | null; outcome_at: string | null; outcome_reason: string | null; event_date: string | null; notes: string | null; authorship: { your_words_pct?: number } | null; counts_toward_100: boolean; stale: boolean; feedback_requested_at: string | null; send_logged_at?: string | null; reapply_at?: string | null; parked_at?: string | null;
}
export interface AppEvent { id: string | null; name: string; city: string | null; country_code: string | null; theme: string | null; form_url: string | null; application_deadline: string | null; ai_policy: string; ai_policy_snippet: string | null; talk_length_target: string | null; local_connection_required: boolean | null; pitch_video_required: boolean | null; expired: boolean }

type Msg = { code: string; message: string; what: string } | null;
const input = "w-full rounded-[var(--radius)] border border-[var(--input)] bg-[var(--surface)] p-3 t-body";

// S3.7 Application detail: Step 1 research, Step 2 fields from the Pitch Pack with personalization and the
// readiness panel, Step 3 submit assist and follow-up, then the outcome. The product never submits.
export function ApplicationDetail({ app, ev, fields, hasPack, tailoredLeft, hasMemberAccess, savedVariant = null, pitchCheck = false }: { app: AppDetail; ev: AppEvent; fields: FormField[]; hasPack: boolean; tailoredLeft: number | null; hasMemberAccess: boolean; savedVariant?: { fields: { key: string; text: string }[]; what_changed: string[]; cautions: string[] } | null; pitchCheck?: boolean }) {
  // Research notes follow the server field by field too, so a note saved in another tab shows here after a refresh
  // and is not sent back as old text. Each note is saved on its own (Codex audit, finding 23).
  const [research, setResearch, noteResearchSent] = useServerFields(app.research_answers ?? EMPTY);
  // Follows the server field by field: answers filled from the Pitch Pack show at once, and typing elsewhere is kept.
  // Each save is noted (the third value), so text typed in a field while its last save is still on its way is not
  // replaced by that saved text when the page refreshes (finding 27).
  const [drafts, setDrafts, noteAnswerSent] = useServerFields(app.answers ?? EMPTY);
  // Starts from the saved personalization, if any of its suggestions still differs from the member's answer.
  const [variant, setVariant] = useState<{ fields: { key: string; text: string }[]; what_changed: string[]; cautions: string[]; notice?: string | null } | null>(() => savedVariant && savedVariant.fields.some((x) => fields.some((f) => f.key === x.key) && x.text.trim() !== String(app.answers?.[x.key] ?? "").trim()) ? savedVariant : null);
  const [msg, setMsg] = useState<Msg>(null);
  const [confirm, setConfirm] = useState<string | null>(null);
  // The "I submitted the organizer form" box: ticked while the server's question is open, until it is saved or taken back.
  const [ticked, setTicked] = useState(false);
  const [followUp, setFollowUp] = useState<{ subject: string; body: string } | null>(app.follow_up_draft ? { subject: app.follow_up_draft.split("\n\n")[0], body: app.follow_up_draft.split("\n\n").slice(1).join("\n\n") } : null);
  // P2-L5: an outcome set from the board has a status but no date or reason yet: the form opens at once to complete it.
  const outcomeStatus = ["accepted", "declined", "withdrawn"].includes(app.status) && !isParked(app);
  const outcomeNeedsDetails = outcomeStatus && !app.outcome_at;
  const [outcomeOpen, setOutcomeOpen] = useState(outcomeNeedsDetails);
  const [outcomeChoice, setOutcomeChoice] = useState<string>(outcomeStatus ? app.status : "");
  const [parkOpen, setParkOpen] = useState(false);
  // Withdrawing, or changing an accepted outcome, asks first and names what follows (see outcomeChangeWarning).
  const [askOutcome, setAskOutcome] = useState<{ text: string; go: () => void } | null>(null);
  const [reasonLength, setReasonLength] = useState((app.outcome_reason ?? "").length);
  const parked = isParked(app);
  const [feedback, setFeedback] = useState<{ subject: string; body: string } | null>(null);
  const [note, setNote] = useState<string | null>(null);
  const [savedNote, setSavedNote] = useState<string | null>(null);
  // Which part of the page the last autosave belonged to, so each card shows its own status. "✓ Saved" only after the server said ok.
  const [saveArea, setSaveArea] = useState<string | null>(null);
  const [saveFailed, setSaveFailed] = useState(false);
  const fmtDate = (iso: string | null) => (iso ? usDate(iso) : "");
  const guided = useUiMode() === "guided";
  const [pending, start] = useTransition();
  const blurSave = useBlurSave();
  const router = useRouter();

  const serverDates = useMemo(() => ({
    applied_at: app.applied_at ?? "",
    follow_up_at: app.follow_up_at ?? "",
    decision_date: app.decision_date ?? "",
    event_date: app.event_date ?? "",
    notes: app.notes ?? "",
  }), [app.applied_at, app.follow_up_at, app.decision_date, app.event_date, app.notes]);
  const [dateDrafts, setDateDrafts, noteDateSent] = useServerFields(serverDates);
  const [noEnquiries, setNoEnquiries] = useServerState(!!app.no_enquiries);
  const formUrl = safeHttpUrl(ev.form_url);
  const researchDone = researchComplete(research);
  const aiOff = aiDraftingProhibited(ev);
  // Never a pass unless the stored flag says so: scores kept from an earlier version of the answers are out of date.
  const panel = readinessPanel(app.readiness, app.readiness_passed);
  // Worked out from the answers as they are now, so it is right for answers copied from the Pitch Pack too.
  const answered = Object.values(app.answers ?? EMPTY).some((t) => String(t ?? "").trim() !== "");
  const yourWords = authorship(app.answers ?? EMPTY, app.answer_sources ?? EMPTY, app.ai_originals ?? EMPTY).your_words_pct;
  // What this tab last knew the server to hold for each answer; sent with every save so a stale tab cannot overwrite newer work.
  const known = useRef(knownAnswers(app.answers));
  noteServer(known.current, app.answers);
  const saveField = (key: string, text: string) => { const expected = expectedAnswer(known.current, key); noteAnswerSent(key, text); return async () => { const r = await saveAnswer(app.id, key, text, expected); if (r.ok) noteSaved(known.current, key, text); return r; }; };
  // "Use this" on a readiness flag puts model-written wording into an answer. It is saved as AI-assisted text through
  // its own action, which refuses it where the organizer prohibits AI drafting (finding 26).
  const applyFix = (key: string, text: string, fix: string) => { const expected = expectedAnswer(known.current, key); noteAnswerSent(key, text); return async () => { const r = await applyReadinessFix(app.id, key, text, fix, expected); if (r.ok) noteSaved(known.current, key, text); return r; }; };
  // Accepting a suggestion replaces the answer, so it carries the same guard as a typed edit (Codex audit, finding 10):
  // if another tab has saved a newer answer since this one last heard from the server, nothing is replaced.
  const acceptField = (key: string, text: string) => { const expected = expectedAnswer(known.current, key); return async () => { const r = await acceptVariantField(app.id, key, text, expected); if (r.ok) noteSaved(known.current, key, text); return r; }; };
  const fu: FollowUpVerdict = followUpAllowed({ status: app.status, appliedAt: app.applied_at, followUpSentAt: app.follow_up_sent_at, decisionDate: app.decision_date, noEnquiries: app.no_enquiries, hasPublicForm: !!ev.form_url?.trim() });
  const sent = ["applied", "follow_up_due", "interview", "accepted", "declined", "reapply"].includes(app.status);

  // Typing again takes "✓ Saved" away, and a save that lands after newer typing does not bring it back.
  const edits = useRef(0);
  const touched = () => { edits.current += 1; setSavedNote(null); };
  // One save or action with its status line. Returns whether the server said ok, so autosave can serialise on it.
  async function perform(what: string, fn: () => Promise<{ ok: boolean; code?: string; message?: string; data?: any }>, after?: (d: any) => void): Promise<boolean> {
    setMsg(null); setSavedNote(null); setSaveFailed(false); if (AUTOSAVED.includes(what)) setSaveArea(what);
    const seen = edits.current;
    const r = await fn();
    if (!r.ok) { setMsg({ code: r.code ?? "ERROR", message: r.message ?? GENERIC_ERROR, what }); if (AUTOSAVED.includes(what)) setSaveFailed(true); if (r.code === "MOVE_CONFLICT") router.refresh(); return false; }
    if (AUTOSAVED.includes(what) && edits.current === seen) setSavedNote(what === "Dates" ? "Dates and notes saved" : what === "Research" ? "Research notes saved" : "Answer saved");
    after?.(r.data); router.refresh();
    return true;
  }
  function run(what: string, fn: () => Promise<{ ok: boolean; code?: string; message?: string; data?: any }>, after?: (d: any) => void) {
    const work = async () => { await perform(what, fn, after); };
    // Autosaves fire when a field loses focus, often because a button is being pressed: they must not make the buttons busy.
    if (AUTOSAVED.includes(what)) blurSave.save(work); else start(work);
  }
  // Nothing is saved until the member answers the server's question. A refusal or a lost connection unticks the
  // box; the reason shows above.
  const canMarkSubmitted = !!ALLOWED_MOVES[app.status]?.includes("applied") && !parked;
  const markSubmitted = (confirmed: boolean) => run("Applied", async () => {
    const r = await moveStatus(app.id, "applied", confirmed ? { confirmed: true, appliedAt: localToday() } : { appliedAt: localToday() })
      .catch((e: unknown) => { unstable_rethrow(e); return { ok: false as const, code: "MOVE_FAILED", message: GENERIC_ERROR }; });
    if (!r.ok) { setTicked(false); setConfirm(null); }
    return r;
  }, (d) => setConfirm(d?.confirm ?? null));
  // P2-L8: answers, research notes and the notes box save after a pause in typing, and at once when the member leaves
  // the box. Saves of one box go one at a time, so each carries the answer the server last confirmed (see lib/pipeline/autosave.ts).
  const persist = (what: string, fn: () => Promise<{ ok: boolean; code?: string; message?: string; data?: any }>) => new Promise<{ ok: boolean }>((resolve) => blurSave.save(async () => { let ok = false; try { ok = await perform(what, fn); } finally { resolve({ ok }); } }));
  const confirmedOther = useRef<Record<string, string>>({});
  const autosave = useAutosave((key, value) => {
    const name = key.slice(2);
    if (key.startsWith("a:")) return persist("Edit", saveField(name, value));
    if (key.startsWith("r:")) { noteResearchSent(name, value); return persist("Research", async () => { const r = await saveResearch(app.id, { [name]: value }); if (r.ok) confirmedOther.current[key] = value; return r; }); }
    noteDateSent("notes", value);
    return persist("Dates", async () => { const r = await updateDates(app.id, { notes: value }); if (r.ok) confirmedOther.current[key] = value; return r; });
  });
  const saveState = (area?: string): SaveState => { if (area && saveArea !== area) return "idle"; return (area ? blurSave.saving : pending || blurSave.saving) ? "saving" : saveFailed ? "error" : savedNote ? "saved" : "idle"; };
  const label = (key: string) => app.answer_sources?.[key] === "user" ? "your_words" : app.answer_sources?.[key] === "ai_assisted" ? "ai_assisted" : app.answer_sources?.[key] === "llm" ? "ai_draft" : "your_words";

  return (
    <div className="flex flex-col gap-4" aria-busy={pending || undefined}>
      <Link href="/find/applications" className="inline-flex min-h-11 items-center self-start t-compact text-[var(--text-secondary)] hover:text-[var(--text)]">← Applications</Link>
      <header className="flex flex-wrap items-center justify-between gap-2">
        <div><h1 className="t-page-title">{ev.name}</h1><p className="t-compact text-[var(--text-secondary)]">{[ev.city, ev.country_code].filter(Boolean).join(", ")}{ev.theme ? ` · theme "${ev.theme}"` : ""}{ev.application_deadline ? ` · deadline ${fmtDate(ev.application_deadline)}` : ""}{ev.expired ? " · event cancelled or past" : ""}</p></div>
        <div className="flex flex-wrap items-center gap-2"><SaveStatus state={saveState()} />{parked ? <span className="inline-flex items-center gap-1 rounded-full border border-[var(--border-subtle)] bg-[var(--surface-2)] px-2 py-0.5 t-metadata font-medium text-[var(--text-secondary)]"><span aria-hidden="true">–</span>Parked</span> : <StatusBadge status={app.status} />}{answered && <span className="t-compact tabular">Your words: {yourWords}%</span>}</div>
      </header>
      <p className="t-compact font-medium">{parked ? "Parked: not sent" : applicationStepText(app.status)}</p>
      <p className="t-compact text-[var(--text-secondary)]">{AUTOSAVE_NOTE}</p>
      {app.stale && <div role="status" className="rounded-[var(--radius)] border border-[var(--warning-text)] bg-[var(--surface-2)] p-3 t-compact">Your idea or Prior Stages changed after this was written. Re-read the fields before sending.</div>}
      {aiOff && <div role="status" className="rounded-[var(--radius)] border border-[var(--border-strong)] bg-[var(--surface-2)] p-3 t-compact">This organizer asks applicants to write every answer themselves{ev.ai_policy_snippet ? `: "${ev.ai_policy_snippet}"` : ""}. Drafting tools are off inside this application. Scoring, the linter and the completeness check stay on.</div>}
      {parked && (
        <div role="status" className="flex flex-col gap-2 rounded-[var(--radius)] border border-[var(--border-strong)] bg-[var(--surface-2)] p-3 t-compact">
          <p><strong>Parked.</strong> You set this application aside before sending it. It does not use one of your 5 draft places. Reopen it to work on it again.</p>
          <div><Button size="sm" variant="secondary" loading={pending} onClick={() => run("Reopen", () => reopenApplication(app.id))}>Reopen this application</Button></div>
        </div>
      )}
      {msg && (gateFor(msg.code, msg.message, msg.what) ? <Gate {...gateFor(msg.code, msg.message, msg.what)!} onNotNow={() => setMsg(null)} /> : <ErrorNote>{msg.message}{(msg.code === "DRAFT_LIMIT_REACHED") && <> <Link href="/find/applications" className="underline">Open my applications</Link></>}</ErrorNote>)}

      <div className="grid gap-4 lg:grid-cols-[minmax(0,1fr)_340px]">
        <div className="flex flex-col gap-4">
          {/* Step 1: research */}
          <Card className="flex flex-col gap-3">
            <div className="flex items-center justify-between"><h2 className="t-section">Step 1. Research the event</h2><span className="t-metadata text-[var(--text-muted)]">{researchDone ? "done" : "required before personalizing"}</span></div>
            <p className="t-compact text-[var(--text-secondary)]">Three short notes in your own words, from the organizer's page. {formUrl && <a className="underline" href={formUrl} target="_blank" rel="noreferrer">Open their page</a>}</p>
            {RESEARCH_QUESTIONS.map((q) => (
              <label key={q.key} className="flex flex-col gap-1 t-compact">{q.label}<span className="text-[var(--text-muted)]">{q.help}</span>
                <textarea rows={2} value={research[q.key] ?? ""} onChange={(e) => { const v = e.target.value; touched(); setResearch((r) => ({ ...r, [q.key]: v })); autosave.change(`r:${q.key}`, v, confirmedOther.current[`r:${q.key}`] ?? app.research_answers?.[q.key] ?? ""); }} onBlur={() => { void autosave.flush(`r:${q.key}`); }} className={input} />
                <span className="t-metadata tabular text-[var(--text-muted)]">{(research[q.key] ?? "").trim().length} / {RESEARCH_MIN} minimum</span>
                <LimitCounter length={(research[q.key] ?? "").length} limit={LIMITS.research} />
              </label>
            ))}
            <SaveStatus state={saveState("Research")} />
          </Card>

          {/* Step 2: fields */}
          <Card className="flex flex-col gap-3">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <h2 className="t-section">Step 2. The organizer's fields</h2>
              <div className="flex flex-wrap gap-2">
                {hasPack ? <Button size="sm" variant="secondary" loading={pending} onClick={() => run("Pitch Pack", () => prefillFromPack(app.id))}>{aiOff ? "Fill empty fields from the parts of my Pitch Pack I wrote" : "Fill empty fields from my Pitch Pack"}</Button> : <Link href="/find/pitch" className="inline-flex h-9 items-center rounded-[var(--radius)] border border-[var(--border-strong)] px-3 t-compact">Build your Pitch Pack first (8 min)</Link>}
                {!aiOff && <Button size="sm" variant="milestone" disabled={!researchDone || !hasPack || pending || sent} loading={pending} onClick={() => run("Tailored applications", () => personalize(app.id), (d) => setVariant(d))}>Draft answers for this event with our system</Button>}
              </div>
            </div>
            {!aiOff && <AiActionNote>{aiNote({ uses: tailoredLeft !== null ? { left: tailoredLeft, one: "tailored application", many: "tailored applications" } : null, keeps: "Nothing is changed until you accept a field." })}</AiActionNote>}
            {!aiOff && sent && researchDone && hasPack && <p className="t-metadata text-[var(--text-muted)]">This application has been sent, so drafting for this event is closed: it would use one of your tailored applications on answers the organizer already has.</p>}
            {!aiOff && (!researchDone || !hasPack) && <p className="t-metadata text-[var(--text-muted)]">{!researchDone ? "Drafting opens once Step 1 is complete." : "Drafting opens once you have a Pitch Pack. You can still write every field yourself below."}</p>}
            {variant && (
              <div className="flex flex-col gap-2 rounded-[var(--radius)] bg-[var(--ai-bg)] p-3 t-compact">
                <p><strong>What changed:</strong> {variant.what_changed.join("; ") || "nothing material"}</p>
                {variant.cautions.length > 0 && <p className="text-[var(--warning-text)]"><strong>Cautions:</strong> {variant.cautions.join("; ")}</p>}
                {variant.notice && <p role="status" className="text-[var(--warning-text)]">{variant.notice}</p>}
                <p className="text-[var(--text-secondary)]">Accept a field to replace your current answer with the personalized one. Nothing is changed until you do.</p>
              </div>
            )}
            {fields.map((f) => {
              const v = drafts[f.key] ?? "";
              const pv = variant?.fields.find((x) => x.key === f.key);
              const n = countFor(v, f); const over = overLimit(v, f);
              return (
                <AIDraftBlock key={f.key} label={label(f.key)} title={`${f.label}${f.required || /\(optional\)\s*$/i.test(f.label) ? "" : " (optional)"}`}>
                  <textarea rows={f.key === "links" || f.key === "video_link" ? 2 : 5} value={v} onChange={(e) => { const nv = e.target.value; touched(); setDrafts({ ...drafts, [f.key]: nv }); autosave.change(`a:${f.key}`, nv, expectedAnswer(known.current, f.key)); }} onBlur={() => { void autosave.flush(`a:${f.key}`); }} className={input} aria-label={f.label} placeholder={f.key === "video_link" ? "Paste an unlisted YouTube or Vimeo link if the form asks for one" : ""} />
                  <p className={`t-metadata tabular ${over ? "text-[var(--danger-text)]" : "text-[var(--text-muted)]"}`}>{f.limit ? `${n} / ${f.limit} ${f.limit_type}${over ? ", over the limit" : ""}` : `${n} characters`}</p>
                  <LimitCounter length={v.length} limit={LIMITS.answer} />
                  {pv && !aiOff && pv.text.trim() !== v.trim() && (
                    <div className="mt-2 rounded-[var(--radius)] border border-[var(--accent-outline)] bg-[var(--surface)] p-2">
                      <p className="t-metadata text-[var(--ai-text)]">Personalized for {ev.name}</p>
                      <p className="t-compact whitespace-pre-wrap">{pv.text}</p>
                      <div className="mt-1 flex gap-2"><Button size="sm" onClick={() => run("Accept", acceptField(f.key, pv.text), () => setDrafts((d) => ({ ...d, [f.key]: pv.text })))}>Accept</Button><Button size="sm" variant="ghost" onClick={() => { setVariant((x) => x ? { ...x, fields: x.fields.filter((y) => y.key !== f.key) } : x); run("Keep mine", () => dismissVariantField(app.id, f.key)); }}>Keep mine</Button></div>
                    </div>
                  )}
                </AIDraftBlock>
              );
            })}
            <SaveStatus state={saveState("Edit")} />
          </Card>

          {/* Step 3: submit assist */}
          <Card className="flex flex-col gap-3">
            <h2 className="t-section">Step 3. Submit on the organizer's form</h2>
            <p className="t-compact text-[var(--text-secondary)]">Open their form in a new tab, copy each answer across, and submit it there. Then tick the box below. {PRODUCT_NOTE}</p>
            {pitchCheck && <p className="t-compact"><Link href="/journey/plan#before-your-next-pitch" className="inline-flex min-h-11 items-center underline underline-offset-2">Before you send: run your pitch check</Link></p>}
            <div className="flex flex-wrap gap-2">
              {formUrl ? <a href={formUrl} target="_blank" rel="noreferrer" className="inline-flex h-11 items-center rounded-[var(--radius)] border border-[var(--border-strong)] px-4 t-body">Open the organizer form</a> : <span className="t-compact text-[var(--text-muted)]">No public form link on file; use the organizer's published channel.</span>}
              {fields.map((f) => (drafts[f.key] ?? "").trim() ? <CopyButton key={f.key} text={drafts[f.key]} label={`Copy ${shortLabel(f.label)}`} /> : null)}
            </div>
            {(canMarkSubmitted || sent) && (
              <div className="flex flex-col gap-2">
                {canMarkSubmitted && panel.state !== "passed" && <p className="t-compact text-[var(--warning-text)]">{panel.reason} You can still tick the box; it will not count toward your 100.</p>}
                <label className={`flex min-h-11 items-center gap-3 t-body font-medium ${sent ? "" : "cursor-pointer"}`}>
                  {/* Not disabled while a save runs: that would drop keyboard focus. A second tap is ignored instead. */}
                  <input type="checkbox" className="h-6 w-6 shrink-0" checked={sent || ticked} disabled={sent} aria-describedby="submitted-help"
                    onChange={(e) => { if (sent || pending) return; if (e.target.checked) { setTicked(true); markSubmitted(false); } else { setTicked(false); setConfirm(null); } }} />
                  I submitted the organizer form
                </label>
                <p id="submitted-help" role={sent ? "status" : undefined} className="t-metadata text-[var(--text-muted)]">{sent ? `Recorded${app.applied_at ? ` on ${fmtDate(app.applied_at)}` : ""}. To fix the date, use Applied on under Dates. If you pulled it back, log Withdrawn under Outcome.` : "Tick this after you press submit on the organizer's own form. Once saved, it cannot be unticked."}</p>
                {confirm && !sent && <InlineConfirm question={confirm} yes="Yes, I submitted it" no="Not yet" busy={pending} onYes={() => markSubmitted(true)} onNo={() => { setConfirm(null); setTicked(false); }} />}
              </div>
            )}
          </Card>
        </div>

        <aside className="flex flex-col gap-4">
          <Card className="flex flex-col gap-3">
            <div className="flex items-center justify-between"><h2 className="t-section">Readiness</h2>{panel.state !== "not_checked" && <span className={`t-compact ${panel.state === "passed" ? "text-[var(--success-text)]" : "text-[var(--warning-text)]"}`}>{panel.state === "passed" ? "passes" : panel.state === "out_of_date" ? "check again" : "not ready yet"}</span>}</div>
            {app.readiness && panel.state !== "not_checked" ? (
              <>
                {panel.state === "out_of_date" && <p role="status" className="t-compact text-[var(--warning-text)]">{panel.reason}</p>}
                <ul className={guided ? "flex flex-col gap-2" : "flex flex-wrap gap-1.5"}>{APPLICATION_RUBRIC.map((c) => { const s = app.readiness!.scores.find((x) => x.criterion === c.n); return s ? <li key={c.n}><RubricChip criterion={c.name} level={s.level} standard={c.standard} gated={[1, 4, 8].includes(c.n)} showStandard={guided} /></li> : null; })}</ul>
                {app.readiness.organizer_eyes && <p className="t-compact text-[var(--text-secondary)]"><strong>Through an organizer's eyes:</strong> {app.readiness.organizer_eyes}</p>}
                {app.readiness.linter?.flags?.map((fl, i) => <LinterFlag key={i} flag={fl} onApplyFix={aiOff ? undefined : (fix) => { if (!fl.quote || !fix.trim()) return; const key = fields.find((f) => (drafts[f.key] ?? "").includes(fl.quote))?.key; if (key) { const nv = (drafts[key] ?? "").replace(fl.quote, () => fix); setDrafts((d) => ({ ...d, [key]: nv })); run("Edit", applyFix(key, nv, fix)); } }} />)}
                {app.readiness.rewrites?.length > 0 && !aiOff && (
                  <details className="t-compact"><summary className="cursor-pointer py-3">Suggested rewrites ({app.readiness.rewrites.length})</summary>
                    <ul className="mt-2 flex flex-col gap-2">{app.readiness.rewrites.map((rw, i) => <li key={i} className="rounded-[var(--radius)] bg-[var(--ai-bg)] p-2"><span className="t-metadata text-[var(--ai-text)]">{rw.field}</span><p className="whitespace-pre-wrap">{rw.text}</p><Button size="sm" variant="ghost" onClick={() => run("Accept", acceptField(rw.field, rw.text), () => setDrafts((d) => ({ ...d, [rw.field]: rw.text })))}>Use this</Button></li>)}</ul></details>
                )}
                <details className="t-compact"><summary className="cursor-pointer py-3">Why these scores</summary><ul className="mt-1 flex flex-col gap-1">{app.readiness.scores.map((s) => <li key={s.criterion}><strong>{APPLICATION_RUBRIC[s.criterion - 1]?.name}</strong> Level {s.level} of 4: {s.reason}</li>)}</ul></details>
              </>
            ) : <p className="t-compact text-[var(--text-secondary)]">Eight criteria from the application rubric. Ready needs Level 3 on idea statement, why you and compliance.</p>}
            <Button size="sm" variant="secondary" loading={pending} disabled={!hasMemberAccess} onClick={() => run("Readiness Review", () => checkReadiness(app.id))}>Check readiness</Button>
            {!hasMemberAccess && <p className="t-metadata text-[var(--text-muted)]">The Readiness Review is a member tool.</p>}
            {ALLOWED_MOVES[app.status]?.includes("ready") && !parked && app.readiness_passed && <Button size="sm" onClick={() => run("Ready", () => moveStatus(app.id, "ready"))}>Move to Ready</Button>}
          </Card>

          {PARKABLE_STATUSES.includes(app.status) && !parked && (
            <Card className="flex flex-col gap-2 t-compact">
              <h2 className="t-section">Not going to send this one?</h2>
              <p className="text-[var(--text-secondary)]">Parking sets it aside without sending anything and frees one of your 5 draft places. Your answers are kept, and you can reopen it later.</p>
              {parkOpen ? <InlineConfirm question="Park this application? Nothing is sent and nothing is deleted." yes="Yes, park it" no="Not now" busy={pending} onYes={() => run("Park", () => archiveApplication(app.id), () => setParkOpen(false))} onNo={() => setParkOpen(false)} />
                : <div><Button size="sm" variant="secondary" aria-expanded={false} onClick={() => setParkOpen(true)}>Park this application</Button></div>}
            </Card>
          )}

          <Card className="flex flex-col gap-2 t-compact">
            <h2 className="t-section">Dates</h2>
            {appliedDateEditable(app)
              ? <label>Applied on<input type="date" required className={input} value={dateDrafts.applied_at ?? ""} onChange={(e) => { touched(); setDateDrafts((d) => ({ ...d, applied_at: e.target.value })); }} onBlur={(e) => { const v = e.target.value; if (v === (app.applied_at ?? "")) return; if (!v) { setDateDrafts((d) => ({ ...d, applied_at: app.applied_at ?? "" })); setMsg({ code: "APPLIED_DATE_REQUIRED", message: APPLIED_DATE_REQUIRED_MESSAGE, what: "Dates" }); return; } noteDateSent("applied_at", v); run("Dates", () => updateDates(app.id, { appliedAt: v }, new Date().getTimezoneOffset())); }} /></label>
              : <p>Applied on: <span className="text-[var(--text-secondary)]">Set when you tick "I submitted the organizer form"</span></p>}
            <label>Follow-up on<input type="date" className={input} value={dateDrafts.follow_up_at ?? ""} onChange={(e) => { touched(); setDateDrafts((d) => ({ ...d, follow_up_at: e.target.value })); }} onBlur={(e) => { const v = e.target.value; if (v !== (app.follow_up_at ?? "")) { noteDateSent("follow_up_at", v); run("Dates", () => updateDates(app.id, { followUpAt: v })); } }} /></label>
            <label>Organizer's decision date (if stated)<input type="date" className={input} value={dateDrafts.decision_date ?? ""} onChange={(e) => { touched(); setDateDrafts((d) => ({ ...d, decision_date: e.target.value })); }} onBlur={(e) => { const v = e.target.value; if (v !== (app.decision_date ?? "")) { noteDateSent("decision_date", v); run("Dates", () => updateDates(app.id, { decisionDate: v })); } }} /></label>
            <label className="flex items-center gap-2"><input type="checkbox" className="h-6 w-6" checked={noEnquiries} onChange={(e) => { const checked = e.target.checked; setNoEnquiries(checked); run("Dates", () => updateDates(app.id, { noEnquiries: checked })); }} /> Their page says not to enquire</label>
            <label>{app.status === "accepted" ? "Date of your talk (event date)" : "Event date"}<input type="date" className={input} value={dateDrafts.event_date ?? ""} onChange={(e) => { touched(); setDateDrafts((d) => ({ ...d, event_date: e.target.value })); }} onBlur={(e) => { const v = e.target.value; if (v !== (app.event_date ?? "")) { noteDateSent("event_date", v); run("Dates", () => updateDates(app.id, { eventDate: v })); } }} /></label>
            <p className="t-metadata text-[var(--text-muted)]">{app.status === "accepted" ? (app.event_date ? "Changing the event date also changes the date of your talk, the countdown on Today and step 6 of your Journey." : "Add the event date so Today can count down to your talk and step 6 of your Journey can finish. It is saved as the date of your talk.") : "If you are accepted, this becomes the date of your talk."}</p>
            <label>Notes<textarea rows={3} className={input} value={dateDrafts.notes ?? ""} onChange={(e) => { const v = e.target.value; touched(); setDateDrafts((d) => ({ ...d, notes: v })); autosave.change("n:notes", v, confirmedOther.current["n:notes"] ?? app.notes ?? ""); }} onBlur={() => { void autosave.flush("n:notes"); }} /></label>
            <LimitCounter length={(dateDrafts.notes ?? "").length} limit={LIMITS.notes} />
            <SaveStatus state={saveState("Dates")} />
          </Card>

          <Card className="flex flex-col gap-2 t-compact">
            <h2 className="t-section">Follow-up</h2>
            <p className="text-[var(--text-secondary)]">{FOLLOW_UP_REASONS[fu]}</p>
            {fu === "OK" && !followUp && <Button size="sm" variant="secondary" loading={pending} onClick={() => run("Follow-up", () => draftFollowUp(app.id), (d) => setFollowUp(d))}>Draft the follow-up</Button>}
            {followUp && fu === "OK" && (
              <div className="flex flex-col gap-2">
                <p className="font-medium">{followUp.subject}</p>
                <pre className="whitespace-pre-wrap rounded-[var(--radius)] bg-[var(--surface-2)] p-2 font-[inherit]">{followUp.body}</pre>
                <div className="flex gap-2"><CopyButton compact variant="secondary" text={`${followUp.subject}\n\n${followUp.body}`} /><Button size="sm" onClick={() => run("Follow-up", () => markFollowUpSent(app.id))}>I sent it</Button></div>
                <p className="t-metadata text-[var(--text-muted)]">You send it from your own email. The app never contacts an organizer.</p>
              </div>
            )}
          </Card>

          <Card className="flex flex-col gap-2 t-compact" id="outcome">
            <h2 className="t-section">Outcome</h2>
            {parked ? <p className="text-[var(--text-secondary)]">Parked, so there is no outcome. Reopen it to work on it again.</p> : (sent || outcomeStatus) ? (outcomeOpen ? (
              <>
              <form key={`${app.status}-${app.outcome_at ?? ""}`} className="flex flex-col gap-2" onSubmit={(e) => { e.preventDefault(); if (!outcomeChoice) return; const f = new FormData(e.currentTarget); const ev = f.get("eventDate"); const go = () => { setAskOutcome(null); run("Outcome", () => logOutcome(app.id, outcomeChoice as any, String(f.get("date") ?? ""), String(f.get("reason") ?? ""), outcomeChoice === "accepted" && ev !== null ? String(ev) || null : undefined, f.get("reapply") === "on", new Date().getTimezoneOffset()), (d) => { setOutcomeOpen(false); if (d?.feedbackDraft) setFeedback(d.feedbackDraft); }); }; const warning = outcomeChangeWarning(app.status, outcomeChoice); if (warning) setAskOutcome({ text: warning, go }); else go(); }}>
                {outcomeNeedsDetails && <p role="status">Marked as {app.status} from the board. Add the date and any details.</p>}
                <label>What happened<select name="outcome" required className={input} value={outcomeChoice} onChange={(e) => setOutcomeChoice(e.target.value)}><option value="" disabled>Choose an outcome</option><option value="accepted">Accepted</option><option value="declined">Declined</option><option value="withdrawn">Withdrawn: I sent it, then pulled it back</option></select></label>
                <p className="t-metadata text-[var(--text-muted)]">To set aside something you never sent, use Park this application instead.</p>
                <label>Date<input name="date" type="date" className={input} defaultValue={app.outcome_at ?? localToday()} /></label>
                {outcomeChoice === "accepted" && <label>Event date (the date of your talk)<input name="eventDate" type="date" className={input} defaultValue={app.event_date ?? ""} /><span className="t-metadata text-[var(--text-muted)]">Also sets the date of your talk.</span></label>}
                <label>Reason, if they gave one<input name="reason" className={input} defaultValue={app.outcome_reason ?? ""} onChange={(e) => setReasonLength(e.target.value.length)} /></label>
                <LimitCounter length={reasonLength} limit={LIMITS.outcomeReason} />
                {outcomeChoice === "declined" && <label className="flex items-center gap-2"><input name="reapply" type="checkbox" className="h-6 w-6" defaultChecked={app.status === "declined" ? !!app.reapply_at : true} /> Remind me to re-apply next cycle</label>}
                <div className="flex gap-2"><Button size="sm" type="submit" disabled={!outcomeChoice} loading={pending}>{app.outcome ? "Save the outcome" : "Log outcome"}</Button><Button size="sm" type="button" variant="ghost" onClick={() => setOutcomeOpen(false)}>Cancel</Button></div>
              </form>
              {askOutcome && <InlineConfirm question={askOutcome.text} yes="Yes, go ahead" no="No, leave it" busy={pending} onYes={askOutcome.go} onNo={() => setAskOutcome(null)} />}
              </>
            ) : (
              <>
                {app.outcome_at || (app.outcome && !outcomeNeedsDetails) ? <p>{(app.outcome ?? app.status).charAt(0).toUpperCase() + (app.outcome ?? app.status).slice(1)}{app.outcome_at ? ` on ${fmtDate(app.outcome_at)}` : ""}{app.outcome_reason ? `: ${app.outcome_reason}` : ""}</p> : null}
                <div><Button size="sm" variant="secondary" onClick={() => { setOutcomeChoice(outcomeStatus ? app.status : ""); setOutcomeOpen(true); }}>{outcomeNeedsDetails ? "Add the details" : outcomeStatus ? "Change outcome" : "Log an outcome"}</Button></div>
              </>
            )) : <p className="text-[var(--text-secondary)]">Once sent, log accepted, declined or withdrawn here.</p>}
            {feedback && !app.feedback_requested_at && (
              <div className="flex flex-col gap-2 rounded-[var(--radius)] bg-[var(--surface-2)] p-2">
                <p>Some organizers welcome a one-line feedback request; others do not reply. Your call.</p>
                <p className="font-medium">{feedback.subject}</p><pre className="whitespace-pre-wrap font-[inherit]">{feedback.body}</pre>
                <div className="flex gap-2"><CopyButton compact variant="secondary" text={`${feedback.subject}\n\n${feedback.body}`} /><Button size="sm" variant="ghost" onClick={() => run("Feedback", () => markFeedbackRequested(app.id), () => setFeedback(null))}>I sent it</Button><Button size="sm" variant="ghost" onClick={() => setFeedback(null)}>Skip</Button></div>
              </div>
            )}
          </Card>

          <Card className="flex flex-col gap-2 t-compact">
            <h2 className="t-section">Authorship</h2>
            <p className="text-[var(--text-secondary)]">For organizers who ask how your answers were written. Counted from what you typed versus text from our system that you kept.</p>
            {note ? <pre className="whitespace-pre-wrap rounded-[var(--radius)] bg-[var(--surface-2)] p-2 font-[inherit]">{note}</pre> : <div><Button size="sm" variant="ghost" onClick={() => run("Authorship", () => authorshipNoteFor(app.id), (d) => setNote(d.note))}>Show the authorship note</Button></div>}
            <p>Export this record: <a className="underline" href={`/api/export/application/${app.id}.pdf`}>PDF</a> · <a className="underline" href={`/api/export/application/${app.id}.docx`}>DOCX</a> · <a className="underline" href={`/api/export/application/${app.id}.txt`}>text</a></p>
          </Card>
        </aside>
      </div>
      {sent && <StepFooter next={{ href: "/find/applications", label: "Back to your applications", verbatim: true }} />}
    </div>
  );
}
const EMPTY: Record<string, string> = {};
const localToday = () => { const t = new Date(); return `${t.getFullYear()}-${String(t.getMonth() + 1).padStart(2, "0")}-${String(t.getDate()).padStart(2, "0")}`; };
const AUTOSAVED = ["Research", "Edit", "Dates"];
// "Previous speaking experience (optional)" becomes "previous speaking experience" on its copy button.
function shortLabel(label: string) { const s = label.replace(/\s*\([^)]*\)\s*/g, " ").trim().toLowerCase(); return s.length > 28 ? s.slice(0, 27).trimEnd() + "…" : s; }
const PRODUCT_NOTE = "The app never submits for you and never sends anything to an organizer.";
