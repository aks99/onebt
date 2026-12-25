"use client";
import { useBlurSave } from "@/components/ui/useBlurSave";
import { useEffect, useRef, useState, useTransition } from "react";
import { useRouter } from "next/navigation";
import { Button, Card, CharCountField } from "@onebigtalk/ui";
import { ErrorNote } from "@/components/ui/ErrorNote";
import { SaveStatus } from "@/components/ui/SaveStatus";
import { StepFooter } from "@/components/ui/StepFooter";
import { WhatToDo } from "@/components/ui/WhatToDo";
import { AUTOSAVE_NOTE } from "@/lib/ui/copy";
import { briefCompleteness, saveBrief, setStructure, setTalkLength } from "@/app/(app)/write/actions";
import { BRIEF_MIN, BRIEF_PROMPTS, BRIEF_RECOMMENDED, TEMPLATES, briefChars, wordBudget } from "@/lib/write/rules";
import { SLOT_RANGE, WPM_RANGE, readLengthInput } from "@/lib/write/length";
import { Gate, gateFor } from "@/components/Gate";

// What the counter line says about the last autosave. "saved" (a full save) is shown by the footer below the buttons.
const DRAFT_NOTE = "Draft saved automatically. Press Save brief when you are ready for the outline.";
const DRAFT_FAILED = "Draft not saved. Check your connection.";

export interface BriefProps { talkId: string; briefId: string | null; initial: Record<string, string>; isDraft: boolean; completeness: { answers: { key: string; present: boolean; strength: string; ask: string }[]; ready_for_outline: boolean; note: string } | null; slotMinutes: number; targetWpm: number; measuredWpm: number | null; template: string }

// S4.1 Idea Brief: six prompts (plus one optional), live counter, Save disabled under 500 characters with
// the reason shown, autosave of drafts, completeness advice that never blocks. Plus talk length and structure.
export function BriefForm(p: BriefProps) {
  const [answers, setAnswers] = useState<Record<string, string>>(p.initial);
  const [savedAt, setSavedAt] = useState<string | null>(null);
  const [msg, setMsg] = useState<{ code: string; message: string } | null>(null);
  const [pending, start] = useTransition();
  const timer = useRef<ReturnType<typeof setTimeout> | null>(null);
  const router = useRouter();
  const chars = briefChars(answers);
  const can = chars >= BRIEF_MIN;
  const strength = (k: string) => p.completeness?.answers.find((a) => a.key === k)?.strength as "thin" | "adequate" | "strong" | undefined;

  const unsaved = useRef<Record<string, string> | null>(null);
  const edited = useRef(false);   // typed since the last full save
  const saveSeq = useRef(0);
  // What is in the form now. A save that is sent after waiting (the final save waits for draft saves to finish)
  // reads this, not the text from the render in which the button was clicked (Codex audit, finding 29).
  const latest = useRef(p.initial);
  const editSeq = useRef(0);      // goes up with every keystroke; tells a save whether the form changed while it ran
  const inflightDraft = useRef<Promise<unknown> | null>(null);
  const slotRef = useRef(p.slotMinutes);
  const wpmRef = useRef(p.targetWpm);
  useEffect(() => { slotRef.current = p.slotMinutes; }, [p.slotMinutes]);
  useEffect(() => { wpmRef.current = p.targetWpm; }, [p.targetWpm]);
  const saveDraft = (next: Record<string, string>) => {
    timer.current = null;
    unsaved.current = null;
    const seq = ++saveSeq.current;
    start(async () => {
      const req = saveBrief(p.talkId, next, false);
      const tracked = req.catch(() => ({ ok: false as const }));
      inflightDraft.current = inflightDraft.current ? inflightDraft.current.then(() => tracked) : tracked;
      const r = await req;
      if (seq === saveSeq.current) setSavedAt((cur) => cur === "saved" ? cur : r.ok ? DRAFT_NOTE : DRAFT_FAILED);
    });
  };
  function onChange(key: string, v: string) {
    const next = { ...latest.current, [key]: v }; latest.current = next; editSeq.current += 1; setAnswers(next); edited.current = true; setSavedAt((cur) => (cur === "saved" ? null : cur));
    if (timer.current) clearTimeout(timer.current);
    unsaved.current = next;
    timer.current = setTimeout(() => saveDraft(next), 1500);
  }
  // Leaving a field (to tap a link, a tab or Save) saves at once, so words typed in the last second and a half
  // are not lost when the member moves on before the autosave delay runs out.
  // This save runs outside the pending state on purpose: the blur comes just before the click on "Save brief",
  // and a button that turned busy in between would swallow that click.
  const trackInflight = () => {
    let release!: () => void;
    const gate = new Promise<void>((res) => { release = res; });
    inflightDraft.current = inflightDraft.current ? inflightDraft.current.then(() => gate) : gate;
    return release;
  };
  // Waits until no draft save is on its way. The fields stay editable while this waits, so leaving a field can start
  // another draft save in the meantime: the check is repeated until nothing is left, instead of waiting for the one
  // save that was running when the button was clicked. Nothing is awaited between the last check and the caller's
  // own save, so no draft save can be sent in between.
  const drainDrafts = async () => {
    for (;;) {
      if (timer.current) { clearTimeout(timer.current); timer.current = null; }
      unsaved.current = null;
      saveSeq.current += 1;
      const waiting = inflightDraft.current;
      if (!waiting) return;
      await waiting.catch(() => undefined);
      if (inflightDraft.current === waiting) inflightDraft.current = null;
    }
  };
  function flushDraft() {
    if (!timer.current || !unsaved.current) return;
    clearTimeout(timer.current); timer.current = null;
    const next = unsaved.current; unsaved.current = null;
    const seq = ++saveSeq.current;
    const release = trackInflight();
    void saveBrief(p.talkId, next, false).then((r) => {
      if (seq === saveSeq.current) setSavedAt((cur) => cur === "saved" ? cur : r.ok ? DRAFT_NOTE : DRAFT_FAILED);
    }).finally(release);
  }
  // The full save. It is sent after every draft save, and with the text as it is at that moment: saves from one tab
  // reach the server in the order they are sent and each writes the whole brief, so a final save holding older text
  // would put it back over a newer draft save. `current` is false when the member typed again while it ran; the
  // form then still has unsaved edits, which the draft autosave picks up.
  async function saveFinalBrief() {
    await drainDrafts();
    const seq = editSeq.current;
    const r = await saveBrief(p.talkId, latest.current, true);
    return { r, current: seq === editSeq.current };
  }
  const noteFinalSaved = (current: boolean) => {
    if (current) { edited.current = false; setSavedAt("saved"); }
    else setSavedAt((cur) => (cur === "saved" ? null : cur));
  };
  useEffect(() => () => { if (timer.current) clearTimeout(timer.current); }, []);
  const budget = wordBudget(p.slotMinutes, p.measuredWpm ?? p.targetWpm);
  const [sideMsg, setSideMsg] = useState<string | null>(null);
  // Which card the last side save was for, and whether the server confirmed it: "✓ Saved" shows only after it did.
  const [sideCard, setSideCard] = useState<"length" | "structure" | null>(null);
  const [sideSaved, setSideSaved] = useState(false);
  // Talk length, pace and structure save as soon as they change; a failure is said, not swallowed.
  const blurSave = useBlurSave();
  const side = (card: "length" | "structure", fn: () => Promise<{ ok: boolean; message?: string }>, onFail?: () => void) => { setSideMsg(null); setSideSaved(false); setSideCard(card); blurSave.save(async () => { const r = await fn(); if (!r.ok) { onFail?.(); setSideMsg(r.message ?? "Could not save that. Try again."); } else { setSideSaved(true); router.refresh(); } }); };
  const sideState = (card: "length" | "structure") => sideCard !== card ? "idle" as const : blurSave.saving ? "saving" as const : sideSaved ? "saved" as const : "idle" as const;
  // P2-L4: the boxes show what was saved. An empty box goes back to the saved value, a value outside the range is
  // corrected here with a short note, and the server's answer is written back after the save.
  const [slotText, setSlotText] = useState(String(p.slotMinutes));
  const [wpmText, setWpmText] = useState(String(p.targetWpm));
  const [lengthNote, setLengthNote] = useState<string | null>(null);
  useEffect(() => { setSlotText(String(p.slotMinutes)); }, [p.slotMinutes]);
  useEffect(() => { setWpmText(String(p.targetWpm)); }, [p.targetWpm]);
  const commitLength = (which: "slot" | "wpm") => {
    const slot = which === "slot";
    const read = readLengthInput(slot ? slotText : wpmText, slot ? SLOT_RANGE : WPM_RANGE, slot ? "length" : "pace");
    const ref = slot ? slotRef : wpmRef, setText = slot ? setSlotText : setWpmText;
    setLengthNote(null);
    if (read.kind === "empty") { setText(String(ref.current)); return; }
    setText(String(read.n));
    if (read.kind === "clamped") setLengthNote(read.note);
    if (read.n === ref.current) return;
    const prev = ref.current; ref.current = read.n;
    side("length", async () => {
      const r = await setTalkLength(p.talkId, slotRef.current, wpmRef.current);
      if (r.ok && r.data) { slotRef.current = r.data.slotMinutes; wpmRef.current = r.data.targetWpm; setSlotText(String(r.data.slotMinutes)); setWpmText(String(r.data.targetWpm)); }
      return r;
    }, () => { ref.current = prev; setText(String(prev)); });
  };

  // The brief on the server is the one on screen: saved in full, and not typed in since.
  const briefSaved = !edited.current && (savedAt === "saved" || (!!p.briefId && !p.isDraft));
  return (
    <div className="flex flex-col">
    <div className="grid gap-4 lg:grid-cols-[minmax(0,1fr)_320px]">
      <div className="flex flex-col gap-4" onBlur={flushDraft}>
        <div><h1 className="t-page-title">Idea Brief</h1><p className="t-compact text-[var(--text-secondary)]">Your words first. The outline is written only from this brief, and the script only from the outline you finalize. {BRIEF_MIN} characters is the minimum; {BRIEF_RECOMMENDED[0].toLocaleString("en-US")} to {BRIEF_RECOMMENDED[1].toLocaleString("en-US")} is where good talks start.</p><p className="t-compact text-[var(--text-secondary)]">{AUTOSAVE_NOTE}</p></div>
        <WhatToDo steps={["Answer the six questions in your own words. A few sentences each is enough to start.", "Your typing is saved as you go.", "At 500 characters, press Save brief. Then you can build your outline."]} />
        {BRIEF_PROMPTS.map((q) => (
          <CharCountField key={q.key} id={`brief-${q.key}`} label={q.label} hint={q.help} value={answers[q.key] ?? ""} onChange={(v) => onChange(q.key, v)} rows={q.key === "not_claiming" ? 3 : 5} maxChars={12000} strength={strength(q.key)} />
        ))}
        {p.completeness && (
          <Card className="flex flex-col gap-1 t-compact">
            <p><strong>Completeness check:</strong> {p.completeness.note}</p>
            <ul className="list-disc pl-5">{p.completeness.answers.filter((a) => a.strength === "thin" || !a.present).map((a) => <li key={a.key}>{BRIEF_PROMPTS.find((q) => q.key === a.key)?.label}: {a.ask}</li>)}</ul>
          </Card>
        )}
        {msg && (gateFor(msg.code, msg.message, "Idea Brief") ? <Gate {...gateFor(msg.code, msg.message, "Idea Brief")!} onNotNow={() => setMsg(null)} /> : <ErrorNote>{msg.message}</ErrorNote>)}
        <div className="flex flex-wrap items-center gap-3">
          <Button disabled={!can} loading={pending} onClick={() => start(async () => { const { r, current } = await saveFinalBrief(); if (!r.ok) setMsg(r); else { noteFinalSaved(current); setMsg(null); router.refresh(); } })}>Save brief</Button>
          {p.briefId && can && <Button variant="ghost" size="sm" loading={pending} onClick={() => start(async () => {
            // An edit turns the saved brief back into a draft (often a moment before this click lands). The check
            // reads the saved brief, so save what is in the form first; the button then always does what it says.
            let id = p.briefId!;
            if (p.isDraft || edited.current) {
              const { r: s, current } = await saveFinalBrief();
              if (!s.ok) { setMsg(s); return; }
              noteFinalSaved(current); if (s.data?.briefId) id = s.data.briefId;
            }
            const r = await briefCompleteness(id); if (!r.ok) { setMsg(r); router.refresh(); } else { setMsg(null); router.refresh(); }
          })}>Check completeness</Button>}
          {/* The counter and save note come last: their text changes as a save lands, and must never push a button out from under a click. */}
          <span className={`t-compact tabular ${can ? "text-[var(--text-secondary)]" : "text-[var(--warning-text)]"}`} aria-live="polite">{chars.toLocaleString("en-US")} / {BRIEF_MIN} characters{can ? "" : `; ${BRIEF_MIN - chars} more before Save opens`}{savedAt && savedAt !== "saved" ? ` · ${savedAt}` : ""}</span>
        </div>
      </div>
      <aside className="flex flex-col gap-4">
        <Card className="flex flex-col gap-2 t-compact">
          <h2 className="t-section">Talk length and pace</h2>
          <label>Length of your talk (minutes, {SLOT_RANGE.min} to {SLOT_RANGE.max})<input type="number" inputMode="numeric" min={SLOT_RANGE.min} max={SLOT_RANGE.max} value={slotText} onChange={(e) => setSlotText(e.target.value)} className="mt-1 h-11 w-full rounded-[var(--radius)] border border-[var(--input)] bg-[var(--surface)] px-3 t-body" onBlur={() => commitLength("slot")} /></label>
          <label>Target pace (words a minute, {WPM_RANGE.min} to {WPM_RANGE.max})<input type="number" inputMode="numeric" min={WPM_RANGE.min} max={WPM_RANGE.max} value={wpmText} onChange={(e) => setWpmText(e.target.value)} className="mt-1 h-11 w-full rounded-[var(--radius)] border border-[var(--input)] bg-[var(--surface)] px-3 t-body" onBlur={() => commitLength("wpm")} /></label>
          {lengthNote && <p role="status" className="text-[var(--warning-text)]">{lengthNote}</p>}
          {sideMsg && sideCard === "length" && <ErrorNote>{sideMsg}</ErrorNote>}
          <SaveStatus state={sideState("length")} />
          <p>Words that fit your time: <strong className="tabular">{budget.low.toLocaleString("en-US")} to {budget.high.toLocaleString("en-US")}</strong>, aim for about <strong className="tabular">{budget.target.toLocaleString("en-US")}</strong> with a {Math.round(budget.bufferSeconds / 6) / 10}-minute buffer.</p>
          <p className="text-[var(--text-muted)]">{p.measuredWpm ? `Using your measured pace of ${p.measuredWpm} words a minute.` : `Assumed ${p.targetWpm} words a minute until three timed runs measure your pace.`}</p>
        </Card>
        <Card className="flex flex-col gap-2 t-compact">
          <h2 className="t-section">Structure</h2>
          <p className="text-[var(--text-secondary)]">Not sure? Leave this as it is.</p>
          {Object.entries(TEMPLATES).map(([key, t]) => (
            <label key={key} className="flex items-start gap-2"><input type="radio" name="template" className="mt-0.5 h-6 w-6" defaultChecked={p.template === key} onChange={() => side("structure", () => setStructure(p.talkId, key))} /><span><strong>{t.name}</strong>{key === "ted_four_beat" && <span className="text-[var(--text-secondary)]"> (Recommended for a first talk)</span>} <span className="text-[var(--text-muted)]">{t.sections.map((s) => s.title).join(" · ")}</span><br /><span className="text-[var(--text-secondary)]">{t.source}</span></span></label>
          ))}
          {sideMsg && sideCard === "structure" && <ErrorNote>{sideMsg}</ErrorNote>}
          <SaveStatus state={sideState("structure")} />
        </Card>
      </aside>
    </div>
    {briefSaved && <StepFooter lead="✓ Brief saved." back={{ href: "/find/applications", label: "Applications" }} next={{ href: "/write/outline", label: "build your outline" }} />}
    </div>
  );
}
