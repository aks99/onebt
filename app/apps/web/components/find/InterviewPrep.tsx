"use client";
import { useState, useTransition } from "react";
import { Button, Card } from "@onebigtalk/ui";
import { GuidedHint } from "@/components/ui/GuidedHint";
import { MsgBanner, Notice, PageHead, inputClass, taClass, type Msg } from "@/components/amplify/shared";
import { INTERVIEW_QUESTIONS, callPhase2bAi, postPhase2b, type InterviewFeedback, type InterviewPrepRow } from "@/lib/phase2b-client";

// F1.3.8 Interview & audition prep. Strictly typed, text-only practice: nothing is recorded.
export function InterviewPrep({ talkId, lockedIdea, initial }: { talkId: string; lockedIdea: string; initial: InterviewPrepRow[] }) {
  const [log, setLog] = useState<InterviewPrepRow[]>(initial);
  const [question, setQuestion] = useState(INTERVIEW_QUESTIONS[0]); const [custom, setCustom] = useState(""); const [useCustom, setUseCustom] = useState(false);
  const [answer, setAnswer] = useState(""); const [fb, setFb] = useState<InterviewFeedback | null>(null);
  const [msg, setMsg] = useState<Msg>(null); const [ok, setOk] = useState<string | null>(null);
  const [pending, start] = useTransition();
  const q = useCustom ? custom.trim() : question;
  const fail = (m: string, code = "ERROR") => setMsg({ code, message: m });
  const feedback = () => { setMsg(null); setOk(null); start(async () => {
    const r = await callPhase2bAi<InterviewFeedback>("interview_feedback", talkId, { locked_idea: lockedIdea, question: q, answer });
    if (!r.ok) return fail(r.message, r.code); setFb(r.data ?? null);
  }); };
  const save = () => start(async () => {
    const r = await postPhase2b<InterviewPrepRow>({ kind: "interview_save", talkId, question: q, answer, feedback: fb });
    if (!r.ok) return fail(r.message, r.code);
    setLog((l) => [{ ...(r.data ?? {}), question: q, answer, feedback: fb } as InterviewPrepRow, ...l]); setMsg(null); setOk("Saved to your practice log."); setAnswer(""); setFb(null);
  });
  const del = (row: InterviewPrepRow) => window.confirm("Delete this practice answer and its feedback? This cannot be undone.") && start(async () => {
    if (row.id) { const r = await postPhase2b({ kind: "interview_delete", talkId, id: row.id }); if (!r.ok) return fail(r.message, r.code); }
    setLog((l) => l.filter((x) => x !== row));
  });
  return (
    <div className="flex flex-col gap-4" aria-busy={pending || undefined}>
      <PageHead title="Interview & audition prep">Practice the questions organizers ask, in writing.</PageHead>
      <GuidedHint title="Text-only practice" compliance>This is typed practice only. Nothing is recorded: no camera, microphone, audio or video. Answer in your own words and we will give written feedback. It does not predict or guarantee any organizer's decision.</GuidedHint>
      <GuidedHint title="How it works">Choose a question or write your own, type a 100 to 200 word answer, and get feedback on strength, what to tighten, the likely follow-up and a readiness score from 1 to 5.</GuidedHint>
      <Card className="flex flex-col gap-3">
        <label className="flex flex-col gap-1 t-compact">Organizer question
          <select className={inputClass} value={useCustom ? "__custom" : question} onChange={(e) => { if (e.target.value === "__custom") setUseCustom(true); else { setUseCustom(false); setQuestion(e.target.value); } }}>
            {INTERVIEW_QUESTIONS.map((x) => <option key={x} value={x}>{x}</option>)}<option value="__custom">Write my own question…</option>
          </select>
        </label>
        {useCustom && <label className="flex flex-col gap-1 t-compact">Your question<input className={inputClass} value={custom} onChange={(e) => setCustom(e.target.value)} /></label>}
        <label className="flex flex-col gap-1 t-compact">Your typed answer<textarea className={taClass} rows={7} value={answer} onChange={(e) => setAnswer(e.target.value)} /></label>
        <div className="flex flex-wrap gap-2">
          <Button loading={pending} loadingLabel="Reviewing" disabled={!q || answer.trim().length < 20} onClick={feedback}>Get AI feedback</Button>
          <Button variant="secondary" disabled={!q || !answer.trim() || pending} onClick={save}>Save to log</Button>
        </div>
      </Card>
      <MsgBanner msg={msg} what="Interview feedback" onClear={() => setMsg(null)} /><Notice text={ok} />
      {fb && <FeedbackCard fb={fb} />}
      <section className="flex flex-col gap-2">
        <h2 className="t-section">Practice log</h2>
        {log.length === 0 ? <p className="t-compact text-[var(--text-secondary)]">No saved practice yet.</p> : (
          <ul className="flex flex-col gap-2">{log.map((row, i) => (
            <li key={row.id ?? i}><Card className="flex flex-col gap-2">
              <p className="t-body font-medium">{row.question}</p><p className="t-compact whitespace-pre-wrap text-[var(--text-secondary)]">{row.answer}</p>
              {hasFeedback(row.feedback) ? <FeedbackCard fb={row.feedback} compact /> : <p className="t-metadata text-[var(--text-muted)]">Saved without AI feedback.</p>}
              <div><Button size="sm" variant="ghost" className="min-h-11" onClick={() => del(row)}>Delete</Button></div>
            </Card></li>))}</ul>
        )}
      </section>
    </div>
  );
}
// An answer saved with "Save to log" has an empty feedback object; show a plain note instead of blank labels.
function hasFeedback(fb: InterviewFeedback | null | undefined): fb is InterviewFeedback {
  return !!fb && Boolean(fb.score || fb.strength || fb.tighten || fb.follow_up);
}
function FeedbackCard({ fb, compact = false }: { fb: InterviewFeedback; compact?: boolean }) {
  return (
    <Card className="flex flex-col gap-1 t-compact">
      <p className="t-label text-[var(--text-muted)]">READINESS {fb.score} / 5</p>
      <p><strong>Strength:</strong> {fb.strength}</p><p><strong>Tighten:</strong> {fb.tighten}</p><p><strong>Likely follow-up:</strong> {fb.follow_up}</p>
      {!compact && <p className="t-metadata text-[var(--text-muted)]">A practice score, not a prediction.</p>}
    </Card>
  );
}
