"use client";
import { useEffect, useRef, useState, useTransition } from "react";
import { useRouter } from "next/navigation";
import { Button, Card, CharCountField } from "@onebigtalk/ui";
import { generateIdeas, saveInterviewAnswer } from "@/app/(app)/find/idea-lab/actions";
import { INTERVIEW_PROMPTS, interviewProgress, type Answers } from "@/lib/find/interview";
import { Gate, gateFor } from "@/components/Gate";
import { ErrorNote } from "@/components/ui/ErrorNote";
import { SaveStatus } from "@/components/ui/SaveStatus";
import { AiActionNote } from "@/components/ui/AiActionNote";
import { AUTOSAVE_NOTE } from "@/lib/ui/copy";

// S3.2 Idea Interview: eight prompts, one at a time, autosaved 1.5 s after typing stops. Partial saves resume.
export function InterviewForm({ talkId, initial }: { talkId: string; initial: Answers }) {
  const [answers, setAnswers] = useState<Answers>(initial);
  const [i, setI] = useState(() => {
    // Reopen at the first prompt that still needs work: empty, or started but under its minimum.
    const first = INTERVIEW_PROMPTS.findIndex((p) => (initial[p.key] ?? "").trim().length < p.minChars);
    return first === -1 ? INTERVIEW_PROMPTS.length - 1 : first;
  });
  const [savedAt, setSavedAt] = useState<Date | null>(null);
  const [saveError, setSaveError] = useState<string | null>(null);
  const [genError, setGenError] = useState<{ code: string; message: string } | null>(null);
  const [pending, start] = useTransition();
  const timer = useRef<ReturnType<typeof setTimeout> | null>(null);
  const generating = useRef(false);
  const router = useRouter();
  const p = INTERVIEW_PROMPTS[i];
  const value = answers[p.key] ?? "";
  const progress = interviewProgress(answers);

  function onChange(v: string) {
    setAnswers((a) => ({ ...a, [p.key]: v }));
    setSavedAt(null); setSaveError(null);
    if (timer.current) clearTimeout(timer.current);
    timer.current = setTimeout(() => { timer.current = null; save(p.key, v); }, 1500);
  }
  // Leaving the answer box (Back, a link, another tab) saves at once, so the last words typed are not lost
  // when the member moves on before the autosave delay runs out.
  function flush() { if (timer.current) { clearTimeout(timer.current); timer.current = null; save(p.key, value); } }
  async function save(key: string, v: string): Promise<boolean> {
    const r = await saveInterviewAnswer(talkId, key, v);
    // Words typed while this save was on its way are not saved yet: their own save says so when it lands.
    if (r.ok) { if (!timer.current) setSavedAt(new Date()); setSaveError(null); return true; }
    setSaveError(r.message);
    return false;
  }
  useEffect(() => () => { if (timer.current) clearTimeout(timer.current); }, []);

  function next() { flush(); setI((x) => Math.min(x + 1, INTERVIEW_PROMPTS.length - 1)); }
  function back() { setI((x) => Math.max(x - 1, 0)); }
  const ok = value.trim().length >= p.minChars;

  return (
    <Card className="flex flex-col gap-4">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <h1 className="t-title">Idea Interview</h1>
        <p className="t-compact tabular text-[var(--text-secondary)]" aria-live="polite">{progress.answered} of {progress.total} answered</p>
      </div>
      <p className="t-compact text-[var(--text-secondary)]">{AUTOSAVE_NOTE}</p>
      <ol className="flex gap-1" aria-label="Progress">
        {INTERVIEW_PROMPTS.map((q, k) => <li key={q.key} aria-current={k === i ? "step" : undefined} className={`h-1.5 flex-1 rounded-full ${(answers[q.key] ?? "").trim().length >= q.minChars ? "bg-[var(--accent-solid)]" : k === i ? "bg-[var(--text)]" : "bg-[var(--surface-2)]"}`} />)}
      </ol>
      <div onBlur={flush}><CharCountField id={`q-${p.key}`} label={`${i + 1}. ${p.question}`} hint={p.help} value={value} onChange={onChange} minChars={p.minChars} maxChars={4000} rows={7} /></div>
      <div className="flex flex-wrap items-center justify-between gap-2">
        <Button variant="ghost" onClick={back} disabled={i === 0}>Back</Button>
        {i < INTERVIEW_PROMPTS.length - 1
          ? <Button onClick={next} disabled={!ok}>Next prompt</Button>
          : <Button variant="milestone" disabled={!progress.complete || pending} loading={pending} loadingLabel="Writing your five ideas"
              onClick={() => { if (generating.current) return; generating.current = true; if (timer.current) { clearTimeout(timer.current); timer.current = null; } start(async () => { const saved = await save(p.key, value); if (!saved) { generating.current = false; return; } const r = await generateIdeas(talkId); generating.current = false; if (!r.ok) setGenError(r); else router.push("/find/idea-lab"); }); }}>
              Draft five ideas with our system</Button>}
      </div>
      {/* The save note and any save error sit below the buttons: a save often lands between pressing and releasing
          a button, and text appearing above would move the button out from under the click. */}
      <SaveStatus state={saveError ? "error" : savedAt ? "saved" : "idle"} errorText={saveError ?? undefined} />
      {i === INTERVIEW_PROMPTS.length - 1 && <AiActionNote>Takes about a minute.</AiActionNote>}
      {!ok && <p className="t-metadata text-[var(--text-muted)]">Next opens at {p.minChars} characters. Specifics make better ideas.</p>}
      {genError && (gateFor(genError.code, genError.message, "Sets of ideas") ? <Gate {...gateFor(genError.code, genError.message, "Sets of ideas")!} onNotNow={() => setGenError(null)} /> : <ErrorNote>{genError.message}</ErrorNote>)}
    </Card>
  );
}
