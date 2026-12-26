"use client";
import { useBlurSave } from "@/components/ui/useBlurSave";
import Link from "next/link";
import { useState, useTransition } from "react";
import { draftProgress } from "@/lib/write/draft";
import { editSectionText, sectionsWaiting, settleSection } from "@/lib/write/coverage";
import { useRouter } from "next/navigation";
import { Button, Card, RubricChip, cx } from "@onebigtalk/ui";
import { discardDraft, lockScript, restoreVersion, runPass, saveScriptEdit, scoreScript, setScriptDeadline, startScript, undoDraftStart, unlockScript, writeNextSection, type DraftStartUndo } from "@/app/(app)/write/actions";
import { LOCK_CRITERIA, SCRIPT_RUBRIC, coverage, cutPercent, effectiveWpm, formatClock, jargon, lockCheck, paceLine, quirks, readability, scriptWords, wordBudget, wordsIn, type OutlineDoc, type ScriptDoc, type ScriptRubric } from "@/lib/write/rules";
import { Gate, gateFor } from "@/components/Gate";
import { useUnsavedWarning } from "@/components/ui/useUnsavedWarning";
import { useOnVersionChange, useServerState } from "@/components/ui/useServerState";
import { AiActionNote } from "@/components/ui/AiActionNote";
import { AiResultNote } from "@/components/ui/AiResultNote";
import { InlineConfirm } from "@/components/ui/InlineConfirm";
import { ErrorNote } from "@/components/ui/ErrorNote";
import { StepFooter } from "@/components/ui/StepFooter";
import { WhatToDo } from "@/components/ui/WhatToDo";
import { GENERIC_ERROR, aiNote } from "@/lib/ui/copy";

export interface VersionRow { id: string; version: number; source: string; pass_key: string | null; word_count: number; est_seconds: number; post_lock: boolean; created_at: string; rubric: ScriptRubric | null }
export interface StudioProps { talkId: string; scriptId: string | null; outline: OutlineDoc | null; outlineFinal: boolean; outlineChangedAfterScript: boolean; doc: ScriptDoc | null; draft: ScriptDoc | null; versionId: string | null; versions: VersionRow[]; lockedVersionId: string | null; slotMinutes: number; targetWpm: number; measuredWpm: number | null; rubric: ScriptRubric | null; rubricStale?: boolean; deadline: string | null; hasMemberAccess: boolean; draftsLeft: number | null; passesLeft: number | null; uiMode?: "guided" | "expert"; draftId?: string | null; canDiscard?: boolean; redoAfterFailure?: boolean; draftFromEarlierOutline?: boolean }

type PassNote = { pass: string; notes: string[]; removed: string[]; changed: string[]; prevVersionId: string | null };
// What the last action wants shown: "Edits saved", what a pass changed, a notice that the content check could not
// run. `for` is the version it is about (null: the draft in progress); it is shown only while that version is on screen.
type Shown = { for: string | null; passNote?: PassNote | null; saved?: boolean; notice?: string | null };

// P2-M4: said before the press. Beats and progress belong to the locked version, so unlocking hides them.
export const UNLOCK_WARNING = "While the script is unlocked, your beat map and your practice progress are hidden. They come back if you lock this same version again. If you lock a new version, you rebuild the beat map in Memorize, and lines you did not change keep their progress. Sources and notes in Fact-check stay with claims whose words are still in the script.";

const PASSES: { key: string; label: string; hint: string }[] = [
  { key: "cut_to_time", label: "Cut to time", hint: "Removes the lowest-value content, whole beats first; never the idea, the strongest story or the ask." },
  { key: "stronger_opening", label: "Stronger opening", hint: "Five alternative first paragraphs; the strongest replaces the hook." },
  { key: "kill_the_jargon", label: "Kill the jargon", hint: "Every term a non-specialist would not know, replaced or explained." },
  { key: "add_contrast", label: "Add contrast", hint: "A what-could-be beat after each what-is." },
  { key: "sounds_like_me", label: "Sounds like me", hint: "Your rhythm from your brief and writing samples. Every fact kept." },
  { key: "sharpen_the_close", label: "Sharpen the close", hint: "The picture of the world with the idea adopted, one winnable action, a second ending point." },
  { key: "de_pitch", label: "Remove sales talk", hint: "Removes anything that reads as promotion." },
  { key: "simplify", label: "Simplify", hint: "Grade 7 to 8 reading level without losing precision." },
];

// S4.3 Script Studio: write section by section from the final outline, edit, passes with versions, rubric,
// lock, exports, and the reading-level, jargon and quirk meters. The AI drafts; the speaker owns.
export function ScriptStudio(p: StudioProps) {
  // A saved version if there is one; otherwise the draft in progress, which the server keeps section by section.
  // It follows the server, so an editing pass, a restore or another version shows without a reload.
  // The text belongs to the version on screen (ASTRA-7): another version starts from its own saved text.
  const [dirty, setDirty] = useState(false);
  // Unsaved text is not replaced by what the server sends for the same version (A2-H2).
  const [doc, setDoc] = useServerState<ScriptDoc | null>(p.doc ?? p.draft, p.versionId, { dirty });
  // Sections the member checked by hand ("I checked this section"): id -> the text they checked. A section stays settled
  // only while its text is still that text. `ticks` are the talking points ticked for a section that is being checked.
  const [settled, setSettled] = useState<Record<string, string>>({});
  const [ticks, setTicks] = useState<Record<string, string[]>>({});
  const savedDoc = p.doc ?? p.draft;
  const settledIds = doc ? doc.sections.filter((x) => settled[x.id] !== undefined && settled[x.id] === x.text).map((x) => x.id) : [];
  // True while the text on screen is a draft being written and no longer the saved version `versionId` names
  // (Codex audit, finding 12). The downloads are made from that saved version, so they wait until the two agree.
  const [drafting, setDrafting] = useState(false);
  const [writing, setWriting] = useState<string | null>(null);
  const [shown, setShown] = useState<Shown>({ for: p.versionId });
  const note = shown.for === p.versionId ? shown : null;
  const passNote = note?.passNote ?? null, savedNote = !!note?.saved, notice = note?.notice ?? null;
  const [override, setOverride] = useState("");
  const [msg, setMsg] = useState<{ code: string; message: string; what: string } | null>(null);
  const progress = draftProgress(doc);
  const unfinished = !!p.draft;
  // A partly written draft that was started from another outline version is never continued (A2-H3).
  const earlierDraft = unfinished && !!p.draftFromEarlierOutline;
  const [pending, start] = useTransition();
  const router = useRouter();
  const locked = !!p.lockedVersionId;
  useUnsavedWarning(dirty);
  // The member sees "section 2: Why it matters", never an internal id.
  const writingIndex = writing && doc ? doc.sections.findIndex((s) => s.id === writing) : -1;
  const writingStatus = writingIndex >= 0 ? `Writing section ${writingIndex + 1} of ${doc!.sections.length}${doc!.sections[writingIndex].title ? `: ${doc!.sections[writingIndex].title}` : ""}. You can keep reading.` : writing ? "Writing the next section. You can keep reading." : null;
  const writingName = writingIndex >= 0 ? `section ${writingIndex + 1}${doc!.sections[writingIndex].title ? `: ${doc!.sections[writingIndex].title}` : ""}` : writing ? "the next section" : null;
  const isLockedVersion = locked && p.lockedVersionId === p.versionId;
  const wpm = effectiveWpm(p.measuredWpm, p.targetWpm);
  const words = doc ? scriptWords(doc) : 0;
  const budget = wordBudget(p.slotMinutes, wpm);
  const pace = paceLine(words, p.slotMinutes, wpm, p.measuredWpm != null);
  const cov = p.outline && doc ? coverage(p.outline, doc) : null;
  const waitingCount = sectionsWaiting(doc);
  const text = doc ? doc.sections.map((s) => s.text).join("\n\n") : "";
  const read = text ? readability(text) : null;
  const jarg = text ? jargon(text).slice(0, 8) : [];
  const qk = text ? quirks(text) : [];
  const lock = lockCheck(p.rubric, override, p.rubricStale);
  // Guided mode groups the cards into three numbered steps; the card titles then sit one heading level below the group.
  const guided = (p.uiMode ?? "guided") === "guided";
  const CardTitle = guided ? "h3" : "h2";
  // P2-M2: "Draft again" is also offered when an earlier try left an empty slot behind (its first section failed).
  const redoDraft = !!doc && (p.outlineChangedAfterScript || !!p.redoAfterFailure);
  // A new draft uses one script draft. A draft with a section already written was counted, so continuing it is free.
  const noDrafts = p.draftsLeft === 0;
  const continuePaid = progress.written > 0;
  const startBlocked = noDrafts;
  const continueBlocked = noDrafts && !continuePaid;
  const [confirmDiscard, setConfirmDiscard] = useState(false);
  // Upstream changes say what they will hide or reset before they run. The button that asked stays on screen, so focus is not lost.
  const [ask, setAsk] = useState<"redo" | "restart" | null>(null);
  const [unlockReason, setUnlockReason] = useState<string | null>(null);

  // What belonged to the version left behind does not follow to the next one. A note stays only if it is about the
  // version now shown (the page has just moved to the version an action made).
  useOnVersionChange(p.versionId, () => { setDirty(false); setDrafting(false); setOverride(""); setSettled({}); setTicks({}); setShown((s) => (s.for === p.versionId ? s : { for: p.versionId })); });
  // A download is the saved version, never the text on screen: it is offered only when the two are the same, so not
  // with unsaved edits, not while an action is running and not while a new draft is replacing the text.
  const exportBlocked = dirty ? "Save your edits first. The file is made from the saved version."
    : drafting ? "A new draft is being written. The file is ready when the draft is complete."
    : pending ? "Wait for this step to finish. The file is made from the saved version." : null;
  const exportLink = (extension: string, label: string) => (
    <a href={exportBlocked ? undefined : `/api/export/script/${p.versionId}.${extension}`} aria-disabled={exportBlocked ? true : undefined} className={`inline-flex h-10 items-center rounded-[var(--radius)] border border-[var(--border-strong)] px-3 t-compact${exportBlocked ? " cursor-not-allowed opacity-50" : ""}`}>{label}</a>
  );
  // The deadline saves when its field loses focus; that save must not make the buttons busy, or the click that caused the blur is lost.
  const blurSave = useBlurSave();
  // An action that makes a new version returns its id and the page moves to it (ASTRA-7): the text on screen, the
  // version "Save edits" and the passes build on, and the version Score, Lock and the downloads name are then one
  // and the same. `after` says what to show when the action is done.
  const run = (what: string, fn: () => Promise<{ ok: boolean; code?: string; message?: string; data?: any }>, after?: (d: any) => Omit<Shown, "for"> | void) => {
    const quiet = what === "Deadline";   // saving the deadline says nothing and clears nothing
    setMsg(null); if (!quiet) setShown({ for: p.versionId });
    const work = async () => {
      const r = await fn();
      if (!r.ok) { setMsg({ code: r.code ?? "ERROR", message: r.message ?? GENERIC_ERROR, what }); return; }
      const made = typeof r.data?.versionId === "string" ? (r.data.versionId as string) : null;
      const said = after?.(r.data) ?? {};
      if (!quiet) setShown({ for: made ?? p.versionId, ...said, ...(typeof r.data?.notice === "string" ? { notice: r.data.notice } : {}) });
      if (made && made !== p.versionId) router.replace(`/write/script?v=${made}`); else router.refresh();
    };
    if (quiet) blurSave.save(work); else start(work);
  };

  // Section-by-section writing: each call writes one section and returns; the UI shows which one is being written.
  function writeAll(fresh = false) {
    setMsg(null); setShown({ for: p.versionId });
    start(async () => {
      let unchecked: string | null = null;
      const s = fresh ? await startScript(p.talkId, true) : await startScript(p.talkId);
      if (!s.ok) { setMsg({ code: s.code, message: s.message, what: "Script draft" }); return; }
      if (!s.data) { setMsg({ code: "ERROR", message: "Could not start.", what: "Script draft" }); return; }
      const maxIterations = Math.max(12, (p.outline?.sections.length ?? 0) + 2);
      let completed = false;
      let undo: DraftStartUndo | undefined = s.data.undo;
      for (let i = 0; i < maxIterations; i++) {
        const r = await writeNextSection(s.data.scriptId);
        if (r.ok) undo = undefined;
        if (!r.ok) {
          // P2-M2: the first section of a fresh draft failed, so the member keeps the script they had.
          if (undo) { try { await undoDraftStart(s.data.scriptId, undo); } catch { /* the page still prefers the saved version */ } }
          setMsg({ code: r.code ?? "ERROR", message: r.message ?? GENERIC_ERROR, what: "Script draft" });
          if (p.versionId) router.replace("/write/script");
          break;
        }
        // From here the text on screen is the new draft, not the saved version the page still names.
        setDoc(r.data!.doc); setDrafting(true); setWriting(r.data!.sectionId);
        // While it is being written the draft has no version id; the finished draft is a version, shown by id.
        if (r.data!.notice) unchecked = r.data!.notice;
        setShown({ for: r.data!.done ? r.data!.versionId ?? null : null, notice: unchecked });
        if (r.data!.done) {
          completed = true;
          if (r.data!.versionId) router.replace(`/write/script?v=${r.data!.versionId}`);
          else router.replace("/write/script");
          break;
        }
      }
      if (!completed) {
        setMsg((cur) => cur ?? { code: "INCOMPLETE", message: "Drafting paused before every section finished. Select Continue writing to finish the remaining sections.", what: "Script draft" });
      }
      setWriting(null); router.refresh();
    });
  }

  return (
    <div className="flex flex-col gap-4" aria-busy={pending || undefined}>
      <div className="flex flex-wrap items-end justify-between gap-2">
        <div><h1 className="t-page-title">Script Studio</h1><p className="t-compact text-[var(--text-secondary)]">Written from your finalized outline, section by section. Every talking point is covered or listed as uncovered. You own every word.</p></div>
        <div className="flex flex-col gap-1">
          <div className="flex flex-wrap gap-2">
            {!doc && <Button variant="milestone" disabled={!p.outlineFinal || !p.hasMemberAccess || startBlocked} loading={pending} loadingLabel={writingName ? `Writing ${writingName}` : "Starting"} onClick={() => writeAll()}>Draft my script with our system</Button>}
            {redoDraft && <Button variant="milestone" disabled={dirty || !p.hasMemberAccess || startBlocked} loading={pending} loadingLabel={writingName ? `Writing ${writingName}` : "Starting"} onClick={() => setAsk("redo")}>Draft again from my finalized outline</Button>}
            {unfinished && !earlierDraft && <Button variant="milestone" disabled={!p.outlineFinal || !p.hasMemberAccess || continueBlocked} loading={pending} loadingLabel={writingName ? `Writing ${writingName}` : "Continuing"} onClick={() => writeAll()}>Continue writing ({progress.written} of {progress.total} sections written)</Button>}
            {earlierDraft && <Button variant="milestone" disabled={!p.outlineFinal || !p.hasMemberAccess || startBlocked} loading={pending} loadingLabel={writingName ? `Writing ${writingName}` : "Starting"} onClick={() => setAsk("restart")}>Start again from my current outline</Button>}
            {p.canDiscard && p.scriptId && p.draftId && !confirmDiscard && <Button variant="ghost" disabled={pending} onClick={() => setConfirmDiscard(true)}>Discard this draft</Button>}
            {doc && p.versionId && !locked && !unfinished && <Button disabled={!dirty} loading={pending} onClick={() => run("Save", () => saveScriptEdit(p.scriptId!, doc, p.versionId!, settledIds), () => { setDirty(false); return { saved: true }; })}>Save edits</Button>}
            {doc && p.versionId && exportLink("pdf", "PDF")}
            {doc && p.versionId && exportLink("docx", "Word file")}
            {doc && p.versionId && exportLink("txt", "Plain text for a teleprompter")}
          </div>
          {ask === "redo" && redoDraft && !pending && <InlineConfirm question="Draft the script again? It uses one script draft. Your saved versions are kept. The new draft is a new version with no score yet, and it needs its own fact-check." yes="Yes, draft again" no="No, keep my script" onYes={() => { setAsk(null); writeAll(); }} onNo={() => setAsk(null)} />}
          {ask === "restart" && earlierDraft && !pending && <InlineConfirm question={`Start again from your current outline? The ${progress.written} of ${progress.total} sections already written in the earlier draft are set aside, and it uses one script draft. Your saved versions are kept.`} yes="Yes, start again" no="No, keep the draft" onYes={() => { setAsk(null); writeAll(true); }} onNo={() => setAsk(null)} />}
          {confirmDiscard && p.scriptId && p.draftId && <InlineConfirm busy={pending} question={p.versions.length > 0 ? "Discard this unfinished draft? Your saved versions are not touched." : `Discard this unfinished draft? ${progress.written} of ${progress.total} sections are written and nothing else is saved yet.`} yes="Discard the draft" no="Keep it" onYes={() => { setConfirmDiscard(false); run("Discard", () => discardDraft(p.scriptId!, p.draftId!)); }} onNo={() => setConfirmDiscard(false)} />}
          {((!doc || redoDraft) && startBlocked || earlierDraft && startBlocked || unfinished && !earlierDraft && continueBlocked) && p.hasMemberAccess && <p role="status" className="t-compact text-[var(--warning-text)]">You have no script drafts left this month, so a new draft cannot start. They reset on the first of next month. {p.versions.length > 0 ? "Your saved script stays as it is." : ""}</p>}
          {(!doc || redoDraft || earlierDraft) && (!unfinished || earlierDraft) && <AiActionNote>{aiNote({ minutes: "a few minutes and arrives one section at a time", uses: p.draftsLeft !== null ? { left: p.draftsLeft, one: "script draft", many: "script drafts" } : null, keeps: redoDraft || earlierDraft ? "Earlier versions are kept." : null })}</AiActionNote>}
          {doc && p.versionId && exportBlocked && <p className="t-compact text-[var(--text-secondary)]">{exportBlocked}</p>}
        </div>
      </div>
      {msg && (gateFor(msg.code, msg.message, msg.what) ? <Gate {...gateFor(msg.code, msg.message, msg.what)!} onNotNow={() => setMsg(null)} /> : <ErrorNote>{msg.message}</ErrorNote>)}
      {notice && <p role="status" className="rounded-[var(--radius)] border border-[var(--warning-text)] p-3 t-compact">{notice}</p>}
      {savedNote && !dirty && <p role="status" className="t-compact text-[var(--success-text)]">Edits saved as a new version.</p>}
      {dirty && <p role="status" className="t-compact text-[var(--warning-text)]">Unsaved edits. Save before running a pass, scoring, locking, downloading or leaving this page.</p>}
      <WhatToDo steps={["Press Draft my script with our system. It arrives one section at a time.", "Edit any section.", "Optional: try an editing pass. Each one makes a new version and keeps the old one.", "Score it, then lock it for rehearsal."]} />
      {!p.outlineFinal && <Card><p className="t-body text-[var(--text-secondary)]">"Draft my script with our system" opens once an outline is final. <Link href="/write/outline" className="underline">Open the Outline</Link>.</p></Card>}
      {!p.hasMemberAccess && p.outlineFinal && (!doc || unfinished || p.outlineChangedAfterScript) && <Gate what="Script drafts" reason="Members get 3 full drafts a month and 30 editing passes." />}
      {p.outlineChangedAfterScript && <div role="status" className="rounded-[var(--radius)] border border-[var(--warning-text)] bg-[var(--surface-2)] p-3 t-compact">The outline was finalized again after this script was written. Re-read the sections or write a fresh draft.</div>}
      {locked && <div role="status" className="rounded-[var(--radius)] border border-[var(--accent-outline)] bg-[var(--surface-2)] p-3 t-compact">Script locked{isLockedVersion ? "" : ` (version ${p.versions.find((v) => v.id === p.lockedVersionId)?.version ?? ""} is the locked one; you are viewing another)`}. This is the rehearsal baseline. Edits need an unlock and are marked post-lock.</div>}
      {earlierDraft && !pending && <div role="status" className="rounded-[var(--radius)] border border-[var(--warning-text)] bg-[var(--surface-2)] p-3 t-compact">This draft was written from an earlier outline: {progress.written} of {progress.total} sections. Your outline has changed since, so it cannot be continued. Start again from your current outline (this uses one script draft), or discard it. Your saved versions are not touched.</div>}
      {unfinished && !earlierDraft && !pending && <div role="status" className="rounded-[var(--radius)] border border-[var(--border-strong)] bg-[var(--surface-2)] p-3 t-compact">This draft is saved as it is written: {progress.written} of {progress.total} sections so far. Continue writing picks up at the next section and uses nothing more from your allowance. You can edit every section once the draft is complete.</div>}
      {writingStatus && <p role="status" className="t-compact text-[var(--ai-text)]">{writingStatus}</p>}

      {doc && (
        <div className="grid gap-4 lg:grid-cols-[minmax(0,1fr)_340px]">
          <div className="flex flex-col gap-3">
            {guided && <h2 className="t-label text-[var(--text-muted)]">Step 1: Write the draft</h2>}
            <div className={cx("flex flex-wrap items-center gap-3 rounded-[var(--radius)] border p-3 t-compact", pace.over ? "border-[var(--warning-text)]" : "border-[var(--border-subtle)]")}>
              <span className="tabular"><strong>{words.toLocaleString("en-US")}</strong> words · target {budget.target.toLocaleString("en-US")}</span>
              <span>{pace.text}</span>
              {pace.over && p.versionId && !locked && !unfinished && <Button size="sm" variant="secondary" disabled={dirty} loading={pending} onClick={() => run("Cut to time", () => runPass(p.scriptId!, "cut_to_time", p.versionId!), (d) => ({ passNote: { pass: "cut_to_time", notes: d.notes, removed: d.removed, changed: d.changed, prevVersionId: p.versionId } }))}>Cut {cutPercent(words, p.slotMinutes, wpm)}% to time</Button>}
            </div>
            {waitingCount > 0 && <p role="status" className="rounded-[var(--radius)] border border-[var(--warning-text)] p-3 t-compact">{waitingCount} section{waitingCount === 1 ? " has" : "s have"} new text, so what it covers has not been checked since the text changed. Open "Covers" under {waitingCount === 1 ? "it" : "each"} and tick what the text now covers, then press "I checked this section".</p>}
            {doc.sections.map((s, i) => {
              const os = p.outline?.sections.find((x) => x.id === s.id);
              const secWords = wordsIn(s.text);
              const waiting = s.coverage_checked === false;
              return (
                <Card key={s.id} className={cx("flex flex-col gap-2", writing === s.id && "border-[var(--ai-text)]")}>
                  <div className="flex flex-wrap items-baseline justify-between gap-2">
                    <CardTitle className="t-section">{i + 1}. {s.title}</CardTitle>
                    <span className="t-metadata tabular text-[var(--text-muted)]">{secWords} words · {formatClock(Math.round((secWords / wpm) * 60))} of {formatClock(os?.target_seconds ?? s.target_seconds)}{s.ending_point ? " · ending point" : ""}</span>
                  </div>
                  <textarea value={s.text} disabled={locked || unfinished || pending} rows={Math.max(6, Math.ceil(secWords / 14))} onChange={(e) => { setDoc(editSectionText(savedDoc, doc, s.id, e.target.value)); setDirty(true); }} className="w-full rounded-[var(--radius)] border border-[var(--input)] bg-[var(--surface)] p-3 t-editor-body disabled:opacity-80" aria-label={`Section ${i + 1} text`} placeholder={writing ? "Writing..." : "Not written yet."} />
                  {os && waiting && (
                    <details className="t-metadata text-[var(--warning-text)]" open><summary className="cursor-pointer py-3">Coverage not checked since the text changed</summary>
                      <p className="mt-1">The text of this section changed, so the points it covered before may not be in it any more. They are not counted as covered. Tick the talking points the text now covers.</p>
                      <ul className="mt-1 flex flex-col gap-1">{os.talking_points.map((tp) => { const on = (ticks[s.id] ?? s.covered_point_ids).includes(tp.id); return <li key={tp.id}><label className="flex items-start gap-2"><input type="checkbox" className="mt-0.5 h-6 w-6" disabled={locked || pending} checked={on} onChange={(e) => setTicks((t) => { const cur = t[s.id] ?? s.covered_point_ids; return { ...t, [s.id]: e.target.checked ? [...cur, tp.id] : cur.filter((id) => id !== tp.id) }; })} /><span>{tp.text}</span></label></li>; })}</ul>
                      <div className="mt-2"><Button size="sm" variant="secondary" disabled={locked || pending} onClick={() => { const ids = os.talking_points.map((tp) => tp.id); setDoc({ sections: doc.sections.map((x) => x.id === s.id ? settleSection(x, ids, ticks[s.id] ?? s.covered_point_ids) : x) }); setSettled((m) => ({ ...m, [s.id]: s.text })); setDirty(true); }}>I checked this section</Button></div>
                    </details>
                  )}
                  {os && !waiting && (
                    <details className="t-metadata text-[var(--text-muted)]"><summary className="cursor-pointer py-3">Covers {s.covered_point_ids.length} of {os.talking_points.length} talking points{s.uncovered.length ? `, ${s.uncovered.length} uncovered` : ""}</summary>
                      <ul className="mt-1 list-disc pl-5">{os.talking_points.map((tp) => <li key={tp.id} className={s.covered_point_ids.includes(tp.id) ? "" : "text-[var(--warning-text)]"}>{tp.text}{s.uncovered.find((u) => u.id === tp.id) ? ` (uncovered: ${s.uncovered.find((u) => u.id === tp.id)!.why})` : ""}</li>)}</ul></details>
                  )}
                </Card>
              );
            })}
            {passNote && <AiResultNote title={`After "${PASSES.find((x) => x.key === passNote.pass)?.label ?? passNote.pass}"`} changed={passNote.changed} notes={passNote.notes} removed={passNote.removed} busy={pending} onKeep={() => setShown((s) => ({ ...s, passNote: null }))} onGoBack={passNote.prevVersionId ? () => run("Restore", () => restoreVersion(p.scriptId!, passNote.prevVersionId!), () => ({ passNote: null })) : undefined} />}
          </div>

          <aside className="flex flex-col gap-4">
            {guided && <h2 className="t-label text-[var(--text-muted)]">Step 2: Improve it (optional)</h2>}
            <Card className="flex flex-col gap-2">
              <CardTitle className="t-section">Editing passes</CardTitle>
              <ul className="flex flex-col gap-2">{PASSES.map((ps) => <li key={ps.key} className="flex flex-col items-start gap-1"><Button size="sm" variant="secondary" disabled={locked || dirty || unfinished || !p.versionId} loading={pending} onClick={() => run(ps.label, () => runPass(p.scriptId!, ps.key, p.versionId!), (d) => ({ passNote: { pass: ps.key, notes: d.notes, removed: d.removed, changed: d.changed, prevVersionId: p.versionId } }))}>{ps.label}</Button><span className="t-compact text-[var(--text-secondary)]">{ps.hint}</span></li>)}</ul>
              <p className="t-compact text-[var(--text-secondary)]">{p.passesLeft === null ? "Each pass makes a new version. The old one is kept." : p.passesLeft > 1 ? `Each pass uses 1 of your ${p.passesLeft} remaining editing passes this month and makes a new version. The old one is kept.` : p.passesLeft === 1 ? "Each pass uses your last editing pass this month and makes a new version. The old one is kept." : "You have no editing passes left this month. Each pass makes a new version, and the old one is kept."}{dirty ? " Save your edits first." : ""}</p>
            </Card>

            {guided && <h2 className="t-label text-[var(--text-muted)]">Step 3: Score and lock</h2>}
            <Card className="flex flex-col gap-2">
              <div className="flex items-center justify-between"><CardTitle className="t-section">Script rubric</CardTitle>{p.rubric && <span className={`t-compact ${lock.failing.length === 0 && !p.rubricStale ? "text-[var(--success-text)]" : "text-[var(--warning-text)]"}`}>{p.rubricStale ? "score out of date" : lock.failing.length === 0 ? "Ready to lock" : "not ready to lock"}</span>}</div>
              {p.rubric ? (
                <>
                  <ul className="flex flex-col gap-1.5">{SCRIPT_RUBRIC.map((c) => { const s = p.rubric!.scores.find((x) => x.criterion === c.n); return s ? <li key={c.n}><RubricChip criterion={c.name} level={s.level} standard={c.standard} gated={LOCK_CRITERIA.includes(c.n)} showStandard={guided} /></li> : null; })}</ul>
                  <p className="t-compact"><strong>Strongest line:</strong> {p.rubric.strongest_line}</p>
                  <p className="t-compact"><strong>Weakest line:</strong> {p.rubric.weakest_line}</p>
                  <p className="t-compact text-[var(--text-secondary)]">{p.rubric.next_step}</p>
                  <details className="t-compact"><summary className="cursor-pointer py-3">Why these scores</summary><ul className="mt-1 flex flex-col gap-1">{p.rubric.scores.map((s) => <li key={s.criterion}><strong>{SCRIPT_RUBRIC[s.criterion - 1]?.name}</strong> Level {s.level} of 4: {s.reason}</li>)}</ul></details>
                </>
              ) : <p className="t-compact text-[var(--text-secondary)]">Eleven criteria. Locking needs Level 3 on structure, one idea, ending and compliance.</p>}
              <Button size="sm" variant="secondary" disabled={!p.versionId || dirty} loading={pending} onClick={() => run("Script rubric", () => scoreScript(p.versionId!))}>Score this version</Button>
            </Card>

            <Card className="flex flex-col gap-2 t-compact">
              <CardTitle className="t-section">Lock</CardTitle>
              {locked ? (
                <>
                <form className="flex flex-col gap-2" onSubmit={(e) => { e.preventDefault(); const f = new FormData(e.currentTarget); setUnlockReason(String(f.get("reason") ?? "")); }}>
                  <p>Locked on {p.versions.find((v) => v.id === p.lockedVersionId) ? `version ${p.versions.find((v) => v.id === p.lockedVersionId)!.version}` : "this version"}. Unlocking keeps it in history; later versions are marked post-lock.</p>
                  <p className="text-[var(--text-secondary)]">{UNLOCK_WARNING}</p>
                  <input name="reason" required minLength={10} placeholder="Why unlock (10 characters at least)" aria-label="Why unlock (10 characters at least)" className="h-11 w-full rounded-[var(--radius)] border border-[var(--input)] bg-[var(--surface)] px-3 t-body" />
                  <div><Button size="sm" type="submit" variant="ghost" loading={pending}>Unlock</Button></div>
                </form>
                {unlockReason !== null && !pending && <InlineConfirm question="Unlock this script? Your beat map and your practice progress are hidden until you lock this same version again. Locking a new version means rebuilding the beat map in Memorize." yes="Yes, unlock it" no="No, keep it locked" onYes={() => { const reason = unlockReason; setUnlockReason(null); run("Unlock", () => unlockScript(p.scriptId!, reason)); }} onNo={() => setUnlockReason(null)} />}
                </>
              ) : (
                <>
                  <p className={lock.ok ? "text-[var(--text-secondary)]" : "text-[var(--warning-text)]"}>{lock.reason}</p>
                  {!lock.ok && lock.overridable && <textarea value={override} onChange={(e) => setOverride(e.target.value)} rows={2} placeholder="Why lock it anyway (20 characters at least); this is logged" aria-label="Why lock it anyway (20 characters at least)" className="w-full rounded-[var(--radius)] border border-[var(--input)] bg-[var(--surface)] p-2 t-body" />}
                  <Button variant="milestone" disabled={!p.versionId || dirty || !lock.ok} loading={pending} onClick={() => run("Lock", () => lockScript(p.versionId!, override || undefined))}>Lock this version for rehearsal</Button>
                </>
              )}
              <label>Organizer's script deadline (reminder a week before)<input type="date" defaultValue={p.deadline ?? ""} onBlur={(e) => { const next = e.target.value || null; if (next !== (p.deadline ?? null)) run("Deadline", () => setScriptDeadline(p.scriptId!, next)); }} className="mt-1 h-11 w-full rounded-[var(--radius)] border border-[var(--input)] bg-[var(--surface)] px-3 t-body" /></label>
            </Card>

            <Card className="t-compact"><details>
              <summary className="cursor-pointer py-3 t-section">Reading level and quirks</summary>
              <div className="mt-1 flex flex-col gap-2">
              {read && <p>Grade level <strong className="tabular">{read.gradeLevel}</strong> · average sentence <strong className="tabular">{read.avgSentenceLength}</strong> words · {read.sentences} sentences</p>}
              {jarg.length > 0 && <p><strong>Jargon:</strong> {jarg.map((j) => `${j.word}${j.plain ? ` (try "${j.plain}")` : ""}`).join(", ")}</p>}
              {qk.length > 0 ? <ul className="flex flex-col gap-1">{qk.map((q) => <li key={q.key}><strong>{q.name}:</strong> "{q.quote}" <span className="text-[var(--text-secondary)]">{q.fix}</span></li>)}</ul> : <p className="text-[var(--text-secondary)]">No quirks from TED's list found.</p>}
              {cov && <p>Coverage: {cov.covered} of {cov.total} talking points covered{cov.uncovered.length ? `, ${cov.uncovered.length} listed as uncovered` : ""}{cov.missing.length ? `, ${cov.missing.length} unaccounted` : ""}{cov.waiting ? `. ${cov.waiting} section${cov.waiting === 1 ? " waits" : "s wait"} for a coverage check, so ${cov.waiting === 1 ? "its" : "their"} points are not counted` : ""}.</p>}
              <Link href="/write/factcheck" className="inline-flex min-h-11 items-center underline">Fact-check the claims</Link>
              </div>
            </details></Card>

            {p.versions.length > 0 && (
              <Card className="t-compact"><details><summary className="cursor-pointer py-3">Versions ({p.versions.length})</summary>
                <ul className="mt-1 flex flex-col gap-1">{p.versions.map((v) => <li key={v.id} className="flex flex-wrap items-center gap-2"><span>v{v.version} · {v.source === "llm" ? (v.pass_key ? v.pass_key.replace(/_/g, " ") : "our system's draft") : v.pass_key === "restore" ? "restored" : "your edit"} · {v.word_count} words{v.post_lock ? " · post-lock" : ""}{v.id === p.lockedVersionId ? " · locked" : ""}</span>{v.id !== p.versionId && <Link className="underline" href={`/write/script?v=${v.id}`}>open</Link>}{v.id !== p.versionId && !locked && <Button size="sm" variant="ghost" disabled={dirty} onClick={() => run("Restore", () => restoreVersion(p.scriptId!, v.id))}>Restore</Button>}</li>)}</ul>{dirty && <p className="mt-1 text-[var(--text-secondary)]">Save your edits first to restore a version.</p>}</details></Card>
            )}
          </aside>
        </div>
      )}
      {locked && <StepFooter back={{ href: "/write/outline", label: "Outline" }} next={{ href: "/deliver/memorize", label: "build your beat map in Memorize" }} />}
    </div>
  );
}
