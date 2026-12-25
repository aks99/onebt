"use client";
import { useBlurSave } from "@/components/ui/useBlurSave";
import Link from "next/link";
import { useState, useTransition } from "react";
import { draftProgress } from "@/lib/write/draft";
import { useRouter } from "next/navigation";
import { Button, Card, RubricChip, cx } from "@onebigtalk/ui";
import { lockScript, restoreVersion, runPass, saveScriptEdit, scoreScript, setScriptDeadline, startScript, unlockScript, writeNextSection } from "@/app/(app)/write/actions";
import { LOCK_CRITERIA, SCRIPT_RUBRIC, coverage, cutPercent, effectiveWpm, formatClock, jargon, lockCheck, paceLine, quirks, readability, scriptWords, wordBudget, wordsIn, type OutlineDoc, type ScriptDoc, type ScriptRubric } from "@/lib/write/rules";
import { Gate, gateFor } from "@/components/Gate";
import { useUnsavedWarning } from "@/components/ui/useUnsavedWarning";
import { useOnVersionChange, useServerState } from "@/components/ui/useServerState";

export interface VersionRow { id: string; version: number; source: string; pass_key: string | null; word_count: number; est_seconds: number; post_lock: boolean; created_at: string; rubric: ScriptRubric | null }
export interface StudioProps { talkId: string; scriptId: string | null; outline: OutlineDoc | null; outlineFinal: boolean; outlineChangedAfterScript: boolean; doc: ScriptDoc | null; draft: ScriptDoc | null; versionId: string | null; versions: VersionRow[]; lockedVersionId: string | null; slotMinutes: number; targetWpm: number; measuredWpm: number | null; rubric: ScriptRubric | null; rubricStale?: boolean; deadline: string | null; hasMemberAccess: boolean; draftsLeft: number | null; passesLeft: number | null }

type PassNote = { pass: string; notes: string[]; removed: string[]; changed: string[]; prevVersionId: string | null };
// What the last action wants shown: "Edits saved", what a pass changed, a notice that the content check could not
// run. `for` is the version it is about (null: the draft in progress); it is shown only while that version is on screen.
type Shown = { for: string | null; passNote?: PassNote | null; saved?: boolean; notice?: string | null };

const PASSES: { key: string; label: string; hint: string }[] = [
  { key: "cut_to_time", label: "Cut to time", hint: "Removes the lowest-value content, whole beats first; never the idea, the strongest story or the ask." },
  { key: "stronger_opening", label: "Stronger opening", hint: "Five alternative first paragraphs; the strongest replaces the hook." },
  { key: "kill_the_jargon", label: "Kill the jargon", hint: "Every term a non-specialist would not know, replaced or explained." },
  { key: "add_contrast", label: "Add contrast", hint: "A what-could-be beat after each what-is." },
  { key: "sounds_like_me", label: "Sounds like me", hint: "Your rhythm from your brief and writing samples. Every fact kept." },
  { key: "sharpen_the_close", label: "Sharpen the close", hint: "The picture of the world with the idea adopted, one winnable action, a second ending point." },
  { key: "de_pitch", label: "De-pitch", hint: "Removes anything that reads as promotion." },
  { key: "simplify", label: "Simplify", hint: "Grade 7 to 8 reading level without losing precision." },
];

// S4.3 Script Studio: write section by section from the final outline, edit, passes with versions, rubric,
// lock, exports, and the reading-level, jargon and quirk meters. The AI drafts; the speaker owns.
export function ScriptStudio(p: StudioProps) {
  // A saved version if there is one; otherwise the draft in progress, which the server keeps section by section.
  // It follows the server, so an editing pass, a restore or another version shows without a reload.
  // The text belongs to the version on screen (ASTRA-7): another version starts from its own saved text.
  const [doc, setDoc] = useServerState<ScriptDoc | null>(p.doc ?? p.draft, p.versionId);
  const [dirty, setDirty] = useState(false);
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
  const [pending, start] = useTransition();
  const router = useRouter();
  const locked = !!p.lockedVersionId;
  useUnsavedWarning(dirty);
  // The member sees "section 2: Why it matters", never an internal id.
  const writingIndex = writing && doc ? doc.sections.findIndex((s) => s.id === writing) : -1;
  const writingName = writingIndex >= 0 ? `section ${writingIndex + 1}${doc!.sections[writingIndex].title ? `: ${doc!.sections[writingIndex].title}` : ""}` : writing ? "the next section" : null;
  const isLockedVersion = locked && p.lockedVersionId === p.versionId;
  const wpm = effectiveWpm(p.measuredWpm, p.targetWpm);
  const words = doc ? scriptWords(doc) : 0;
  const budget = wordBudget(p.slotMinutes, wpm);
  const pace = paceLine(words, p.slotMinutes, wpm, p.measuredWpm != null);
  const cov = p.outline && doc ? coverage(p.outline, doc) : null;
  const text = doc ? doc.sections.map((s) => s.text).join("\n\n") : "";
  const read = text ? readability(text) : null;
  const jarg = text ? jargon(text).slice(0, 8) : [];
  const qk = text ? quirks(text) : [];
  const lock = lockCheck(p.rubric, override, p.rubricStale);

  // What belonged to the version left behind does not follow to the next one. A note stays only if it is about the
  // version now shown (the page has just moved to the version an action made).
  useOnVersionChange(p.versionId, () => { setDirty(false); setDrafting(false); setOverride(""); setShown((s) => (s.for === p.versionId ? s : { for: p.versionId })); });
  // A download is the saved version, never the text on screen: it is offered only when the two are the same, so not
  // with unsaved edits, not while an action is running and not while a new draft is replacing the text.
  const exportBlocked = dirty ? "Save your edits first. The file is made from the saved version."
    : drafting ? "A new draft is being written. The file is ready when the draft is complete."
    : pending ? "Wait for this step to finish. The file is made from the saved version." : null;
  const exportLink = (extension: string, label: string) => (
    <a href={exportBlocked ? undefined : `/api/export/script/${p.versionId}.${extension}`} aria-disabled={exportBlocked ? true : undefined} title={exportBlocked ?? undefined} className={`inline-flex h-10 items-center rounded-[var(--radius)] border border-[var(--border-strong)] px-3 t-compact${exportBlocked ? " cursor-not-allowed opacity-50" : ""}`}>{label}</a>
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
      if (!r.ok) { setMsg({ code: r.code ?? "ERROR", message: r.message ?? "That didn't work.", what }); return; }
      const made = typeof r.data?.versionId === "string" ? (r.data.versionId as string) : null;
      const said = after?.(r.data) ?? {};
      if (!quiet) setShown({ for: made ?? p.versionId, ...said, ...(typeof r.data?.notice === "string" ? { notice: r.data.notice } : {}) });
      if (made && made !== p.versionId) router.replace(`/write/script?v=${made}`); else router.refresh();
    };
    if (quiet) blurSave.save(work); else start(work);
  };

  // Section-by-section writing: each call writes one section and returns; the UI shows which one is being written.
  function writeAll() {
    setMsg(null); setShown({ for: p.versionId });
    start(async () => {
      let unchecked: string | null = null;
      const s = await startScript(p.talkId);
      if (!s.ok) { setMsg({ code: s.code, message: s.message, what: "Script draft" }); return; }
      if (!s.data) { setMsg({ code: "ERROR", message: "Could not start.", what: "Script draft" }); return; }
      const maxIterations = Math.max(12, (p.outline?.sections.length ?? 0) + 2);
      let completed = false;
      for (let i = 0; i < maxIterations; i++) {
        const r = await writeNextSection(s.data.scriptId);
        if (!r.ok) {
          setMsg({ code: r.code ?? "ERROR", message: r.message ?? "That didn't work.", what: "Script draft" });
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
        <div className="flex flex-wrap gap-2">
          {!doc && <Button variant="milestone" disabled={!p.outlineFinal || !p.hasMemberAccess} loading={pending} loadingLabel={writingName ? `Writing ${writingName}` : "Starting"} onClick={() => writeAll()}>Write the script from my finalized outline{p.draftsLeft !== null ? ` (${p.draftsLeft} left)` : ""}</Button>}
          {doc && p.outlineChangedAfterScript && <Button variant="milestone" disabled={dirty || !p.hasMemberAccess} loading={pending} loadingLabel={writingName ? `Writing ${writingName}` : "Starting"} onClick={writeAll}>Write a fresh draft from the finalized outline</Button>}
          {unfinished && <Button variant="milestone" disabled={!p.outlineFinal || !p.hasMemberAccess} loading={pending} loadingLabel={writingName ? `Writing ${writingName}` : "Continuing"} onClick={() => writeAll()}>Continue writing ({progress.written} of {progress.total} sections written)</Button>}
          {doc && p.versionId && !locked && !unfinished && <Button disabled={!dirty} loading={pending} onClick={() => run("Save", () => saveScriptEdit(p.scriptId!, doc, p.versionId!), () => { setDirty(false); return { saved: true }; })}>Save edits</Button>}
          {doc && p.versionId && exportLink("pdf", "PDF")}
          {doc && p.versionId && exportLink("docx", "DOCX")}
          {doc && p.versionId && exportLink("txt", "Prompter text")}
        </div>
      </div>
      {!p.outlineFinal && <Card><p className="t-body text-[var(--text-secondary)]">"Write the script" opens once an outline is final. <Link href="/write/outline" className="underline">Open the Outline Builder</Link>.</p></Card>}
      {!p.hasMemberAccess && p.outlineFinal && (!doc || unfinished || p.outlineChangedAfterScript) && <Gate what="Script drafts" reason="Members get 3 full drafts a month and 30 editing passes." />}
      {p.outlineChangedAfterScript && <div role="status" className="rounded-[var(--radius)] border border-[var(--warning-text)] bg-[var(--surface-2)] p-3 t-compact">The outline was finalized again after this script was written. Re-read the sections or write a fresh draft.</div>}
      {locked && <div role="status" className="rounded-[var(--radius)] border border-[var(--accent-outline)] bg-[var(--surface-2)] p-3 t-compact">Script locked{isLockedVersion ? "" : ` (version ${p.versions.find((v) => v.id === p.lockedVersionId)?.version ?? ""} is the locked one; you are viewing another)`}. This is the rehearsal baseline. Edits need an unlock and are marked post-lock. <Link href="/deliver/memorize" className="underline">Next: build your beat map in Memorize</Link></div>}
      {msg && (gateFor(msg.code, msg.message, msg.what) ? <Gate {...gateFor(msg.code, msg.message, msg.what)!} onNotNow={() => setMsg(null)} /> : <p role="alert" className="rounded-[var(--radius)] border border-[var(--danger-text)] p-3 t-compact">{msg.message}</p>)}
      {notice && <p role="status" className="rounded-[var(--radius)] border border-[var(--warning-text)] p-3 t-compact">{notice}</p>}
      {savedNote && !dirty && <p role="status" className="t-compact text-[var(--accent-text)]">Edits saved as a new version.</p>}
      {dirty && <p role="status" className="t-compact text-[var(--warning-text)]">Unsaved edits. Save before running a pass, scoring, locking, downloading or leaving this page.</p>}
      {unfinished && !pending && <div role="status" className="rounded-[var(--radius)] border border-[var(--border-strong)] bg-[var(--surface-2)] p-3 t-compact">This draft is saved as it is written: {progress.written} of {progress.total} sections so far. Continue writing picks up at the next section and uses nothing more from your allowance. You can edit every section once the draft is complete.</div>}
      {writingName && <p role="status" className="t-compact text-[var(--ai-text)]">Writing {writingName}. Each section cites the talking points it covers.</p>}

      {doc && (
        <div className="grid gap-4 lg:grid-cols-[minmax(0,1fr)_340px]">
          <div className="flex flex-col gap-3">
            <div className={cx("flex flex-wrap items-center gap-3 rounded-[var(--radius)] border p-3 t-compact", pace.over ? "border-[var(--warning-text)]" : "border-[var(--border-subtle)]")}>
              <span className="tabular"><strong>{words.toLocaleString("en-US")}</strong> words · target {budget.target.toLocaleString("en-US")}</span>
              <span>{pace.text}</span>
              {pace.over && p.versionId && !locked && !unfinished && <Button size="sm" variant="secondary" disabled={dirty} loading={pending} onClick={() => run("Cut to time", () => runPass(p.scriptId!, "cut_to_time", p.versionId!), (d) => ({ passNote: { pass: "cut_to_time", notes: d.notes, removed: d.removed, changed: d.changed, prevVersionId: p.versionId } }))}>Cut {cutPercent(words, p.slotMinutes, wpm)}% to time</Button>}
            </div>
            {doc.sections.map((s, i) => {
              const os = p.outline?.sections.find((x) => x.id === s.id);
              const secWords = wordsIn(s.text);
              return (
                <Card key={s.id} className={cx("flex flex-col gap-2", writing === s.id && "border-[var(--ai-text)]")}>
                  <div className="flex flex-wrap items-baseline justify-between gap-2">
                    <h2 className="t-section">{i + 1}. {s.title}</h2>
                    <span className="t-metadata tabular text-[var(--text-muted)]">{secWords} words · {formatClock(Math.round((secWords / wpm) * 60))} of {formatClock(os?.target_seconds ?? s.target_seconds)}{s.ending_point ? " · ending point" : ""}</span>
                  </div>
                  <textarea value={s.text} disabled={locked || unfinished || pending} rows={Math.max(6, Math.ceil(secWords / 14))} onChange={(e) => { setDoc({ sections: doc.sections.map((x) => x.id === s.id ? { ...x, text: e.target.value } : x) }); setDirty(true); }} className="w-full rounded-[var(--radius)] border border-[var(--input)] bg-[var(--surface)] p-3 t-editor-body disabled:opacity-80" aria-label={`Section ${i + 1} text`} placeholder={writing ? "Writing..." : "Not written yet."} />
                  {os && (
                    <details className="t-metadata text-[var(--text-muted)]"><summary className="cursor-pointer py-3">Covers {s.covered_point_ids.length} of {os.talking_points.length} talking points{s.uncovered.length ? `, ${s.uncovered.length} uncovered` : ""}</summary>
                      <ul className="mt-1 list-disc pl-5">{os.talking_points.map((tp) => <li key={tp.id} className={s.covered_point_ids.includes(tp.id) ? "" : "text-[var(--warning-text)]"}>{tp.text}{s.uncovered.find((u) => u.id === tp.id) ? ` (uncovered: ${s.uncovered.find((u) => u.id === tp.id)!.why})` : ""}</li>)}</ul></details>
                  )}
                </Card>
              );
            })}
            {passNote && (
              <Card className="flex flex-col gap-2 t-compact">
                <h2 className="t-section">After "{PASSES.find((x) => x.key === passNote.pass)?.label ?? passNote.pass}"</h2>
                <p>Changed sections: {passNote.changed.join(", ") || "none"}. This is a new version; the previous one is in history.</p>
                {passNote.notes.length > 0 && <ul className="list-disc pl-5">{passNote.notes.map((n, i) => <li key={i}>{n}</li>)}</ul>}
                {passNote.removed.length > 0 && <p><strong>Removed:</strong> {passNote.removed.join("; ")}</p>}
                <div className="flex gap-2"><Button size="sm" onClick={() => setShown((s) => ({ ...s, passNote: null }))}>Keep this version</Button>{passNote.prevVersionId && <Button size="sm" variant="ghost" onClick={() => run("Restore", () => restoreVersion(p.scriptId!, passNote.prevVersionId!), () => ({ passNote: null }))}>Go back to the previous version</Button>}</div>
              </Card>
            )}
          </div>

          <aside className="flex flex-col gap-4">
            <Card className="flex flex-col gap-2">
              <h2 className="t-section">Editing passes</h2>
              <div className="flex flex-wrap gap-1">{PASSES.map((ps) => <Button key={ps.key} size="sm" variant="secondary" disabled={locked || dirty || unfinished || !p.versionId} loading={pending} title={ps.hint} onClick={() => run(ps.label, () => runPass(p.scriptId!, ps.key, p.versionId!), (d) => ({ passNote: { pass: ps.key, notes: d.notes, removed: d.removed, changed: d.changed, prevVersionId: p.versionId } }))}>{ps.label}</Button>)}</div>
              <p className="t-metadata text-[var(--text-muted)]">{p.passesLeft !== null ? `${p.passesLeft} passes left this month. ` : ""}Each pass is a new version with what changed listed; nothing is rewritten silently.{dirty ? " Save your edits first." : ""}</p>
            </Card>

            <Card className="flex flex-col gap-2">
              <div className="flex items-center justify-between"><h2 className="t-section">Script rubric</h2>{p.rubric && <span className={`t-compact ${lock.failing.length === 0 && !p.rubricStale ? "text-[var(--success-text)]" : "text-[var(--warning-text)]"}`}>{p.rubricStale ? "score out of date" : lock.failing.length === 0 ? "lock gate passes" : "not ready to lock"}</span>}</div>
              {p.rubric ? (
                <>
                  <ul className="flex flex-wrap gap-1.5">{SCRIPT_RUBRIC.map((c) => { const s = p.rubric!.scores.find((x) => x.criterion === c.n); return s ? <li key={c.n}><RubricChip criterion={c.name} level={s.level} standard={c.standard} gated={LOCK_CRITERIA.includes(c.n)} /></li> : null; })}</ul>
                  <p className="t-compact"><strong>Strongest line:</strong> {p.rubric.strongest_line}</p>
                  <p className="t-compact"><strong>Weakest line:</strong> {p.rubric.weakest_line}</p>
                  <p className="t-compact text-[var(--text-secondary)]">{p.rubric.next_step}</p>
                  <details className="t-compact"><summary className="cursor-pointer py-3">Why these scores</summary><ul className="mt-1 flex flex-col gap-1">{p.rubric.scores.map((s) => <li key={s.criterion}><strong>{SCRIPT_RUBRIC[s.criterion - 1]?.name}</strong> L{s.level}: {s.reason}</li>)}</ul></details>
                </>
              ) : <p className="t-compact text-[var(--text-secondary)]">Eleven criteria. Locking needs Level 3 on structure, one idea, ending and compliance.</p>}
              <Button size="sm" variant="secondary" disabled={!p.versionId || dirty} loading={pending} onClick={() => run("Script rubric", () => scoreScript(p.versionId!))}>Score this version</Button>
            </Card>

            <Card className="flex flex-col gap-2 t-compact">
              <h2 className="t-section">Lock</h2>
              {locked ? (
                <form className="flex flex-col gap-2" onSubmit={(e) => { e.preventDefault(); const f = new FormData(e.currentTarget); run("Unlock", () => unlockScript(p.scriptId!, String(f.get("reason") ?? ""))); }}>
                  <p>Locked on {p.versions.find((v) => v.id === p.lockedVersionId) ? `version ${p.versions.find((v) => v.id === p.lockedVersionId)!.version}` : "this version"}. Unlocking keeps it in history; later versions are marked post-lock.</p>
                  <input name="reason" required minLength={10} placeholder="Why unlock (10 characters at least)" aria-label="Why unlock (10 characters at least)" className="h-11 w-full rounded-[var(--radius)] border border-[var(--input)] bg-[var(--surface)] px-3" />
                  <div><Button size="sm" type="submit" variant="ghost" loading={pending}>Unlock</Button></div>
                </form>
              ) : (
                <>
                  <p className={lock.ok ? "text-[var(--text-secondary)]" : "text-[var(--warning-text)]"}>{lock.reason}</p>
                  {!lock.ok && lock.overridable && <textarea value={override} onChange={(e) => setOverride(e.target.value)} rows={2} placeholder="Why lock it anyway (20 characters at least); this is logged" aria-label="Why lock it anyway (20 characters at least)" className="w-full rounded-[var(--radius)] border border-[var(--input)] bg-[var(--surface)] p-2" />}
                  <Button variant="milestone" disabled={!p.versionId || dirty || !lock.ok} loading={pending} onClick={() => run("Lock", () => lockScript(p.versionId!, override || undefined))}>Lock this version as the rehearsal baseline</Button>
                </>
              )}
              <label>Organizer's script deadline (reminder a week before)<input type="date" defaultValue={p.deadline ?? ""} onBlur={(e) => { const next = e.target.value || null; if (next !== (p.deadline ?? null)) run("Deadline", () => setScriptDeadline(p.scriptId!, next)); }} className="mt-1 h-11 w-full rounded-[var(--radius)] border border-[var(--input)] bg-[var(--surface)] px-3" /></label>
            </Card>

            <Card className="flex flex-col gap-2 t-compact">
              <h2 className="t-section">Reading level and quirks</h2>
              {read && <p>Grade level <strong className="tabular">{read.gradeLevel}</strong> · average sentence <strong className="tabular">{read.avgSentenceLength}</strong> words · {read.sentences} sentences</p>}
              {jarg.length > 0 && <p><strong>Jargon:</strong> {jarg.map((j) => `${j.word}${j.plain ? ` (try "${j.plain}")` : ""}`).join(", ")}</p>}
              {qk.length > 0 ? <ul className="flex flex-col gap-1">{qk.map((q) => <li key={q.key}><strong>{q.name}:</strong> "{q.quote}" <span className="text-[var(--text-secondary)]">{q.fix}</span></li>)}</ul> : <p className="text-[var(--text-secondary)]">No quirks from TED's list found.</p>}
              {cov && <p>Coverage: {cov.covered} of {cov.total} talking points covered{cov.uncovered.length ? `, ${cov.uncovered.length} listed as uncovered` : ""}{cov.missing.length ? `, ${cov.missing.length} unaccounted` : ""}.</p>}
              <Link href="/write/factcheck" className="inline-flex min-h-11 items-center underline">Fact-check the claims</Link>
            </Card>

            {p.versions.length > 0 && (
              <Card className="t-compact"><details><summary className="cursor-pointer py-3">Versions ({p.versions.length})</summary>
                <ul className="mt-1 flex flex-col gap-1">{p.versions.map((v) => <li key={v.id} className="flex flex-wrap items-center gap-2"><span>v{v.version} · {v.source === "llm" ? (v.pass_key ? v.pass_key.replace(/_/g, " ") : "AI draft") : v.pass_key === "restore" ? "restored" : "your edit"} · {v.word_count} words{v.post_lock ? " · post-lock" : ""}{v.id === p.lockedVersionId ? " · locked" : ""}</span>{v.id !== p.versionId && <Link className="underline" href={`/write/script?v=${v.id}`}>open</Link>}{v.id !== p.versionId && !locked && <Button size="sm" variant="ghost" disabled={dirty} title={dirty ? "Save your edits first" : undefined} onClick={() => run("Restore", () => restoreVersion(p.scriptId!, v.id))}>Restore</Button>}</li>)}</ul></details></Card>
            )}
          </aside>
        </div>
      )}
    </div>
  );
}
