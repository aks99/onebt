"use client";
import { useId, useRef, useState } from "react";
import { Button, usDate } from "@onebigtalk/ui";
import { Gate, gateFor } from "@/components/Gate";
import { ErrorNote } from "@/components/ui/ErrorNote";
import { listVersions, polishField, restoreVersion } from "@/lib/workspace/field-actions";
import { GENERIC_ERROR } from "@/lib/ui/copy";
import type { FieldSource, FieldVersion } from "@/lib/workspace/types";
import { ProvenancePill } from "./ProvenancePill";

// Polish and previous versions for one box. The rule that matters: nothing is written into the box until the member
// presses "Use this" or "Put this back". The box itself belongs to the host; this only calls onApply on a press.

type Mode = "grammar" | "stronger";
type Suggestion = { text: string; changed: boolean; notes: string[]; notice: string | null; generation: string; basedOn: string };
type Problem = { code: string; message: string; what: string };
const POLISH_MIN = 20;
const tool = "px-3";   // size lg: 48px tall everywhere, where sm is 36px with a mouse

export function FieldTools({ talkId, fieldKey, label, value, maxWords, onApply, disabled = false, count }: {
  talkId: string; fieldKey: string; label: string; value: string; maxWords?: number; count?: number; disabled?: boolean;
  // False means the text was not put in the box, so a suggestion stays on screen to try again.
  onApply: (next: string, source: FieldSource) => void | boolean | Promise<void | boolean>;
}) {
  const id = useId();
  const [busy, setBusy] = useState<Mode | null>(null);
  const [sug, setSug] = useState<Suggestion | null>(null);
  const [problem, setProblem] = useState<Problem | null>(null);
  // A later request makes an earlier answer worthless, whenever it arrives.
  const seq = useRef(0);
  const onScreen = useRef<string | null>(null);   // the generation the member is looking at: a retry replaces it, so it is not charged twice

  async function polish(mode: Mode) {
    const mine = ++seq.current, text = value;
    setBusy(mode); setProblem(null);
    let r: Awaited<ReturnType<typeof polishField>>;
    try { r = await polishField({ talkId, fieldKey, text, mode, ...(maxWords ? { maxWords } : {}), ...(onScreen.current ? { replaces: onScreen.current } : {}) }); }
    catch { r = { ok: false, code: "TRY_AGAIN", message: GENERIC_ERROR }; }
    if (mine !== seq.current) return;
    setBusy(null);
    if (!r.ok) { setProblem({ code: r.code ?? "ERROR", message: r.message ?? GENERIC_ERROR, what: `Polishing ${label}` }); return; }
    const d = r.data!;
    onScreen.current = d.generation;
    setSug({ text: d.suggestion, changed: d.changed, notes: d.notes ?? [], notice: d.notice ?? null, generation: d.generation, basedOn: text });
  }
  const close = () => { seq.current++; setSug(null); setBusy(null); onScreen.current = null; };
  const stale = !!sug && sug.basedOn !== value;

  // ----- previous versions -----
  const [open, setOpen] = useState(false);
  const [versions, setVersions] = useState<FieldVersion[] | null>(null);
  const [loading, setLoading] = useState(false);
  const [loadError, setLoadError] = useState(false);
  const [restoring, setRestoring] = useState<string | null>(null);
  const [restoreProblem, setRestoreProblem] = useState<Problem | null>(null);
  const loadSeq = useRef(0);
  async function load() {
    const mine = ++loadSeq.current;
    setLoading(true); setLoadError(false);
    let r: Awaited<ReturnType<typeof listVersions>>;
    try { r = await listVersions(talkId, fieldKey); } catch { r = { ok: false, code: "TRY_AGAIN", message: GENERIC_ERROR }; }
    if (mine !== loadSeq.current) return;
    setLoading(false);
    if (r.ok && r.data) setVersions(r.data); else setLoadError(true);
  }
  // After a use or a restore the newest version has changed: reload now if the list is showing, else when it is next opened.
  const changed = () => { if (open) void load(); else { loadSeq.current++; setVersions(null); setLoading(false); } };
  function toggle() {
    const next = !open;
    setOpen(next);
    if (next && versions === null && !loading) void load();
  }
  async function use() {
    if (!sug?.changed) return;
    const kept = sug;
    close();
    const mine = seq.current;
    if ((await onApply(kept.text, "polish")) === false && mine === seq.current) { setSug(kept); onScreen.current = kept.generation; }
    changed();
  }
  async function putBack(v: FieldVersion) {
    setRestoring(v.id); setRestoreProblem(null);
    let r: Awaited<ReturnType<typeof restoreVersion>>;
    try { r = await restoreVersion(talkId, fieldKey, v.id); } catch { r = { ok: false, code: "TRY_AGAIN", message: GENERIC_ERROR }; }
    if (!r.ok || !r.data) { setRestoring(null); setRestoreProblem(r.ok ? { code: "ERROR", message: GENERIC_ERROR, what: "Putting back a version" } : { code: r.code ?? "ERROR", message: r.message ?? GENERIC_ERROR, what: "Putting back a version" }); return; }
    try { await onApply(r.data.value, r.data.source); } finally { setRestoring(null); }
    changed();
  }

  const n = versions ? versions.length : count;
  const versionsText = n === undefined ? "Previous versions" : `Previous versions (${n})`;
  // Too little to work on: the server would refuse it, so the buttons say so first. Previous versions stay open.
  const tooShort = value.trim().length < POLISH_MIN;
  const off = disabled || tooShort;   // a second press while one runs is allowed: the newer request wins
  const showProblem = (p: Problem, dismiss: () => void) => { const g = gateFor(p.code, p.message, p.what); return g ? <Gate {...g} onNotNow={dismiss} /> : <ErrorNote>{p.message}</ErrorNote>; };

  return (
    <div className="flex flex-col gap-2" data-field-tools={fieldKey}>
      <div className="flex flex-wrap items-center gap-2">
        <Button size="lg" variant="secondary" className={tool} aria-label={`Fix grammar, ${label}`} loading={busy === "grammar"} disabled={off} onClick={() => polish("grammar")}>Fix grammar</Button>
        <Button size="lg" variant="secondary" className={tool} aria-label={`Make it stronger, ${label}`} loading={busy === "stronger"} disabled={off} onClick={() => polish("stronger")}>Make it stronger</Button>
        <Button size="lg" variant="ghost" className={tool} aria-label={`${versionsText}, ${label}`} aria-expanded={open} aria-controls={`${id}-v`} disabled={disabled} onClick={toggle}>{versionsText}</Button>
      </div>
      {tooShort && !disabled && <p className="t-compact text-[var(--text-secondary)]">Write a full sentence first, then our system can polish it.</p>}

      {problem && showProblem(problem, () => setProblem(null))}

      {sug && (
        <div role="region" aria-label={`Suggestion for ${label}`} className="paper flex flex-col gap-3 rounded-[var(--radius)] border border-[var(--border)] p-3">
          {sug.changed ? (
            <>
              <p role="status" className="t-label tracking-wide text-[var(--text-secondary)]">SUGGESTION FROM OneBigTalk</p>
              {stale && <p role="status" className="t-compact text-[var(--warning-text)]">This suggestion is based on your earlier text. You have changed the box since. Using it would replace your newer words.</p>}
              <p className="t-editor-body whitespace-pre-wrap [overflow-wrap:anywhere]">{sug.text}</p>
              {sug.notice && <p role="status" className="t-compact text-[var(--text-secondary)]">{sug.notice}</p>}
              {sug.notes.length > 0 && <ul className="list-disc pl-5 t-compact text-[var(--text-secondary)]">{sug.notes.map((x, i) => <li key={i}>{x}</li>)}</ul>}
              <div className="flex flex-wrap gap-2">
                <Button size="lg" className={tool} aria-label={`${stale ? "Use this anyway" : "Use this"}, ${label}`} disabled={disabled} onClick={use}>{stale ? "Use this anyway" : "Use this"}</Button>
                <Button size="lg" variant="ghost" className={tool} aria-label={`Keep mine, ${label}`} onClick={close}>Keep mine</Button>
              </div>
            </>
          ) : (
            <>
              <p role="status" className="t-compact">Nothing to change. Our system has no better version to offer, so your text stays as it is.</p>
              {sug.notice && <p role="status" className="t-compact text-[var(--text-secondary)]">{sug.notice}</p>}
              {sug.notes.length > 0 && <ul className="list-disc pl-5 t-compact text-[var(--text-secondary)]">{sug.notes.map((x, i) => <li key={i}>{x}</li>)}</ul>}
              <div><Button size="lg" variant="ghost" className={tool} aria-label={`Close, ${label}`} onClick={close}>Close</Button></div>
            </>
          )}
        </div>
      )}

      <div id={`${id}-v`} hidden={!open} className="flex flex-col gap-2">
        {open && loading && <p role="status" className="t-compact text-[var(--text-secondary)]">Loading previous versions…</p>}
        {open && loadError && (
          <div className="flex flex-col gap-2">
            <ErrorNote>Could not load the previous versions.</ErrorNote>
            <div><Button size="lg" variant="secondary" className={tool} aria-label={`Try again, previous versions of ${label}`} onClick={() => void load()}>Try again</Button></div>
          </div>
        )}
        {open && versions && versions.length === 0 && <p className="t-compact text-[var(--text-secondary)]">No earlier versions yet. They appear here once this box has been saved.</p>}
        {restoreProblem && showProblem(restoreProblem, () => setRestoreProblem(null))}
        {open && versions && versions.length > 0 && (
          <ul className="flex flex-col gap-2">
            {versions.map((v) => (
              <li key={v.id} className="flex flex-col gap-2 rounded-[var(--radius)] border border-[var(--border)] p-3">
                <div className="flex flex-wrap items-center gap-2 t-metadata text-[var(--text-secondary)]"><span>{usDate(v.created_at)}</span><ProvenancePill source={v.source} /></div>
                <p className="t-compact whitespace-pre-wrap [overflow-wrap:anywhere]">{v.value.length > 140 ? `${v.value.slice(0, 140)}…` : v.value}</p>
                <div><Button size="lg" variant="secondary" className={tool} aria-label={`Put this back, version from ${usDate(v.created_at)}, ${label}`} loading={restoring === v.id} disabled={disabled || restoring !== null} onClick={() => putBack(v)}>Put this back</Button></div>
              </li>
            ))}
          </ul>
        )}
      </div>
    </div>
  );
}
