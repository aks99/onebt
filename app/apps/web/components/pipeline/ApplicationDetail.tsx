"use client";
import { useBlurSave } from "@/components/ui/useBlurSave";
import Link from "next/link";
import { useRef, useState, useTransition } from "react";
import { useRouter } from "next/navigation";
import { AIDraftBlock, Button, Card, LinterFlag, RubricChip, StatusBadge, type PipelineStatus } from "@onebigtalk/ui";
import { acceptVariantField, dismissVariantField, authorshipNoteFor, checkReadiness, draftFollowUp, logOutcome, markFeedbackRequested, markFollowUpSent, moveStatus, personalize, prefillFromPack, saveAnswer, saveResearch, updateDates } from "@/app/(app)/find/applications/actions";
import { APPLICATION_RUBRIC, FOLLOW_UP_REASONS, RESEARCH_MIN, RESEARCH_QUESTIONS, aiDraftingProhibited, authorship, followUpAllowed, readinessPanel, researchComplete, type FollowUpVerdict, type Readiness } from "@/lib/pipeline/rules";
import { expectedAnswer, knownAnswers, noteSaved, noteServer } from "@/lib/pipeline/answerSync";
import { countFor, overLimit, type FormField } from "@/lib/pipeline/formMapper";
import { Gate, gateFor } from "@/components/Gate";
import { CopyButton } from "@/components/amplify/shared";
import { useServerFields, useServerState } from "@/components/ui/useServerState";
import { safeHttpUrl } from "@/lib/security/safeUrl";
import { useMemo } from "react";

export interface AppDetail {
  id: string; status: PipelineStatus; answers: Record<string, string>; answer_sources: Record<string, string>; ai_originals: Record<string, string>; research_answers: Record<string, string> | null;
  readiness: Readiness | null; readiness_passed: boolean; applied_at: string | null; follow_up_at: string | null; follow_up_sent_at: string | null; follow_up_draft: string | null; decision_date: string | null; no_enquiries: boolean;
  outcome: string | null; outcome_at: string | null; outcome_reason: string | null; event_date: string | null; notes: string | null; authorship: { your_words_pct?: number } | null; counts_toward_100: boolean; stale: boolean; feedback_requested_at: string | null;
}
export interface AppEvent { id: string | null; name: string; city: string | null; country_code: string | null; theme: string | null; form_url: string | null; application_deadline: string | null; ai_policy: string; ai_policy_snippet: string | null; talk_length_target: string | null; local_connection_required: boolean | null; pitch_video_required: boolean | null; expired: boolean }

type Msg = { code: string; message: string; what: string } | null;
const input = "w-full rounded-[var(--radius)] border border-[var(--input)] bg-[var(--surface)] p-3 t-body";

// S3.7 Application detail: Step 1 research, Step 2 fields from the Pitch Pack with personalization and the
// readiness panel, Step 3 submit assist and follow-up, then the outcome. The product never submits.
export function ApplicationDetail({ app, ev, fields, hasPack, tailoredLeft, hasMemberAccess, savedVariant = null }: { app: AppDetail; ev: AppEvent; fields: FormField[]; hasPack: boolean; tailoredLeft: number | null; hasMemberAccess: boolean; savedVariant?: { fields: { key: string; text: string }[]; what_changed: string[]; cautions: string[] } | null }) {
  const [research, setResearch] = useState<Record<string, string>>(app.research_answers ?? {});
  // Follows the server field by field: answers filled from the Pitch Pack show at once, and typing elsewhere is kept.
  const [drafts, setDrafts] = useServerFields(app.answers ?? EMPTY);
  // Starts from the saved personalization, if any of its suggestions still differs from the member's answer.
  const [variant, setVariant] = useState<{ fields: { key: string; text: string }[]; what_changed: string[]; cautions: string[]; notice?: string | null } | null>(() => savedVariant && savedVariant.fields.some((x) => fields.some((f) => f.key === x.key) && x.text.trim() !== String(app.answers?.[x.key] ?? "").trim()) ? savedVariant : null);
  const [msg, setMsg] = useState<Msg>(null);
  const [confirm, setConfirm] = useState<string | null>(null);
  const [followUp, setFollowUp] = useState<{ subject: string; body: string } | null>(app.follow_up_draft ? { subject: app.follow_up_draft.split("\n\n")[0], body: app.follow_up_draft.split("\n\n").slice(1).join("\n\n") } : null);
  const [outcomeOpen, setOutcomeOpen] = useState(false);
  const [feedback, setFeedback] = useState<{ subject: string; body: string } | null>(null);
  const [note, setNote] = useState<string | null>(null);
  const [savedNote, setSavedNote] = useState<string | null>(null);
  const fmtDate = (iso: string | null) => { if (!iso) return ""; const d = new Date(iso.length === 10 ? iso + "T00:00:00Z" : iso); return Number.isNaN(d.getTime()) ? iso : d.toLocaleDateString("en-GB", { day: "numeric", month: "short", year: "numeric", timeZone: "UTC" }); };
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
  const [dateDrafts, setDateDrafts] = useServerFields(serverDates);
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
  const saveField = (key: string, text: string) => { const expected = expectedAnswer(known.current, key); return async () => { const r = await saveAnswer(app.id, key, text, expected); if (r.ok) noteSaved(known.current, key, text); return r; }; };
  const fu: FollowUpVerdict = followUpAllowed({ status: app.status, appliedAt: app.applied_at, followUpSentAt: app.follow_up_sent_at, decisionDate: app.decision_date, noEnquiries: app.no_enquiries, hasPublicForm: !!ev.form_url?.trim() });
  const sent = ["applied", "follow_up_due", "interview", "accepted", "declined", "reapply"].includes(app.status);

  function run(what: string, fn: () => Promise<{ ok: boolean; code?: string; message?: string; data?: any }>, after?: (d: any) => void) {
    setMsg(null); setSavedNote(null);
    const work = async () => { const r = await fn(); if (!r.ok) { setMsg({ code: r.code ?? "ERROR", message: r.message ?? "That didn't work.", what }); if (r.code === "MOVE_CONFLICT") router.refresh(); } else { if (AUTOSAVED.includes(what)) setSavedNote(what === "Dates" ? "Dates and notes saved" : what === "Research" ? "Research notes saved" : "Answer saved"); after?.(r.data); router.refresh(); } };
    // Autosaves fire when a field loses focus, often because a button is being pressed: they must not make the buttons busy.
    if (AUTOSAVED.includes(what)) blurSave.save(work); else start(work);
  }
  const label = (key: string) => app.answer_sources?.[key] === "user" ? "your_words" : app.answer_sources?.[key] === "ai_assisted" ? "ai_assisted" : app.answer_sources?.[key] === "llm" ? "ai_draft" : "your_words";

  return (
    <div className="flex flex-col gap-4" aria-busy={pending || undefined}>
      <Link href="/find/applications" className="inline-flex min-h-11 items-center self-start t-compact text-[var(--text-secondary)] hover:text-[var(--text)]">← Applications</Link>
      <header className="flex flex-wrap items-center justify-between gap-2">
        <div><h1 className="t-page-title">{ev.name}</h1><p className="t-compact text-[var(--text-secondary)]">{[ev.city, ev.country_code].filter(Boolean).join(", ")}{ev.theme ? ` · theme "${ev.theme}"` : ""}{ev.application_deadline ? ` · deadline ${fmtDate(ev.application_deadline)}` : ""}{ev.expired ? " · event cancelled or past" : ""}</p></div>
        <div className="flex flex-wrap items-center gap-2"><span role="status" className="t-metadata text-[var(--text-muted)]">{pending || blurSave.saving ? "Saving…" : savedNote ?? ""}</span><StatusBadge status={app.status} />{answered && <span className="t-compact tabular">Your words: {yourWords}%</span>}</div>
      </header>
      {app.stale && <div role="status" className="rounded-[var(--radius)] border border-[var(--warning-text)] bg-[var(--surface-2)] p-3 t-compact">Your idea or Prior Stages changed after this was written. Re-read the fields before sending.</div>}
      {aiOff && <div role="status" className="rounded-[var(--radius)] border border-[var(--border-strong)] bg-[var(--surface-2)] p-3 t-compact">This organizer asks for applications written without AI{ev.ai_policy_snippet ? `: "${ev.ai_policy_snippet}"` : ""}. Drafting tools are off inside this application. Scoring, the linter and the completeness check stay on.</div>}
      {msg && (gateFor(msg.code, msg.message, msg.what) ? <Gate {...gateFor(msg.code, msg.message, msg.what)!} onNotNow={() => setMsg(null)} /> : <p role="alert" className="rounded-[var(--radius)] border border-[var(--danger-text)] p-3 t-compact">{msg.message}</p>)}

      <div className="grid gap-4 lg:grid-cols-[minmax(0,1fr)_340px]">
        <div className="flex flex-col gap-4">
          {/* Step 1: research */}
          <Card className="flex flex-col gap-3">
            <div className="flex items-center justify-between"><h2 className="t-section">Step 1. Research the event</h2><span className="t-metadata text-[var(--text-muted)]">{researchDone ? "done" : "required before personalizing"}</span></div>
            <p className="t-compact text-[var(--text-secondary)]">Three short notes in your own words, from the organizer's page. {formUrl && <a className="underline" href={formUrl} target="_blank" rel="noreferrer">Open their page</a>}</p>
            {RESEARCH_QUESTIONS.map((q) => (
              <label key={q.key} className="flex flex-col gap-1 t-compact">{q.label}<span className="text-[var(--text-muted)]">{q.help}</span>
                <textarea rows={2} value={research[q.key] ?? ""} onChange={(e) => setResearch({ ...research, [q.key]: e.target.value })} onBlur={() => { if ((research[q.key] ?? "") !== (app.research_answers?.[q.key] ?? "")) run("Research", () => saveResearch(app.id, research)); }} className={input} />
                <span className="t-metadata tabular text-[var(--text-muted)]">{(research[q.key] ?? "").trim().length} / {RESEARCH_MIN} minimum</span>
              </label>
            ))}
          </Card>

          {/* Step 2: fields */}
          <Card className="flex flex-col gap-3">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <h2 className="t-section">Step 2. The organizer's fields</h2>
              <div className="flex flex-wrap gap-2">
                {hasPack ? <Button size="sm" variant="secondary" loading={pending} onClick={() => run("Pitch Pack", () => prefillFromPack(app.id))}>{aiOff ? "Fill empty fields from the parts of my Pitch Pack I wrote" : "Fill empty fields from my Pitch Pack"}</Button> : <Link href="/find/pitch" className="inline-flex h-9 items-center rounded-[var(--radius)] border border-[var(--border-strong)] px-3 t-compact">Build your Pitch Pack first (8 min)</Link>}
                {!aiOff && <Button size="sm" variant="milestone" disabled={!researchDone || !hasPack || pending || sent} loading={pending} onClick={() => run("Personalize for this event", () => personalize(app.id), (d) => setVariant(d))}>Personalize for this event{tailoredLeft !== null ? ` (${tailoredLeft} left)` : ""}</Button>}
              </div>
            </div>
            {!aiOff && sent && researchDone && hasPack && <p className="t-metadata text-[var(--text-muted)]">This application has been sent, so personalizing is closed: it would use one of your tailored applications on answers the organizer already has.</p>}
            {!aiOff && (!researchDone || !hasPack) && <p className="t-metadata text-[var(--text-muted)]">{!researchDone ? "Personalize opens once Step 1 is complete." : "Personalize opens once you have a Pitch Pack. You can still write every field yourself below."}</p>}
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
                  <textarea rows={f.key === "links" || f.key === "video_link" ? 2 : 5} value={v} onChange={(e) => setDrafts({ ...drafts, [f.key]: e.target.value })} onBlur={() => { if (v !== expectedAnswer(known.current, f.key)) run("Edit", saveField(f.key, v)); }} className={input} aria-label={f.label} placeholder={f.key === "video_link" ? "Paste an unlisted YouTube or Vimeo link if the form asks for one" : ""} />
                  <p className={`t-metadata tabular ${over ? "text-[var(--danger-text)]" : "text-[var(--text-muted)]"}`}>{f.limit ? `${n} / ${f.limit} ${f.limit_type}${over ? ", over the limit" : ""}` : `${n} characters`}</p>
                  {pv && !aiOff && pv.text.trim() !== v.trim() && (
                    <div className="mt-2 rounded-[var(--radius)] border border-[var(--accent-outline)] bg-[var(--surface)] p-2">
                      <p className="t-metadata text-[var(--ai-text)]">Personalized for {ev.name}</p>
                      <p className="t-compact whitespace-pre-wrap">{pv.text}</p>
                      <div className="mt-1 flex gap-2"><Button size="sm" onClick={() => run("Accept", async () => { const r = await acceptVariantField(app.id, f.key, pv.text); if (r.ok) noteSaved(known.current, f.key, pv.text); return r; }, () => setDrafts((d) => ({ ...d, [f.key]: pv.text })))}>Accept</Button><Button size="sm" variant="ghost" onClick={() => { setVariant((x) => x ? { ...x, fields: x.fields.filter((y) => y.key !== f.key) } : x); run("Keep mine", () => dismissVariantField(app.id, f.key)); }}>Keep mine</Button></div>
                    </div>
                  )}
                </AIDraftBlock>
              );
            })}
          </Card>

          {/* Step 3: submit assist */}
          <Card className="flex flex-col gap-3">
            <h2 className="t-section">Step 3. Submit on the organizer's form</h2>
            <p className="t-compact text-[var(--text-secondary)]">Open their form in a new tab, copy each answer across, press their submit button. Then mark it applied here. {PRODUCT_NOTE}</p>
            <div className="flex flex-wrap gap-2">
              {formUrl ? <a href={formUrl} target="_blank" rel="noreferrer" className="inline-flex h-11 items-center rounded-[var(--radius)] border border-[var(--border-strong)] px-4 t-body">Open the organizer form</a> : <span className="t-compact text-[var(--text-muted)]">No public form link on file; use the organizer's published channel.</span>}
              {fields.map((f) => (drafts[f.key] ?? "").trim() ? <CopyButton key={f.key} text={drafts[f.key]} label={`Copy ${shortLabel(f.label)}`} /> : null)}
            </div>
            {!sent && (
              <div className="flex flex-col gap-2">
                {panel.state !== "passed" && <p className="t-compact text-[var(--warning-text)]">{panel.reason} You can still mark it applied; it will not count toward your 100.</p>}
                {confirm ? <div className="flex flex-wrap items-center gap-2 t-compact"><span>{confirm}</span><Button size="sm" onClick={() => { const d = new Date(); const appliedAt = `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-${String(d.getDate()).padStart(2, "0")}`; run("Applied", () => moveStatus(app.id, "applied", { confirmed: true, appliedAt }), () => setConfirm(null)); }}>Yes, I submitted it</Button><Button size="sm" variant="ghost" onClick={() => setConfirm(null)}>Not yet</Button></div>
                  : <div><Button variant="milestone" loading={pending} onClick={() => { const d = new Date(); const appliedAt = `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-${String(d.getDate()).padStart(2, "0")}`; run("Applied", () => moveStatus(app.id, "applied", { appliedAt }), (d) => { if (d?.confirm) setConfirm(d.confirm); }); }}>Mark as applied</Button></div>}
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
                <ul className="flex flex-wrap gap-1.5">{APPLICATION_RUBRIC.map((c) => { const s = app.readiness!.scores.find((x) => x.criterion === c.n); return s ? <li key={c.n}><RubricChip criterion={c.name} level={s.level} standard={c.standard} gated={[1, 4, 8].includes(c.n)} /></li> : null; })}</ul>
                {app.readiness.organizer_eyes && <p className="t-compact text-[var(--text-secondary)]"><strong>Through an organizer's eyes:</strong> {app.readiness.organizer_eyes}</p>}
                {app.readiness.linter?.flags?.map((fl, i) => <LinterFlag key={i} flag={fl} onApplyFix={(fix) => { if (!fl.quote) return; const key = fields.find((f) => (drafts[f.key] ?? "").includes(fl.quote))?.key; if (key) { const nv = (drafts[key] ?? "").replace(fl.quote, fix); setDrafts((d) => ({ ...d, [key]: nv })); run("Edit", saveField(key, nv)); } }} />)}
                {app.readiness.rewrites?.length > 0 && !aiOff && (
                  <details className="t-compact"><summary className="cursor-pointer py-3">Suggested rewrites ({app.readiness.rewrites.length})</summary>
                    <ul className="mt-2 flex flex-col gap-2">{app.readiness.rewrites.map((rw, i) => <li key={i} className="rounded-[var(--radius)] bg-[var(--ai-bg)] p-2"><span className="t-metadata text-[var(--ai-text)]">{rw.field}</span><p className="whitespace-pre-wrap">{rw.text}</p><Button size="sm" variant="ghost" onClick={() => run("Accept", async () => { const r = await acceptVariantField(app.id, rw.field, rw.text); if (r.ok) noteSaved(known.current, rw.field, rw.text); return r; }, () => setDrafts((d) => ({ ...d, [rw.field]: rw.text })))}>Use this</Button></li>)}</ul></details>
                )}
                <details className="t-compact"><summary className="cursor-pointer py-3">Why these scores</summary><ul className="mt-1 flex flex-col gap-1">{app.readiness.scores.map((s) => <li key={s.criterion}><strong>{APPLICATION_RUBRIC[s.criterion - 1]?.name}</strong> L{s.level}: {s.reason}</li>)}</ul></details>
              </>
            ) : <p className="t-compact text-[var(--text-secondary)]">Eight criteria from the application rubric. Ready needs Level 3 on idea statement, why you and compliance.</p>}
            <Button size="sm" variant="secondary" loading={pending} disabled={!hasMemberAccess} onClick={() => run("Readiness Review", () => checkReadiness(app.id))}>Check readiness</Button>
            {!hasMemberAccess && <p className="t-metadata text-[var(--text-muted)]">The Readiness Review is a member tool.</p>}
            {!sent && app.readiness_passed && app.status !== "ready" && <Button size="sm" onClick={() => run("Ready", () => moveStatus(app.id, "ready"))}>Mark ready</Button>}
          </Card>

          <Card className="flex flex-col gap-2 t-compact">
            <h2 className="t-section">Dates</h2>
            <label>Applied on<input type="date" className={input} value={dateDrafts.applied_at ?? ""} onChange={(e) => setDateDrafts((d) => ({ ...d, applied_at: e.target.value }))} onBlur={(e) => { const v = e.target.value; if (v !== (app.applied_at ?? "")) run("Dates", () => updateDates(app.id, { appliedAt: v })); }} /></label>
            <label>Follow-up on<input type="date" className={input} value={dateDrafts.follow_up_at ?? ""} onChange={(e) => setDateDrafts((d) => ({ ...d, follow_up_at: e.target.value }))} onBlur={(e) => { const v = e.target.value; if (v !== (app.follow_up_at ?? "")) run("Dates", () => updateDates(app.id, { followUpAt: v })); }} /></label>
            <label>Organizer's decision date (if stated)<input type="date" className={input} value={dateDrafts.decision_date ?? ""} onChange={(e) => setDateDrafts((d) => ({ ...d, decision_date: e.target.value }))} onBlur={(e) => { const v = e.target.value; if (v !== (app.decision_date ?? "")) run("Dates", () => updateDates(app.id, { decisionDate: v })); }} /></label>
            <label className="flex items-center gap-2"><input type="checkbox" className="h-6 w-6" checked={noEnquiries} onChange={(e) => { const checked = e.target.checked; setNoEnquiries(checked); run("Dates", () => updateDates(app.id, { noEnquiries: checked })); }} /> Their page says not to enquire</label>
            <label>Event date<input type="date" className={input} value={dateDrafts.event_date ?? ""} onChange={(e) => setDateDrafts((d) => ({ ...d, event_date: e.target.value }))} onBlur={(e) => { const v = e.target.value; if (v !== (app.event_date ?? "")) run("Dates", () => updateDates(app.id, { eventDate: v })); }} /></label>
            <label>Notes<textarea rows={3} className={input} value={dateDrafts.notes ?? ""} onChange={(e) => setDateDrafts((d) => ({ ...d, notes: e.target.value }))} onBlur={(e) => { const v = e.target.value; if (v !== (app.notes ?? "")) run("Dates", () => updateDates(app.id, { notes: v })); }} /></label>
          </Card>

          <Card className="flex flex-col gap-2 t-compact">
            <h2 className="t-section">Follow-up</h2>
            <p className="text-[var(--text-secondary)]">{FOLLOW_UP_REASONS[fu]}</p>
            {fu === "OK" && !followUp && <Button size="sm" variant="secondary" loading={pending} onClick={() => run("Follow-up", () => draftFollowUp(app.id), (d) => setFollowUp(d))}>Draft the follow-up</Button>}
            {followUp && fu !== "ALREADY_SENT" && (
              <div className="flex flex-col gap-2">
                <p className="font-medium">{followUp.subject}</p>
                <pre className="whitespace-pre-wrap rounded-[var(--radius)] bg-[var(--surface-2)] p-2 font-[inherit]">{followUp.body}</pre>
                <div className="flex gap-2"><CopyButton compact variant="secondary" text={`${followUp.subject}\n\n${followUp.body}`} /><Button size="sm" onClick={() => run("Follow-up", () => markFollowUpSent(app.id))}>I sent it</Button></div>
                <p className="t-metadata text-[var(--text-muted)]">You send it from your own email. The app never contacts an organizer.</p>
              </div>
            )}
          </Card>

          <Card className="flex flex-col gap-2 t-compact">
            <h2 className="t-section">Outcome</h2>
            {app.outcome ? <p>{app.outcome.charAt(0).toUpperCase() + app.outcome.slice(1)}{app.outcome_at ? ` on ${fmtDate(app.outcome_at)}` : ""}{app.outcome_reason ? `: ${app.outcome_reason}` : ""}</p> : sent ? (outcomeOpen ? (
              <form className="flex flex-col gap-2" onSubmit={(e) => { e.preventDefault(); const f = new FormData(e.currentTarget); run("Outcome", () => logOutcome(app.id, String(f.get("outcome")) as any, String(f.get("date")), String(f.get("reason") ?? ""), String(f.get("eventDate") ?? "") || null, f.get("reapply") === "on", new Date().getTimezoneOffset()), (d) => { setOutcomeOpen(false); if (d?.feedbackDraft) setFeedback(d.feedbackDraft); }); }}>
                <select name="outcome" className={input} defaultValue="accepted" aria-label="Outcome"><option value="accepted">Accepted</option><option value="declined">Declined</option><option value="withdrawn">Withdrawn</option></select>
                <label>Date<input name="date" type="date" className={input} defaultValue={(() => { const today = new Date(); return `${today.getFullYear()}-${String(today.getMonth() + 1).padStart(2, "0")}-${String(today.getDate()).padStart(2, "0")}`; })()} /></label>
                <label>Event date (if accepted)<input name="eventDate" type="date" className={input} defaultValue={app.event_date ?? ""} /></label>
                <label>Reason, if they gave one<input name="reason" className={input} /></label>
                <label className="flex items-center gap-2"><input name="reapply" type="checkbox" className="h-6 w-6" defaultChecked /> Remind me to re-apply next cycle (if declined)</label>
                <div className="flex gap-2"><Button size="sm" type="submit" loading={pending}>Log outcome</Button><Button size="sm" type="button" variant="ghost" onClick={() => setOutcomeOpen(false)}>Cancel</Button></div>
              </form>
            ) : <div><Button size="sm" variant="secondary" onClick={() => setOutcomeOpen(true)}>Log an outcome</Button></div>) : <p className="text-[var(--text-secondary)]">Once sent, log accepted, declined or withdrawn here.</p>}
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
            <p className="text-[var(--text-secondary)]">For organizers who ask whether AI was used. Counted from what you typed versus AI text you kept.</p>
            {note ? <pre className="whitespace-pre-wrap rounded-[var(--radius)] bg-[var(--surface-2)] p-2 font-[inherit]">{note}</pre> : <div><Button size="sm" variant="ghost" onClick={() => run("Authorship", () => authorshipNoteFor(app.id), (d) => setNote(d.note))}>Show the authorship note</Button></div>}
            <p>Export this record: <a className="underline" href={`/api/export/application/${app.id}.pdf`}>PDF</a> · <a className="underline" href={`/api/export/application/${app.id}.docx`}>DOCX</a> · <a className="underline" href={`/api/export/application/${app.id}.txt`}>text</a></p>
          </Card>
        </aside>
      </div>
    </div>
  );
}
const EMPTY: Record<string, string> = {};
const AUTOSAVED = ["Research", "Edit", "Dates"];
// "Previous speaking experience (optional)" becomes "previous speaking experience" on its copy button.
function shortLabel(label: string) { const s = label.replace(/\s*\([^)]*\)\s*/g, " ").trim().toLowerCase(); return s.length > 28 ? s.slice(0, 27).trimEnd() + "…" : s; }
const PRODUCT_NOTE = "The app never submits for you and never sends anything to an organizer.";
