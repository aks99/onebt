"use client";
import { useRef, useState, useTransition } from "react";
import { Button, Card } from "@onebigtalk/ui";
import { GuidedHint } from "@/components/ui/GuidedHint";
import { LinterNotice, MsgBanner, Notice, PageHead, inputClass, taClass, type LinterFlagItem, type Msg } from "@/components/amplify/shared";
import { savedMark } from "@/lib/ui/serverState";
import { INTERVIEW_PREP_TEXT_LIMIT, INTERVIEW_QUESTIONS, interviewPrepText, callPhase2bAi, postPhase2b, type InterviewFeedback, type InterviewPrepRow } from "@/lib/phase2b-client";

// F1.3.8 Interview & audition prep. Strictly typed, text-only practice: nothing is recorded.
export function InterviewPrep({ talkId, lockedIdea, initial }: { talkId: string; lockedIdea: string; initial: InterviewPrepRow[] }) {
  const [log, setLog] = useState<InterviewPrepRow[]>(initial);
  const [question, setQuestion] = useState(INTERVIEW_QUESTIONS[0]); const [custom, setCustom] = useState(""); const [useCustom, setUseCustom] = useState(false);
  const [answer, setAnswer] = useState(""); const [review, setReview] = useState<{ question: string; answer: string; feedback: InterviewFeedback } | null>(null);
  const revision = useRef(0);
  const [msg, setMsg] = useState<Msg>(null); const [ok, setOk] = useState<string | null>(null);
  const [lint, setLint] = useState<{ linterRan?: boolean; flags?: LinterFlagItem[] } | null>(null);
  const [pending, start] = useTransition();
  const q = useCustom ? interviewPrepText(custom) : question;
  const preparedAnswer = interviewPrepText(answer);
  const fail = (m: string, code = "ERROR") => setMsg({ code, message: m });
  const fb = review?.question === q && review.answer === preparedAnswer ? review.feedback : null;
  // The feedback last shown, or a mark of the practice log the page opened with: asking again for the same answer
  // gives fresh feedback.
  const [generation, setGeneration] = useState(() => savedMark(initial.map((row) => row.id ?? row.question)));
  const inputChanged = () => {
    revision.current++;
    setReview(null);
    setLint(null);
    setMsg(null);
    setOk(null);
  };
  const feedback = () => {
    if (!q || preparedAnswer.length < 20) return;
    const request = ++revision.current;
    const input = { question: q, answer: preparedAnswer };
    setReview(null);
    setLint(null);
    setMsg(null);
    setOk(null);
    start(async () => {
      const r = await callPhase2bAi<InterviewFeedback>("interview_feedback", talkId, { locked_idea: lockedIdea, ...input }, generation);
      if (request !== revision.current) return;
      if (!r.ok) return fail(r.message, r.code);
      if (r.generation) setGeneration(r.generation);
      setLint({ linterRan: r.linterRan, flags: r.flags });
      if (r.data) setReview({ ...input, feedback: r.data });
    });
  };
  const save = () => {
    const request = revision.current;
    const entry = { question: q, answer: preparedAnswer, feedback: fb };
    start(async () => {
      const r = await postPhase2b<InterviewPrepRow>({ kind: "interview_save", talkId, ...entry });
      if (!r.ok) return fail(r.message, r.code);
      setLog((l) => [r.data ?? entry, ...l]);
      if (request === revision.current) {
        setAnswer("");
        setReview(null);
      }
      setMsg(null);
      setOk("Saved to your practice log.");
    });
  };
  const del = (row: InterviewPrepRow) => window.confirm("Delete this practice answer and its feedback? This cannot be undone.") && start(async () => {
    if (row.id) { const r = await postPhase2b({ kind: "interview_delete", talkId, id: row.id }); if (!r.ok) return fail(r.message, r.code); }
    setLog((l) => l.filter((x) => x !== row));
  });
  return (
    <div className="flex flex-col gap-4" aria-busy={pending || undefined}>
      <PageHead title="Interview prep">Practice the questions organizers ask, in writing.</PageHead>
      <GuidedHint title="Text-only practice" compliance>This is typed practice only. Nothing is recorded: no camera, microphone, audio or video. Answer in your own words and we will give written feedback. It does not predict or guarantee any organizer's decision.</GuidedHint>
      <GuidedHint title="How it works">Choose a question or write your own, type a 100 to 200 word answer, and get feedback on strength, what to tighten, the likely follow-up and a readiness score from 1 to 5.</GuidedHint>
      <Card className="flex flex-col gap-3">
        <label className="flex flex-col gap-1 t-compact">Organizer question
          <select className={inputClass} value={useCustom ? "__custom" : question} onChange={(e) => { inputChanged(); if (e.target.value === "__custom") setUseCustom(true); else { setUseCustom(false); setQuestion(e.target.value); } }}>
            {INTERVIEW_QUESTIONS.map((x) => <option key={x} value={x}>{x}</option>)}<option value="__custom">Write my own question…</option>
          </select>
        </label>
        {useCustom && <label className="flex flex-col gap-1 t-compact">Your question<input className={inputClass} value={custom} maxLength={INTERVIEW_PREP_TEXT_LIMIT} onChange={(e) => { inputChanged(); setCustom(e.target.value); }} /></label>}
        <label className="flex flex-col gap-1 t-compact">Your typed answer<textarea className={taClass} rows={7} value={answer} maxLength={INTERVIEW_PREP_TEXT_LIMIT} onChange={(e) => { inputChanged(); setAnswer(e.target.value); }} /></label>
        <div className="flex flex-wrap gap-2">
          <Button loading={pending} loadingLabel="Reviewing" disabled={!q || preparedAnswer.length < 20} onClick={feedback}>Get feedback from our system</Button>
          <Button variant="secondary" disabled={!q || !preparedAnswer || pending} onClick={save}>Save to log</Button>
        </div>
      </Card>
      <MsgBanner msg={msg} what="Interview feedback" onClear={() => setMsg(null)} /><Notice text={ok} />
      {lint && <LinterNotice linterRan={lint.linterRan} flags={lint.flags} />}
      {fb && <FeedbackCard fb={fb} />}
      <section className="flex flex-col gap-2">
        <h2 className="t-section">Practice log</h2>
        {log.length === 0 ? <p className="t-compact text-[var(--text-secondary)]">Nothing saved yet. Answer one question above and press Save to log.</p> : (
          <ul className="flex flex-col gap-2">{log.map((row, i) => (
            <li key={row.id ?? i}><Card className="flex flex-col gap-2">
              <p className="t-body font-medium">{row.question}</p><p className="t-compact whitespace-pre-wrap text-[var(--text-secondary)]">{row.answer}</p>
              {hasFeedback(row.feedback) ? <FeedbackCard fb={row.feedback} compact /> : <p className="t-metadata text-[var(--text-muted)]">Saved without feedback from our system.</p>}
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
