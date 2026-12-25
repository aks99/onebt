"use client";
import Link from "next/link";
import { useEffect, useMemo, useRef, useState, useTransition } from "react";
import { useRouter } from "next/navigation";
import { Button, Card, PracticeTimer, cx } from "@onebigtalk/ui";
import { Gate, gateFor } from "@/components/Gate";
import { onRadioGroupKeyDown, radioTabIndex } from "@/lib/ui/radiogroup";
import { useModalDialog } from "@/components/ui/useModalDialog";
import { ErrorNote } from "@/components/ui/ErrorNote";
import { StepFooter } from "@/components/ui/StepFooter";
import { WhatToDo } from "@/components/ui/WhatToDo";
import { SelectedMark, optionCardClass } from "@/components/ui/optionCard";
import { saveRun, setTargetWpm } from "@/app/(app)/deliver/actions";
import { MIN_RUN_THROUGH_SECONDS, TOO_SHORT_RUN_NOTE, checkpoints, cumulative, isRunThrough, runPace, runPaceNote, runVerdict, type Beat } from "@/lib/deliver/rules";
import { formatClock, paceLine, type ScriptDoc } from "@/lib/write/rules";

// S5.3 Practice timer: count-up to learn the real length, count-down to the slot with 6-minute checkpoints and the
// ending points, the beat the speaker should be on, space to pause, Esc to leave. Finish saves the duration to
// timed_runs; after three runs the measured pace replaces the 150 wpm assumption. No recording of any kind.

// P2-L7: started_at is a real moment. The server renders the UTC date (the same text the browser renders first, so
// nothing mismatches), and after mount the date is shown in the member's own time zone.
export function RunDate({ iso }: { iso: string }) {
  const [zone, setZone] = useState<string | undefined>(undefined);
  useEffect(() => { try { setZone(Intl.DateTimeFormat().resolvedOptions().timeZone); } catch { /* stays UTC */ } }, []);
  return <span className="w-28 text-[var(--text-muted)]">{new Date(iso).toLocaleDateString("en-US", { month: "short", day: "numeric", ...(zone ? { timeZone: zone } : { timeZone: "UTC" }) })}</span>;
}

export interface RunRow { id: string; started_at: string; duration_s: number; beat_reached: number | null; word_count: number | null; wpm: number | null; under_slot: boolean }

export function TimerScreen({ talkId, beats, doc, slotMinutes, targetWpm, measuredWpm, wordCount, scriptVersionId = null, scriptVersion = null, runs, sample, hasMemberAccess = true }: { talkId: string; beats: Beat[]; doc: ScriptDoc | null; slotMinutes: number; targetWpm: number; measuredWpm: number | null; wordCount: number; scriptVersionId?: string | null; scriptVersion?: number | null; runs: RunRow[]; sample: boolean; hasMemberAccess?: boolean }) {
  const [mode, setMode] = useState<"count_up" | "count_down">(runs.length === 0 ? "count_up" : "count_down");
  const [open, setOpen] = useState(false);
  const [saved, setSaved] = useState<{ text: string; under: boolean; wpm: number | null } | null>(null);
  const [err, setErr] = useState<string | null>(null);
  // A39 A2-M18: the script version, its word count and its number are fixed when the run STARTS. A page refresh that
  // brings another version during the run must not change what the run is saved for.
  const practiced = useRef<{ id: string | null; words: number }>({ id: scriptVersionId, words: wordCount });
  // A finished run whose save failed. It stays on screen so the member can press save again; it is never dropped.
  const [unsaved, setUnsaved] = useState<{ durationSeconds: number; beatReached: number | null; id: string | null; words: number } | null>(null);
  // A save the database refused because the plan has ended: shown as the upgrade notice, not as a fault.
  const [gate, setGate] = useState<ReturnType<typeof gateFor>>(null);
  const [reduced, setReduced] = useState(false);
  const [pending, start] = useTransition();
  const router = useRouter();
  const dialogRef = useRef<HTMLDivElement>(null);
  // The "Open the timer" button as it is on screen now. The full-screen timer replaces this part of the page, so the
  // button that was clicked no longer exists when the timer closes; focus returns to the button drawn in its place.
  const openerRef = useRef<HTMLButtonElement>(null);
  useEffect(() => { try { setReduced(window.matchMedia("(prefers-reduced-motion: reduce)").matches); } catch { /* fine */ } }, []);
  // Focus goes into the timer, Tab stays inside it, the page behind is inert, and closing returns focus to the opener.
  useModalDialog(open, dialogRef, openerRef);

  const cps = useMemo(() => checkpoints(beats, doc, slotMinutes), [beats, doc, slotMinutes]);
  const timerBeats = useMemo(() => cumulative(beats).map((c) => ({ order: c.beat.order, firstWords: c.beat.first_words, startsAtSeconds: c.start })), [beats]);
  const endings = cps.filter((c) => c.kind === "ending").map((c) => c.at).slice(0, 2);
  const labels = cps.filter((c) => c.kind === "checkpoint").map((c) => ({ at: c.at, label: c.beat ? `${c.beat.order} "${c.beat.first_words} ..."` : "" }));
  const pace = paceLine(wordCount, slotMinutes, measuredWpm ?? targetWpm, measuredWpm !== null);
  const real = runs.filter((r) => isRunThrough(r.duration_s));

  const persist = (r: { durationSeconds: number; beatReached: number | null; id: string | null; words: number }) => {
    const v = runVerdict(r.durationSeconds, slotMinutes);
    start(async () => {
      const res = await saveRun(talkId, r.durationSeconds, r.beatReached, r.id);
      if (!res.ok) { setUnsaved(r); const g = gateFor(res.code, res.message, "Saved runs"); if (g) setGate(g); else setErr(res.message); return; }
      setUnsaved(null);
      // Four cases: a run of a few seconds (saved, but not a run-through), a real run whose pace cannot be
      // measured against the locked script, a normal run, and any of them for a version that was replaced meanwhile.
      const since = res.data!.note ? ` ${res.data!.note}` : "";
      if (!isRunThrough(r.durationSeconds)) setSaved({ text: `${formatClock(r.durationSeconds)} saved. A run under ${MIN_RUN_THROUGH_SECONDS} seconds is ${TOO_SHORT_RUN_NOTE}, so it does not count toward your pace or your readiness.${since}`, under: true, wpm: null });
      else if (r.words > 0 && runPace(r.words, r.durationSeconds) === null) setSaved({ text: `${v.text}. The pace of that run is outside 60 to 260 words a minute for the script you practiced, so it does not count toward your measured pace.${since}`, under: v.under, wpm: null });
      else setSaved({ text: res.data!.note ? `${v.text}.${since}` : v.text, under: v.under, wpm: res.data!.note ? null : res.data!.measured_wpm });
      router.refresh();
    });
  };

  const finish = (r: { durationSeconds: number; beatReached: number | null }) => {
    setOpen(false); setErr(null); setGate(null);
    const v = runVerdict(r.durationSeconds, slotMinutes);
    if (sample) { setSaved({ text: `${v.text}. Sample runs are not saved${hasMemberAccess ? "; your own runs will be" : ""}.`, under: v.under, wpm: null }); return; }
    persist({ ...r, id: practiced.current.id, words: practiced.current.words });
  };

  if (open) {
    return (
      <div ref={dialogRef} tabIndex={-1} className="dark fixed inset-0 z-50 flex flex-col bg-[var(--bg)] text-[var(--text)]" role="dialog" aria-modal="true" aria-label="Practice timer, full screen">
        <PracticeTimer slotSeconds={slotMinutes * 60} mode={mode} beats={timerBeats} endingPoints={endings} checkpointLabels={labels} onFinish={finish} onExit={() => setOpen(false)} reducedMotion={reduced} />
      </div>
    );
  }

  return (
    <div className="flex flex-col gap-4" aria-busy={pending || undefined}>
      <div className="flex flex-col gap-2">
        <h1 className="t-page-title">Practice timer</h1>
        <WhatToDo steps={["Choose Count-up for your first run.", "Press Open the timer, then Start, and give your talk out loud.", "Press Finish and save. Only the time is kept. Nothing is recorded."]} />
        <p className="t-compact text-[var(--text-secondary)]">{sample ? (hasMemberAccess ? "Timing the sample script. " : "Timing the sample script: timing your own script and saving runs are part of membership (see My account for the plans). ") : ""}Count-up first to learn the real length, then count-down to the slot. The timer keeps the time; you keep the words. Nothing is recorded.</p>
      </div>
      <Card className="flex flex-col gap-3">
        <div className="flex flex-wrap items-center gap-2" role="radiogroup" aria-label="Mode">
          {(() => {
            const opts = [{ value: "count_up" as const }, { value: "count_down" as const }];
            return (["count_up", "count_down"] as const).map((m) => (
              <button
                key={m}
                type="button"
                role="radio"
                aria-checked={mode === m}
                tabIndex={radioTabIndex(opts, mode, m)}
                onClick={() => setMode(m)}
                onKeyDown={(e) => onRadioGroupKeyDown(e, opts, mode, setMode)}
                className={optionCardClass(mode === m, "t-compact")}
              ><SelectedMark selected={mode === m} />{m === "count_up" ? "Count-up" : `Count-down to ${slotMinutes}:00`}</button>
            ));
          })()}
          <Button ref={openerRef} variant="milestone" onClick={() => { setSaved(null); setUnsaved(null); setErr(null); practiced.current = { id: scriptVersionId, words: wordCount }; setOpen(true); }}>Open the timer</Button>
        </div>
        <ul className="flex flex-wrap gap-x-4 gap-y-1 t-compact text-[var(--text-secondary)]">
          {cps.map((c) => <li key={`${c.kind}-${c.at}`} className="tabular">{c.kind === "slot" ? `${c.label} slot ends` : c.kind === "ending" ? `${formatClock(c.at)} ending point${c.beat ? ` after ${c.beat.order}` : ""}` : `${c.label} you should be on ${c.beat ? `${c.beat.order} "${c.beat.first_words} ..."` : "the last beat"}`}</li>)}
          {beats.length === 0 && <li>Build the beat map to see which beat you should be on at each checkpoint.</li>}
        </ul>
        {!sample && scriptVersion !== null && wordCount > 0 && <p className="t-metadata text-[var(--text-muted)]">This run is saved for version {scriptVersion} of your script, the one that is locked now. If you lock a newer version in another tab, reload this page before you start.</p>}
        <p className="t-compact">{wordCount > 0 ? pace.text : "No locked script yet, so there is no length estimate and no pace. Use count-up to time yourself speaking from notes."}</p>
        {!sample && (
          <form className="flex flex-wrap items-end gap-2 t-compact" onSubmit={(e) => { e.preventDefault(); setErr(null); const f = new FormData(e.currentTarget); start(async () => { const r = await setTargetWpm(talkId, Number(f.get("wpm"))); if (!r.ok) { const g = gateFor(r.code, r.message, "Target pace"); if (g) setGate(g); else setErr(r.message); } else { setErr(null); router.refresh(); } }); }}>
            <label className="flex flex-col t-metadata">Target pace (words a minute, 110 to 190)<input name="wpm" type="number" min={110} max={190} defaultValue={targetWpm} className="h-10 w-28 rounded-[var(--radius)] border border-[var(--input)] bg-[var(--surface)] px-2 t-body" /></label>
            <Button size="sm" type="submit" variant="secondary" loading={pending}>Save</Button>
            {measuredWpm !== null && <span className="t-metadata text-[var(--text-muted)]">Your measured pace is {measuredWpm} words a minute from your timer runs; it is what the estimates use now.</span>}
          </form>
        )}
      </Card>
      {saved && <div role="status" className={cx("rounded-[var(--radius)] border p-3 t-compact", saved.under ? "border-[var(--success-text)] bg-[var(--surface-2)]" : "border-[var(--warning-text)]")}>{saved.text}{/[.!?]$/.test(saved.text) ? "" : "."}{saved.wpm !== null ? ` Measured pace now ${saved.wpm} words a minute.` : ""}</div>}
      {gate && <Gate {...gate} onNotNow={() => setGate(null)} />}
      {err && <ErrorNote>{err}</ErrorNote>}
      {unsaved && !gate && <div className="flex flex-wrap items-center gap-2 t-compact"><span>Your {formatClock(unsaved.durationSeconds)} run is not saved yet.</span><Button size="sm" variant="secondary" loading={pending} onClick={() => { setErr(null); persist(unsaved); }}>Save this run again</Button></div>}

      {runs.length > 0 && (
        <Card className="flex flex-col gap-2">
          <h2 className="t-section">Runs</h2>
          <p className="t-metadata text-[var(--text-muted)]">{real.length === 0 ? `No full run-through yet: runs under ${MIN_RUN_THROUGH_SECONDS} seconds are listed but do not count` : real.length === 1 ? `Your last run-through is ${real[0].under_slot ? "under" : "over"} the slot` : `Your last ${Math.min(3, real.length)} run-throughs ${real.slice(0, 3).every((r) => r.under_slot) ? "are all under the slot" : "include a run over the slot"}`}. Shown as bands, never as a score.</p>
          <ol className="flex flex-col gap-1 t-compact">
            {runs.map((r) => (
              <li key={r.id} className="flex flex-wrap items-center gap-3">
                <RunDate iso={r.started_at} />
                <span className={cx("tabular font-medium", !isRunThrough(r.duration_s) ? "text-[var(--text-muted)]" : r.under_slot ? "text-[var(--success-text)]" : "text-[var(--warning-text)]")}>{formatClock(r.duration_s)}</span>
                <span className="h-2 flex-1 rounded-full bg-[var(--surface-2)]" aria-hidden="true"><span className={cx("block h-2 rounded-full", r.under_slot ? "bg-[var(--success-solid)]" : "bg-[var(--warning-text)]")} style={{ width: `${Math.min(100, (r.duration_s / (slotMinutes * 60)) * 100)}%` }} /></span>
                <span className="t-metadata text-[var(--text-muted)]">{[r.beat_reached ? `reached beat ${r.beat_reached}` : "", !isRunThrough(r.duration_s) ? TOO_SHORT_RUN_NOTE : runPaceNote(r.word_count, r.duration_s)].filter(Boolean).join(" · ")}</span>
              </li>
            ))}
          </ol>
        </Card>
      )}
      <p className="t-metadata text-[var(--text-muted)]"><Link href="/deliver/memorize" className="underline">Memorize</Link> · the prompter, run log and rehearsal plan arrive after launch.</p>
      <StepFooter back={{ href: "/deliver/memorize", label: "Memorize" }} next={{ href: "/today", label: "Back to Today", verbatim: true }} />
    </div>
  );
}
