"use client";
import { useId, useRef, useState } from "react";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { Button, usDateShort } from "@onebigtalk/ui";
import { Gate, gateFor } from "@/components/Gate";
import { AiActionNote } from "@/components/ui/AiActionNote";
import { ErrorNote } from "@/components/ui/ErrorNote";
import { InlineConfirm } from "@/components/ui/InlineConfirm";
import { SaveStatus, type SaveState } from "@/components/ui/SaveStatus";
import { StepFooter } from "@/components/ui/StepFooter";
import { useBlurSave } from "@/components/ui/useBlurSave";
import { useServerState } from "@/components/ui/useServerState";
import { useUnsavedWarning } from "@/components/ui/useUnsavedWarning";
import { FieldTools } from "@/components/workspace/FieldTools";
import { ProvenancePill } from "@/components/workspace/ProvenancePill";
import { YourTurn } from "@/components/workspace/YourTurn";
import { saveWhereStart, startPlan, tailorPlan, toggleAction } from "@/app/(app)/journey/plan/actions";
import { countDone, countTotal, weekDates } from "@/lib/workspace/plan";
import { DIMENSION_LABELS } from "@/lib/workspace/scorecard";
import { aiNote, GENERIC_ERROR } from "@/lib/ui/copy";
import { DIMENSIONS, type DimensionKey, type FieldSource, type PlanWeek } from "@/lib/workspace/types";
import { BeforePitchChecklist } from "./BeforePitchChecklist";

export interface PlanView { id: string; starts_on: string; where_start: string; weeks: PlanWeek[]; tailored: boolean }
export interface StagePlanProps {
  talkId: string;
  plan: PlanView | null;
  planError: boolean;                                                   // the plan could not be read: no start button
  suggestion: { anchor: DimensionKey; source: "scorecard" | "workspace" } | null;   // null: it could not be worked out
  checklist: { ticks: Record<string, boolean>; runs: number } | null;   // null: it could not be read
}

const WHERE_MAX = 2000;
export const NO_SCORECARD_NOTE = "Based on what is filled in so far. Run your Readiness Scorecard for a sharper plan.";
type Problem = { code: string; message: string } | null;
const field = "min-h-11 w-full min-w-0 rounded-[var(--radius)] border border-[var(--input)] bg-[var(--surface)] px-3 py-2 t-body text-[var(--text)]";

function ProblemNote({ problem, what, onClear }: { problem: Problem; what: string; onClear: () => void }) {
  if (!problem) return null;
  const gate = gateFor(problem.code, problem.message, what);
  return gate ? <Gate {...gate} onNotNow={onClear} /> : <ErrorNote>{problem.message}</ErrorNote>;
}

export function StagePlan({ talkId, plan, planError, suggestion, checklist }: StagePlanProps) {
  return (
    <div className="flex flex-col gap-6">
      <h1 className="t-page-title">30-Day Stage Plan</h1>
      {planError ? (
        <ErrorNote>Your plan could not be read just now, so nothing is shown here. Reload the page to try again.</ErrorNote>
      ) : plan ? (
        <PlanBody key={plan.id} talkId={talkId} plan={plan} />
      ) : (
        <StartPlan talkId={talkId} suggestion={suggestion} />
      )}
      <BeforePitchChecklist talkId={talkId} state={checklist} />
      <StepFooter back={{ href: "/journey/scorecard", label: "Readiness Scorecard" }} next={{ href: "/journey/visibility", label: "Visibility Score" }} />
    </div>
  );
}

// ---------------------------------------------------------------- no plan yet

function StartPlan({ talkId, suggestion }: { talkId: string; suggestion: StagePlanProps["suggestion"] }) {
  const router = useRouter();
  const id = useId();
  const [pick, setPick] = useState<DimensionKey | null>(null);
  const [busy, setBusy] = useState(false);
  const [problem, setProblem] = useState<Problem>(null);
  const flight = useRef(false);
  const chosen = pick ?? suggestion?.anchor ?? null;

  async function start() {
    if (flight.current || !suggestion) return;
    flight.current = true; setBusy(true); setProblem(null);
    let r: Awaited<ReturnType<typeof startPlan>>;
    try { r = await startPlan(talkId, pick && pick !== suggestion.anchor ? pick : undefined); } catch { r = { ok: false, code: "TRY_AGAIN", message: GENERIC_ERROR }; }
    flight.current = false; setBusy(false);
    if (!r.ok) { setProblem({ code: r.code, message: r.message }); return; }
    router.refresh();
  }

  return (
    <section aria-label="Start your plan" className="flex flex-col gap-3 rounded-[var(--radius-card)] border border-[var(--border)] bg-[var(--surface)] p-4 sm:p-6">
      <p className="t-lede">Four weeks, three short actions a week. Each takes about 30 minutes.</p>
      <p className="t-body">Week 1 works on your first focus, week 2 on your second, week 3 on pitching and week 4 on a fresh score.</p>
      {suggestion ? (
        <>
          <p className="t-body">Suggested first focus: <strong>{DIMENSION_LABELS[suggestion.anchor]}</strong>. {suggestion.source === "scorecard" ? "It is the lowest area on your latest Readiness Scorecard." : "It is the first area with checks still open."}</p>
          {suggestion.source === "workspace" && (
            <p className="t-compact text-[var(--text-secondary)]">{NO_SCORECARD_NOTE} <Link href="/journey/scorecard" className="underline underline-offset-2">Open the Readiness Scorecard</Link></p>
          )}
          <div className="flex flex-col gap-1">
            <label htmlFor={`${id}-f`} className="t-label">Choose a different first focus</label>
            <select id={`${id}-f`} value={chosen ?? ""} onChange={(e) => setPick(e.target.value as DimensionKey)} className={`${field} sm:max-w-xs`}>
              {DIMENSIONS.map((k) => <option key={k} value={k}>{DIMENSION_LABELS[k]}</option>)}
            </select>
          </div>
          <div><Button size="lg" loading={busy} onClick={start}>Start my 30 days</Button></div>
        </>
      ) : (
        <ErrorNote>What you have filled in could not be read just now, so no focus can be suggested. Reload the page to try again.</ErrorNote>
      )}
      <ProblemNote problem={problem} what="Starting your plan" onClear={() => setProblem(null)} />
    </section>
  );
}

// ---------------------------------------------------------------- the plan

function PlanBody({ talkId, plan }: { talkId: string; plan: PlanView }) {
  const router = useRouter();
  const [inflight, setInflight] = useState(0);
  const [weeks, setWeeks] = useServerState<PlanWeek[]>(plan.weeks, plan.id, { dirty: inflight > 0 });
  const [tickError, setTickError] = useState<string | null>(null);
  const chain = useRef(new Map<string, Promise<void>>());
  const newest = useRef(new Map<string, number>());

  const done = countDone(weeks), total = countTotal(weeks);

  function tick(actionId: string, value: boolean) {
    const n = (newest.current.get(actionId) ?? 0) + 1;
    newest.current.set(actionId, n);
    setTickError(null);
    const now = new Date().toISOString();
    const set = (v: boolean) => setWeeks((ws) => ws.map((w) => ({ ...w, actions: w.actions.map((a) => (a.id === actionId ? { ...a, done: v, done_at: v ? a.done_at ?? now : null } : a)) })));
    set(value);
    setInflight((c) => c + 1);
    const run = async () => {
      let ok = false, message = GENERIC_ERROR;
      try { const r = await toggleAction(plan.id, actionId, value); ok = r.ok; if (!r.ok) message = r.message; } catch { ok = false; }
      if (!ok && newest.current.get(actionId) === n) { set(!value); setTickError(message); }
      setInflight((c) => Math.max(0, c - 1));
    };
    chain.current.set(actionId, (chain.current.get(actionId) ?? Promise.resolve()).then(run));
  }

  // ----- where I will start -----
  const whereId = useId();
  const [text, setText] = useState(plan.where_start);
  const [source, setSource] = useState<FieldSource>("member");
  const [state, setState] = useState<SaveState>("idle");
  const [whereError, setWhereError] = useState<string | null>(null);
  const savedText = useRef(plan.where_start);
  const latest = useRef({ text, source });
  latest.current = { text, source };
  const flight = useRef(false), again = useRef(false);
  const blur = useBlurSave();
  const dirty = text !== savedText.current;
  const tooLong = text.length > WHERE_MAX;
  useUnsavedWarning(dirty);

  async function send(): Promise<void> {
    if (flight.current) { again.current = true; return; }
    const { text: value, source: src } = latest.current;
    if (value === savedText.current) return;
    if (value.length > WHERE_MAX) { setState("error"); setWhereError(`This box holds ${WHERE_MAX} characters at most. Shorten it and it will save. Nothing was cut.`); return; }
    flight.current = true; setState("saving"); setWhereError(null);
    let ok = false, message = "Not saved. Your text is still here. Try again.";
    try { const r = await saveWhereStart(plan.id, value, src); ok = r.ok; if (!r.ok) message = r.message; } catch { ok = false; }
    flight.current = false;
    if (!ok) { again.current = false; setState("error"); setWhereError(message); return; }
    savedText.current = value;
    if (again.current || latest.current.text !== value) { again.current = false; await send(); return; }
    setState("saved");
  }

  // ----- tailor -----
  const [tailoring, setTailoring] = useState(false);
  const [tailored, setTailored] = useState(plan.tailored);
  const [problem, setProblem] = useState<Problem>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const tailorFlight = useRef(false);
  async function tailor() {
    if (tailorFlight.current) return;
    tailorFlight.current = true; setTailoring(true); setProblem(null); setNotice(null);
    let r: Awaited<ReturnType<typeof tailorPlan>>;
    try { r = await tailorPlan(plan.id); } catch { r = { ok: false, code: "TRY_AGAIN", message: GENERIC_ERROR }; }
    tailorFlight.current = false; setTailoring(false);
    if (!r.ok) { setProblem({ code: r.code, message: r.message }); return; }
    const d = r.data!;
    // Our system's words go in by id; the ticks on screen stay the member's.
    setWeeks((local) => {
      const mine = new Map(local.flatMap((w) => w.actions.map((a) => [a.id, a] as const)));
      return d.weeks.map((w) => ({ ...w, actions: w.actions.map((a) => { const l = mine.get(a.id); return l ? { ...a, done: l.done, done_at: l.done_at } : a; }) }));
    });
    if (!dirty && !latest.current.text.trim() && d.whereStart) { savedText.current = d.whereStart; setText(d.whereStart); setSource("system"); }
    setTailored(true); setNotice(d.notice); router.refresh();
  }

  // ----- a new 30 days -----
  const [confirm, setConfirm] = useState(false);
  const [restarting, setRestarting] = useState(false);
  const [restartProblem, setRestartProblem] = useState<Problem>(null);
  async function restart() {
    if (restarting) return;
    setRestarting(true); setRestartProblem(null);
    let r: Awaited<ReturnType<typeof startPlan>>;
    try { r = await startPlan(talkId); } catch { r = { ok: false, code: "TRY_AGAIN", message: GENERIC_ERROR }; }
    setRestarting(false);
    if (!r.ok) { setRestartProblem({ code: r.code, message: r.message }); setConfirm(false); return; }
    setConfirm(false); router.refresh();
  }

  return (
    <div className="flex flex-col gap-4">
      <YourTurn>
        <label htmlFor={whereId} className="t-label">Where I will start, and why</label>
        <textarea id={whereId} rows={4} value={text} aria-describedby={`${whereId}-c`}
          onChange={(e) => { setText(e.target.value); setSource("member"); setWhereError(null); if (state !== "saving") setState("idle"); }}
          onBlur={() => { if (dirty) blur.save(send); }}
          className="w-full min-w-0 rounded-[var(--radius)] border border-[var(--input)] p-3 t-editor-body" />
        <div className="flex flex-wrap items-center gap-x-3 gap-y-1">
          <SaveStatus state={blur.saving && state !== "error" ? "saving" : state} />
          <span id={`${whereId}-c`} className={tooLong ? "t-compact text-[var(--warning-text)]" : "t-compact text-[var(--text-secondary)]"}>{text.length} of {WHERE_MAX} characters{tooLong ? ". That is too long to save. Shorten it." : ""}</span>
        </div>
        {whereError && <ErrorNote>{whereError}</ErrorNote>}
        <FieldTools talkId={talkId} fieldKey="plan.where_start" label="Where I will start, and why" value={text}
          onApply={async (next, src) => { latest.current = { text: next, source: src }; setText(next); setSource(src); await send(); }} />
      </YourTurn>

      <p role="status" className="t-lede tabular">{done} of {total} done</p>
      {done === total && total > 0 && (
        <p className="t-body">All {total} are done. <Link href="/journey/scorecard" className="underline underline-offset-2">Run a fresh Readiness Scorecard</Link> to see what moved.</p>
      )}
      {tickError && <ErrorNote>{tickError}</ErrorNote>}

      <div className="grid gap-4 md:grid-cols-2">
        {weeks.map((w) => {
          const dates = weekDates(plan.starts_on, w.week);
          return (
            <section key={w.week} aria-labelledby={`${whereId}-w${w.week}`} className="flex min-w-0 flex-col gap-2 rounded-[var(--radius-card)] border border-[var(--border)] bg-[var(--surface)] p-4">
              <h2 id={`${whereId}-w${w.week}`} className="t-section [overflow-wrap:anywhere]">Week {w.week} · {w.focus}</h2>
              {dates && <p className="t-metadata text-[var(--text-secondary)]">{usDateShort(dates.from)} to {usDateShort(dates.to)}</p>}
              <ul className="flex flex-col">
                {w.actions.map((a) => (
                  <li key={a.id} className="flex min-h-11 flex-col gap-1 py-1.5">
                    <label className="flex min-h-11 cursor-pointer items-start gap-3">
                      <input type="checkbox" checked={a.done} onChange={(e) => tick(a.id, e.target.checked)} className="mt-0.5 h-6 w-6 shrink-0" />
                      <span className="t-body min-w-0 [overflow-wrap:anywhere]">{a.text}</span>
                    </label>
                    {a.href && <Link href={a.href} aria-label={`Open this step: ${a.text}`} className="inline-flex min-h-11 items-center self-start pl-9 t-compact underline underline-offset-2">Open this step</Link>}
                  </li>
                ))}
              </ul>
            </section>
          );
        })}
      </div>

      <div className="flex flex-col gap-2">
        <div className="flex flex-wrap items-center gap-3">
          <Button size="lg" variant="secondary" loading={tailoring} onClick={tailor}>{tailored ? "Tailor it again" : "Tailor my plan with our system"}</Button>
          {tailored && <ProvenancePill source="system" />}
        </div>
        <AiActionNote>{aiNote({ keeps: "Your ticks and your own words stay." })}</AiActionNote>
        <ProblemNote problem={problem} what="Tailoring your plan" onClear={() => setProblem(null)} />
        {notice && <p role="status" className="t-compact text-[var(--warning-text)]">{notice}</p>}
      </div>

      <div className="flex flex-col gap-2">
        {confirm ? (
          <InlineConfirm question="Start a new 30 days? This plan is kept, and a new plan from your latest scorecard takes its place." yes="Yes, start a new plan" no="Keep this plan" busy={restarting} onYes={restart} onNo={() => setConfirm(false)} />
        ) : (
          <div><Button size="lg" variant="ghost" onClick={() => setConfirm(true)}>Start a new 30 days</Button></div>
        )}
        <ProblemNote problem={restartProblem} what="Starting a new plan" onClear={() => setRestartProblem(null)} />
      </div>
    </div>
  );
}
