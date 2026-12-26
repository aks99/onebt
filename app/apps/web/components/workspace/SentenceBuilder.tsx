"use client";
import { useEffect, useId, useRef, useState } from "react";
import { Button } from "@onebigtalk/ui";
import { ErrorNote } from "@/components/ui/ErrorNote";
import { InlineConfirm } from "@/components/ui/InlineConfirm";
import { SaveStatus, type SaveState } from "@/components/ui/SaveStatus";
import { useBlurSave } from "@/components/ui/useBlurSave";
import { useUnsavedWarning } from "@/components/ui/useUnsavedWarning";
import { fingerprint, noteSentValue } from "@/lib/ui/serverState";
import { TEMPLATES, compose, estimateSeconds, validateParts, wordCount, type SentenceTemplate } from "@/lib/workspace/sentences";
import type { FieldSource } from "@/lib/workspace/types";
import { FieldTools } from "./FieldTools";
import { ProvenancePill } from "./ProvenancePill";

// The fill-in sentence builder (plan 4.3, 5.1). The member's words are the one thing this component never loses:
//  1. a saved sentence with no blanks opens in freeform, unchanged;
//  2. switching to blanks never clears the freeform text, switching back restores it;
//  3. switching to freeform starts from the sentence the blanks make (only while the member has not written their own);
//  4. blanks and sentence are saved together every time;
//  5. a polish or an earlier version goes in only after the member's own unsaved words are saved, so they stay in Previous versions.
// A new `initial` from the parent (after a restore or a refresh) is taken only when nothing typed here is unsaved.

type Mode = "builder" | "freeform";
export interface SentenceValue { parts: Record<string, string>; sentence: string; mode: Mode; source: FieldSource }
type Parts = Record<string, string>;

const valuePrint = (key: SentenceTemplate["key"], { parts, sentence, mode, source }: SentenceValue) =>
  fingerprint({ parts: validateParts(key, parts), sentence, mode, source });

export function SentenceBuilder({ template, initial, freeformLabel, maxWords, wpm, hint, onSave, onSuggest, onPending, tools }: {
  template: SentenceTemplate; initial: SentenceValue; freeformLabel: string; maxWords?: number; wpm?: number | null; hint?: string;
  onSave: (v: SentenceValue) => Promise<{ ok: boolean; message?: string }>;
  onSuggest?: (typed: Parts) => Promise<{ ok: boolean; parts?: Parts; message?: string }>;
  onPending?: (pending: boolean) => void;   // true while what is on screen is not what is saved
  tools?: { talkId: string; fieldKey: string };
}) {
  const id = useId();
  const key = template.key;
  const spec = TEMPLATES[key];
  const freeformOnly = !!spec?.freeformOnly || template.slots.length === 0;
  const limit = maxWords ?? spec?.maxWords ?? 60;

  const start = (v: SentenceValue) => {
    const parts = validateParts(key, v.parts);
    const saved = typeof v.sentence === "string" ? v.sentence : "";
    // Rule 1: text with no blanks behind it is the member's own wording.
    const emptyTemplate = !freeformOnly && saved.trim() === compose(key, {});
    const own = freeformOnly || (!emptyTemplate && (v.mode === "freeform" || (saved.trim() !== "" && Object.keys(parts).length === 0)));
    return { parts: v.parts && typeof v.parts === "object" ? { ...v.parts } : {}, mode: (own ? "freeform" : "builder") as Mode, free: own ? saved : "", freeOwn: own && saved !== "", source: v.source };
  };
  const first = start(initial);
  const [parts, setParts] = useState<Parts>(first.parts);
  const [mode, setMode] = useState<Mode>(first.mode);
  const [free, setFree] = useState(first.free);
  const [freeOwn, setFreeOwn] = useState(first.freeOwn);   // true once the freeform text is the member's, not a copy of the blanks
  const [source, setSource] = useState<FieldSource>(first.source);
  const [freeSource, setFreeSource] = useState(first.source);
  const [dirty, setDirty] = useState(false);
  // A view switch leaves the save tied to the last edited wording.
  const editMode = useRef<Mode>(first.mode);
  const sent = useRef<Record<string, string[]>>({});
  const [state, setState] = useState<SaveState>("idle");
  const [failure, setFailure] = useState<string | null>(null);
  const [applying, setApplying] = useState(false);          // a polish or an earlier version is on its way into the box
  const [confirm, setConfirm] = useState<Parts | null>(null);   // suggestions for blanks the member already filled

  // Follow the parent's new value, but never over text that has not been saved.
  const print = valuePrint(key, initial);
  const [seen, setSeen] = useState(print);
  if (print !== seen) {
    setSeen(print);
    if (!sent.current.value?.includes(print) && !dirty && !applying && state !== "saving") {
      const next = start(initial);
      setParts(next.parts); setMode(next.mode); setFree(next.free); setFreeOwn(next.freeOwn);
      setSource(next.source); setFreeSource(next.source); setState("idle"); setFailure(null); setConfirm(null);
    }
  }

  const composedShow = compose(key, parts);
  const composedOwn = compose(key, parts, { blanks: "hide" });
  // Only the member's own words count: the tail mark of an empty sentence is not a word.
  const words = mode === "freeform" ? wordCount(free) : Object.keys(validateParts(key, parts)).length ? wordCount(composedOwn) : 0;
  const over = words > limit;
  const allFilled = template.slots.every((s) => parts[s.id]?.trim());   // a half-filled sentence is not polished

  // ----- saving -----
  // A suggestion can wait unsaved with nothing left to blur. Leaving asks first.
  useUnsavedWarning(dirty);
  const pendingNow = dirty || state === "saving";
  const tellPending = useRef(onPending);
  tellPending.current = onPending;
  useEffect(() => { tellPending.current?.(pendingNow); }, [pendingNow]);
  const blur = useBlurSave();
  const latest = useRef({ parts, free, freeOwn, freeSource, source });
  latest.current = { parts, free, freeOwn, freeSource, source };
  const flight = useRef<Promise<boolean> | null>(null), again = useRef(false), edits = useRef(0);
  const unsaved = useRef(dirty);   // read after an await, where the `dirty` of an old render is out of date
  unsaved.current = dirty;
  function payload(): SentenceValue {
    const current = latest.current;
    const clean = validateParts(key, current.parts);
    const hasParts = Object.keys(clean).length > 0;
    if (editMode.current === "freeform" || (!hasParts && current.freeOwn && current.free.trim())) {
      return { parts: clean, sentence: current.free, mode: "freeform", source: current.freeSource };
    }
    return { parts: clean, sentence: hasParts ? compose(key, clean) : "", mode: "builder", source: current.source };
  }
  /** Saves what is in the box. The answer comes once everything typed by then is saved (true) or a save failed (false). */
  function send(): Promise<boolean> {
    if (flight.current) { again.current = true; return flight.current; }
    const run = write().finally(() => { flight.current = null; });
    flight.current = run;
    return run;
  }
  async function write(): Promise<boolean> {
    const sentAt = edits.current;
    unsaved.current = false; setDirty(false); setState("saving"); setFailure(null);
    let ok = false, message: string | undefined;
    const value = payload();
    const echo = valuePrint(key, value);
    noteSentValue(sent.current, "value", echo);
    try { const r = await onSave(value); ok = !!r?.ok; message = r?.message; } catch { ok = false; }
    if (!ok) sent.current.value = sent.current.value.filter((print) => print !== echo);
    if (!ok) { unsaved.current = true; setDirty(true); setState("error"); setFailure(message ?? "Not saved. Your text is still here. Try again."); again.current = false; return false; }
    if (again.current || edits.current !== sentAt) { again.current = false; return write(); }
    setState("saved");
    return true;
  }
  const save = () => blur.save(async () => { await send(); });
  // Applying text is a press: it becomes the member's freeform sentence and is saved at once. What they typed and had not
  // saved is saved first. If that fails nothing is replaced, and the error with its retry is on screen.
  async function applyText(next: string, src: FieldSource): Promise<boolean> {
    setApplying(true);
    try {
      while (unsaved.current || flight.current) if (!(await (unsaved.current ? send() : flight.current))) return false;
      edits.current++; editMode.current = "freeform";
      setFree(next); setFreeOwn(true); setMode("freeform"); setFreeSource(src);
      latest.current = { ...latest.current, free: next, freeOwn: true, freeSource: src };
      await send();
      return true;
    } finally { setApplying(false); }
  }
  const leave = (e: React.FocusEvent<HTMLElement>) => {
    if (e.relatedTarget instanceof Node && e.currentTarget.contains(e.relatedTarget)) return;   // moving between blanks is not leaving
    if (dirty) save();
  };
  const edited = (kind: Mode, src: FieldSource = "member") => {
    edits.current++; editMode.current = kind; setDirty(true);
    if (kind === "builder") setSource(src); else setFreeSource(src);
    if (state !== "saving") setState("idle");
    setFailure(null);
  };

  // ----- editing -----
  const setBlank = (slot: string, v: string) => { setParts((p) => ({ ...p, [slot]: v })); edited("builder"); };
  const typeFree = (v: string) => { setFree(v); setFreeOwn(true); edited("freeform"); };
  function toFreeform() {
    if (!freeOwn) setFree(Object.keys(validateParts(key, parts)).length ? composedOwn : "");
    setMode("freeform");
  }
  const toBlanks = () => setMode("builder");

  // ----- suggest -----
  const [suggesting, setSuggesting] = useState(false);
  const [suggestNote, setSuggestNote] = useState<string | null>(null);
  const [suggestError, setSuggestError] = useState<string | null>(null);
  const ask = useRef(0), partsNow = useRef(parts);
  partsNow.current = parts;
  async function suggest() {
    if (!onSuggest) return;
    const mine = ++ask.current;
    setSuggesting(true); setSuggestNote(null); setSuggestError(null); setConfirm(null);
    let r: Awaited<ReturnType<NonNullable<typeof onSuggest>>>;
    try { r = await onSuggest(validateParts(key, partsNow.current)); } catch { r = { ok: false }; }
    if (mine !== ask.current) return;
    setSuggesting(false);
    if (!r.ok || !r.parts) { setSuggestError(r.message ?? "Could not suggest wording just now. Nothing was changed. Try again."); return; }
    const sug = validateParts(key, r.parts);
    const cur = partsNow.current;   // read now: the member may have typed while the answer was on its way
    const empty: Parts = {}, differing: Parts = {};
    for (const s of template.slots) { const v = sug[s.id]; if (!v) continue; if (!cur[s.id]?.trim()) empty[s.id] = v; else if (cur[s.id].trim() !== v) differing[s.id] = v; }
    const filled = Object.keys(empty).length;
    if (filled) { setParts((p) => { const n = { ...p }; for (const k of Object.keys(empty)) if (!n[k]?.trim()) n[k] = empty[k]; return n; }); edited("builder", "system"); }
    if (Object.keys(differing).length) setConfirm(differing);
    setSuggestNote(filled ? "Added to the blanks that were empty. Read it and change anything that is not you." : Object.keys(differing).length ? null : "Nothing new to add. Your blanks already match.");
  }
  function replaceTyped() {
    if (!confirm) return;
    const next = confirm;
    setParts((p) => ({ ...p, ...next })); edited("builder", "system"); setConfirm(null); setSuggestNote("Replaced with the suggestions.");
  }

  // The sentence is announced after a pause, not on every key.
  const [spoken, setSpoken] = useState(mode === "builder" ? composedShow : "");
  useEffect(() => {
    if (mode !== "builder") return;
    const t = setTimeout(() => setSpoken(composedShow), 800);
    return () => clearTimeout(t);
  }, [composedShow, mode]);

  const showSeconds = key === "party" || wpm !== undefined;
  const seconds = estimateSeconds(words, wpm);
  const countLine = (
    <p className={over ? "t-compact text-[var(--warning-text)]" : "t-compact text-[var(--text-secondary)]"}>
      <span className="tabular">{words} of {limit} words</span>
      {over && <span> That is {words - limit} over the limit. Shorten it.</span>}
      {showSeconds && <span> About {seconds} seconds out loud.</span>}
    </p>
  );
  const cue = <p className="t-compact text-[var(--text-secondary)]">Read it out loud. If it does not sound like you, change it.</p>;
  const field = "min-h-11 w-full min-w-0 rounded-[var(--radius)] border border-[var(--input)] bg-[var(--surface)] px-3 py-2 t-compact text-[var(--text)]";

  return (
    <div className="flex flex-col gap-3" onBlur={leave}>
      <div className="flex flex-wrap items-center gap-2">
        <ProvenancePill source={mode === "freeform" && freeOwn ? freeSource : source} />
        <SaveStatus state={blur.saving && state !== "error" ? "saving" : state} />
        {dirty && state === "idle" && <span className="t-compact text-[var(--text-secondary)]">Not saved yet</span>}
      </div>
      {(hint ?? spec?.hint) && <p className="t-compact text-[var(--text-secondary)]">{hint ?? spec?.hint}</p>}

      {mode === "builder" ? (
        <>
          <div className="flex flex-wrap items-center gap-x-2 gap-y-3 t-compact">
            {template.lead && <span>{template.lead}</span>}
            {template.slots.map((s) => {
              const name = `${s.before} ${s.placeholder}`.trim();
              return (
                <span key={s.id} className={`flex min-w-0 max-w-full basis-full flex-wrap items-center gap-2 sm:basis-auto sm:flex-nowrap ${s.options ? "" : "sm:grow"}`}>
                  {s.before && <span>{s.before}</span>}
                  {s.options ? (
                    <select aria-label={name} value={parts[s.id] ?? ""} onChange={(e) => setBlank(s.id, e.target.value)} className={`${field} sm:w-auto`}>
                      <option value="">Choose</option>
                      {s.options.map((o) => <option key={o} value={o}>{o}</option>)}
                    </select>
                  ) : (
                    <input type="text" aria-label={name} placeholder={s.placeholder} maxLength={s.maxChars} value={parts[s.id] ?? ""} onChange={(e) => setBlank(s.id, e.target.value)} className={`${field} sm:min-w-48 sm:flex-1`} />
                  )}
                </span>
              );
            })}
            {template.tail && <span aria-hidden="true">{template.tail}</span>}
          </div>

          <section aria-labelledby={`${id}-s`} className="paper flex flex-col gap-2 rounded-[var(--radius)] border border-[var(--border)] p-3 sm:p-4">
            <p id={`${id}-s`} className="t-label tracking-wide text-[var(--text-secondary)]">YOUR SENTENCE</p>
            <p data-sentence className="t-editor-body [overflow-wrap:anywhere]">{composedShow}</p>
            <p className="sr-only" aria-live="polite" aria-atomic="true">{spoken}</p>
            {countLine}
            {cue}
          </section>
        </>
      ) : (
        <div className="flex flex-col gap-2">
          <label htmlFor={`${id}-f`} className="t-label">{freeformLabel}</label>
          <textarea id={`${id}-f`} rows={4} value={free} onChange={(e) => typeFree(e.target.value)} className="w-full min-w-0 rounded-[var(--radius)] border border-[var(--input)] p-3 t-editor-body" />
          {countLine}
          {cue}
        </div>
      )}

      <div className="flex flex-wrap items-center gap-2">
        {!freeformOnly && (mode === "builder"
          ? <Button size="lg" variant="ghost" className="px-3" onClick={toFreeform}>Write it my own way</Button>
          : <Button size="lg" variant="ghost" className="px-3" onClick={toBlanks}>Use the blanks</Button>)}
        {onSuggest && mode === "builder" && <Button size="lg" variant="secondary" className="px-3" loading={suggesting} onClick={suggest}>Suggest wording</Button>}
      </div>
      {suggestNote && <p role="status" className="t-compact text-[var(--text-secondary)]">{suggestNote}</p>}
      {suggestError && <ErrorNote>{suggestError}</ErrorNote>}
      {confirm && <InlineConfirm question={`Our system suggested different words for ${Object.keys(confirm).length === 1 ? "a blank" : `${Object.keys(confirm).length} blanks`} you already filled. Replace what you typed?`} yes="Replace my words" no="Keep my words" onYes={replaceTyped} onNo={() => setConfirm(null)} />}

      {state === "error" && failure && (
        <div className="flex flex-col gap-2">
          <ErrorNote>{failure}</ErrorNote>
          <div><Button size="lg" variant="secondary" className="px-3" onClick={save}>Try saving again</Button></div>
        </div>
      )}

      {tools && (
        <FieldTools talkId={tools.talkId} fieldKey={tools.fieldKey} label={freeformLabel} value={mode === "freeform" ? free : allFilled ? composedOwn : ""} maxWords={limit}
          onApply={applyText} />
      )}
    </div>
  );
}
