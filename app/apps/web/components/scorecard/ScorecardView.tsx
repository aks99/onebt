"use client";
import Link from "next/link";
import { useRef, useState } from "react";
import { useRouter } from "next/navigation";
import { Button, usDate } from "@onebigtalk/ui";
import { Gate, gateFor } from "@/components/Gate";
import { AiActionNote } from "@/components/ui/AiActionNote";
import { ErrorNote } from "@/components/ui/ErrorNote";
import { StepFooter } from "@/components/ui/StepFooter";
import { runScorecard } from "@/app/(app)/journey/scorecard/actions";
import { aiNote, GENERIC_ERROR } from "@/lib/ui/copy";
import { parseSavedScorecard } from "@/lib/workspace/scorecard";

// The Readiness Scorecard screen (plan 5.4). Saved rows are read tolerantly and every link comes from the rules table.

export const STANDING_LINE = "This score is a guide to your material. It does not predict any organizer's decision.";
export const UNCHANGED_LINE = "Nothing has changed since your last score.";
const methodLabel = (m: "system" | "rules") => (m === "system" ? "Scored by our system" : "Basic check");
const link = "inline-flex min-h-11 items-center rounded-[var(--radius)] border border-[var(--border-strong)] px-4 py-2 t-body hover:bg-[var(--surface-2)]";

/** Past overall scores, read only. Also what a member whose plan has ended can still read. */
export function PreviousScores({ rows }: { rows: unknown[] }) {
  const parsed = rows.map(parseSavedScorecard).filter((r): r is NonNullable<typeof r> => !!r);
  if (parsed.length === 0) return null;
  return (
    <section aria-labelledby="prev-scores" className="flex flex-col gap-2">
      <h2 id="prev-scores" className="t-section">Previous scores</h2>
      <ul className="flex flex-col gap-1 t-body">
        {parsed.map((r) => <li key={r.id} className="flex flex-wrap gap-x-3"><span>{usDate(r.createdAt)}</span><span>{r.overall} out of 100</span><span className="text-[var(--text-secondary)]">{methodLabel(r.method)}</span></li>)}
      </ul>
    </section>
  );
}

export function ScorecardView({ talkId, latest, previous }: { talkId: string; latest: unknown | null; previous: unknown[] }) {
  const router = useRouter();
  const [busy, setBusy] = useState(false);
  const [problem, setProblem] = useState<{ code: string; message: string } | null>(null);
  const [unchanged, setUnchanged] = useState(false);
  const [note, setNote] = useState<string | null>(null);
  const lock = useRef(false);
  const card = parseSavedScorecard(latest);

  async function run() {
    if (lock.current) return;
    lock.current = true; setBusy(true); setProblem(null); setUnchanged(false); setNote(null);
    try {
      const r = await runScorecard(talkId);
      if (!r.ok) setProblem({ code: r.code, message: r.message || GENERIC_ERROR });
      else { setUnchanged(!!r.data?.unchanged); setNote(r.data?.note ?? null); router.refresh(); }
    } catch { setProblem({ code: "TRY_AGAIN", message: GENERIC_ERROR }); }
    finally { lock.current = false; setBusy(false); }
  }

  const gate = problem ? gateFor(problem.code, problem.message, "Running your scorecard") : null;
  const feedback = (
    <div className="flex flex-col gap-2" aria-live="polite">
      {busy && <p role="status" className="t-compact text-[var(--text-secondary)]">Reading your saved work. This takes about a minute.</p>}
      {problem && (gate ? <Gate {...gate} onNotNow={() => setProblem(null)} /> : <ErrorNote>{problem.message}</ErrorNote>)}
      {note && <p role="status" className="t-compact rounded-[var(--radius)] border border-[var(--border)] bg-[var(--surface-2)] p-3">{note}</p>}
      {unchanged && <p role="status" className="t-compact text-[var(--text-secondary)]">{UNCHANGED_LINE}</p>}
    </div>
  );
  const runButton = (label: string, primary: boolean) => (
    <div className="flex flex-col items-start gap-2">
      <Button size="lg" variant={primary ? "primary" : "secondary"} loading={busy} loadingLabel="Scoring…" onClick={run}>{label}</Button>
      <AiActionNote>{aiNote({ keeps: "Your earlier scores are kept." })}</AiActionNote>
    </div>
  );

  return (
    <div className="flex flex-col gap-6">
      <h1 className="t-page-title">Readiness Scorecard</h1>
      {!card ? (
        <section aria-label="No scorecard yet" className="flex flex-col gap-3 rounded-[var(--radius-card)] border border-[var(--border)] bg-[var(--surface)] p-4 sm:p-6">
          <p className="t-lede">You have no scorecard yet. It reads what you have saved on eight points an organizer looks at, and tells you the three things to fix first.</p>
          {runButton("Run my scorecard", true)}
          {feedback}
        </section>
      ) : (
        <>
          <section aria-label="Your score" className="flex flex-col gap-1">
            <p className="text-[2.5rem] font-[600] leading-tight tabular" data-overall>{card.overall} out of 100</p>
            <p className="t-compact text-[var(--text-secondary)]">{usDate(card.createdAt)} · {methodLabel(card.method)}</p>
          </section>

          <section aria-labelledby="top-fixes" className="flex flex-col gap-2 rounded-[var(--radius-card)] border border-[var(--border)] bg-[var(--surface)] p-4 sm:p-6">
            <h2 id="top-fixes" className="t-section">{card.topFixes.length >= 3 ? "Top 3 Fixes" : "Top fixes"}</h2>
            {card.topFixes.length === 0 ? <p className="t-body">Nothing is left to fix in this check.</p> : (
              <ol className="flex flex-col gap-1 pl-5 t-body">
                {card.topFixes.map((f) => <li key={f.key}><Link href={f.href} className="inline-flex min-h-11 items-center underline underline-offset-2 [overflow-wrap:anywhere]">{f.title}</Link></li>)}
              </ol>
            )}
          </section>

          <section aria-labelledby="dims" className="flex flex-col gap-3">
            <h2 id="dims" className="t-section">Eight points</h2>
            <ul className="flex flex-col gap-3">
              {card.dimensions.map((d) => (
                <li key={d.key} className="flex min-w-0 flex-col gap-2 rounded-[var(--radius-card)] border border-[var(--border)] bg-[var(--surface)] p-4">
                  <div className="flex flex-wrap items-baseline justify-between gap-x-3">
                    <h3 className="t-label">{d.label}</h3>
                    <p className="t-body tabular">Score: {d.score} out of 100</p>
                  </div>
                  <div aria-hidden="true" className="h-2 w-full overflow-hidden rounded-full bg-[var(--surface-2)]"><div className="h-full bg-[var(--text-secondary)]" style={{ width: `${d.score}%` }} /></div>
                  {d.checks.length > 0 && (
                    <ul className="flex flex-col gap-1 t-compact">
                      {d.checks.map((c, i) => (
                        <li key={`${c.id}-${i}`} className="flex gap-2">
                          <span aria-hidden="true" className="w-5 shrink-0 text-center">{c.ok ? "✓" : "○"}</span>
                          <span className="min-w-0 [overflow-wrap:anywhere]"><span className="sr-only">{c.ok ? "Done: " : "Not yet: "}</span>{c.text}</span>
                        </li>
                      ))}
                    </ul>
                  )}
                  {d.reason && <p className="t-body [overflow-wrap:anywhere]">{d.reason}</p>}
                  {d.fix && <p className="t-compact text-[var(--text-secondary)] [overflow-wrap:anywhere]">{d.fix}</p>}
                  {d.score < 100 && <div><Link href={d.href} aria-label={`Fix this: ${d.label}`} className={link}>Fix this</Link></div>}
                </li>
              ))}
            </ul>
          </section>

          <PreviousScores rows={previous} />
          <section className="flex flex-col gap-2">{runButton("Run it again", false)}{feedback}</section>
        </>
      )}
      <p className="t-compact text-[var(--text-secondary)]">{STANDING_LINE}</p>
      <StepFooter back={{ href: "/journey", label: "Your journey" }} next={{ href: "/journey/plan", label: "30-Day Stage Plan" }} />
    </div>
  );
}
