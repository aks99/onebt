"use client";
import { useRef, useState, useTransition } from "react";
import { createSaveQueue } from "@/lib/phase2-client";
import { Button, Card } from "@onebigtalk/ui";
import { GuidedHint } from "@/components/ui/GuidedHint";
import { AiActionNote } from "@/components/ui/AiActionNote";
import { aiNote, GENERIC_ERROR } from "@/lib/ui/copy";
import { LinterNotice, MsgBanner, Notice, PageHead, inputClass, taClass, type LinterFlagItem, type Msg } from "@/components/amplify/shared";
import { savedMark } from "@/lib/ui/serverState";
import { STAGE_TYPES, STAGE_TYPE_LABELS, STEP_STATUSES, STEP_STATUS_LABELS, callPhase2bAi, newStepId, postPhase2b, type StageLadderStep, type StageType, type StepStatus } from "@/lib/phase2b-client";

// F1.5.4 Stage ladder: stepping-stone stages to build experience before applying. Suggestions, not guarantees.
export function StageLadder({ talkId, updatedAt = null, lockedIdea, priorStages, initial }: { talkId: string; updatedAt?: string | null; lockedIdea: string; priorStages: string[]; initial: StageLadderStep[] }) {
  const queue = useRef(createSaveQueue(updatedAt, (kind, id, payload) => postPhase2b({ ...payload, kind, talkId: id }))).current;
  const [steps, setSteps] = useState(initial); const [goal, setGoal] = useState("");
  const stepsRef = useRef(initial);
  const [msg, setMsg] = useState<Msg>(null); const [ok, setOk] = useState<string | null>(null); const [pending, start] = useTransition();
  const [lint, setLint] = useState<{ linterRan?: boolean; flags?: LinterFlagItem[] } | null>(null);
  const [draft, setDraft] = useState<{ title: string; stage_type: StageType }>({ title: "", stage_type: "local_talk" });
  const setStepsSync = (list: StageLadderStep[]) => { stepsRef.current = list; setSteps(list); };
  // One change at a time (Codex audit, finding 28). Every save sends the whole ladder and a failed save puts the
  // screen back to the ladder as it was before it. Two saves in flight could therefore undo each other: a late
  // failure of the first put back a ladder from before the second, which the server had already accepted. While a
  // change is being saved (or a plan generated) the step controls are disabled, and this lock ignores a click that
  // lands before the disabled state is on screen. `confirmed` is the last ladder the server is known to hold: a
  // failed save goes back to that, never to an older snapshot.
  const busy = useRef(false);
  const confirmed = useRef(initial);
  const persistNow = async (next: StageLadderStep[], done: string) => {
    setStepsSync(next);
    const r = await queue.save("stage_ladder_save", talkId, { steps: next });
    if (!r.ok) {
      setStepsSync(confirmed.current);
      setOk(null);
      setMsg({ code: r.code ?? "ERROR", message: r.message ?? GENERIC_ERROR });
      return false;
    }
    confirmed.current = next;
    setMsg(null);
    setOk(done);
    return true;
  };
  const exclusive = (work: () => Promise<void>) => {
    if (busy.current) return;
    busy.current = true;
    start(async () => { try { await work(); } finally { busy.current = false; } });
  };
  const persist = (change: (current: StageLadderStep[]) => StageLadderStep[], done: string, onSaved?: () => void) => exclusive(async () => {
    if (await persistNow(change(stepsRef.current), done)) onSaved?.();
  });
  // The last plan added, or a mark of the ladder the page opened with. It moves on once the steps are saved: if saving
  // failed, the next try gets the same steps back and is not charged again.
  const [generation, setGeneration] = useState(() => savedMark(initial.map((s) => s.id)));
  const generate = () => {
    if (busy.current) return;
    setMsg(null); setOk(null); setLint(null);
    exclusive(async () => {
      const r = await callPhase2bAi<{ steps: Omit<StageLadderStep, "id" | "status">[] }>("stage_ladder", talkId, { locked_idea: lockedIdea, prior_stages: priorStages, goal }, generation);
      if (!r.ok) return setMsg({ code: r.code ?? "ERROR", message: r.message });
      setLint({ linterRan: r.linterRan, flags: r.flags });
      const gen = (r.data?.steps ?? []).map((s) => ({ ...s, id: newStepId(), status: "suggested" as StepStatus }));
      const used = () => { if (r.generation) setGeneration(r.generation); };
      if (!gen.length) { used(); return setMsg({ code: "ERROR", message: "No steps came back. Try adding a goal." }); }
      if (await persistNow([...stepsRef.current, ...gen], "Plan generated and saved.")) used();
    });
  };
  const setStatus = (id: string, status: StepStatus) => persist((list) => list.map((s) => s.id === id ? { ...s, status } : s), "Saved.");
  const remove = (id: string) => { if (busy.current || !window.confirm("Remove this step from your ladder? This cannot be undone.")) return; persist((list) => list.filter((s) => s.id !== id), "Step removed."); };
  // The typed title stays in the box until the step is saved, so a failed save does not make the member type it again.
  // It is cleared on success only if it is still the title that was saved.
  const add = () => {
    const title = draft.title.trim(); if (!title) return;
    const step: StageLadderStep = { id: newStepId(), stage_type: draft.stage_type, title, why_it_helps: "", target_timing: "", status: "planned" };
    persist((list) => [...list, step], "Step added.", () => setDraft((d) => d.title.trim() === title ? { ...d, title: "" } : d));
  };
  return (
    <div className="flex flex-col gap-4" aria-busy={pending || undefined}>
      <PageHead title="Stage ladder">Small, friendly stages that build speaking experience on the way to a bigger one.</PageHead>
      <GuidedHint title="How it works">Draft a stepping-stone plan from your idea and what you have already done. Mark steps planned or done as you go, and add your own.</GuidedHint>
      <GuidedHint title="Reminder" compliance>A ladder builds experience. It does not guarantee acceptance by any TEDx event, and we never apply on your behalf.</GuidedHint>
      <Card className="flex flex-col gap-3">
        <p className="t-compact">Prior stages logged: <strong className="tabular">{priorStages.length}</strong>. <a href="/find/prior-stages" className="underline">Manage prior stages</a></p>
        <label className="flex flex-col gap-1 t-compact">Goal (optional)<textarea className={taClass} rows={2} value={goal} onChange={(e) => setGoal(e.target.value)} placeholder="e.g. apply to a TEDx in my city within a year" /></label>
        <div><Button loading={pending} loadingLabel="Planning" disabled={!lockedIdea} onClick={generate}>Draft a stepping-stone plan with our system</Button></div>
        <AiActionNote>{aiNote({ keeps: "Steps you already have stay, and the new ones are added." })}</AiActionNote>
        {!lockedIdea && <p className="t-metadata text-[var(--text-muted)]">Lock an idea first to draft a plan.</p>}
      </Card>
      <MsgBanner msg={msg} what="Stage ladder" onClear={() => setMsg(null)} /><Notice text={ok} />
      {lint && <LinterNotice linterRan={lint.linterRan} flags={lint.flags} />}
      {steps.length === 0 ? <Card><p className="t-body text-[var(--text-secondary)]">No steps yet. Press Draft a stepping-stone plan with our system above, or add your own below.</p></Card> : (
        <ol className="flex flex-col gap-2">{steps.map((s) => (
          <li key={s.id}><Card className="flex flex-col gap-2">
            <div className="flex flex-wrap items-start justify-between gap-2"><div><span className="t-metadata rounded bg-[var(--surface-2)] px-2 py-1">{STAGE_TYPE_LABELS[s.stage_type] ?? s.stage_type}</span><h3 className={`t-body mt-1 font-medium ${s.status === "done" ? "line-through text-[var(--text-secondary)]" : ""}`}>{s.title}</h3></div>
              {s.target_timing && <span className="t-metadata text-[var(--text-muted)]">{s.target_timing}</span>}</div>
            {s.why_it_helps && <p className="t-compact text-[var(--text-secondary)]">{s.why_it_helps}</p>}
            <div className="flex flex-wrap items-center gap-1" role="group" aria-label={`Status for ${s.title}`}>
              {STEP_STATUSES.map((st) => <Button key={st} size="sm" className="min-h-11" variant={s.status === st ? "primary" : "secondary"} aria-pressed={s.status === st} disabled={pending} onClick={() => setStatus(s.id, st)}>{STEP_STATUS_LABELS[st]}</Button>)}
              <Button size="sm" variant="ghost" className="min-h-11" aria-label={`Remove step: ${s.title}`} disabled={pending} onClick={() => remove(s.id)}>Remove</Button>
            </div>
          </Card></li>))}</ol>
      )}
      <Card className="flex flex-col gap-2">
        <h2 className="t-section">Add your own step</h2>
        <div className="flex flex-col gap-2 sm:flex-row">
          <select className={inputClass + " sm:w-48"} aria-label="Stage type" value={draft.stage_type} onChange={(e) => setDraft({ ...draft, stage_type: e.target.value as StageType })}>{STAGE_TYPES.map((t) => <option key={t} value={t}>{STAGE_TYPE_LABELS[t]}</option>)}</select>
          <input className={inputClass} aria-label="Step title" placeholder="e.g. Speak at a library evening" value={draft.title} onChange={(e) => setDraft({ ...draft, title: e.target.value })} />
          <Button variant="secondary" className="min-h-11" disabled={pending || !draft.title.trim()} onClick={add}>Add</Button>
        </div>
      </Card>
    </div>
  );
}
