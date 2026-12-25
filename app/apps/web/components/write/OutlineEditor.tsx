"use client";
import Link from "next/link";
import { useState, useTransition } from "react";
import { useRouter } from "next/navigation";
import { Button, Card, cx, usDate } from "@onebigtalk/ui";
import { InlineConfirm } from "@/components/ui/InlineConfirm";
import { finalizeOutline, generateOutline, reopenOutline, saveOutline } from "@/app/(app)/write/actions";
import { OUTLINE_EMPTY_MESSAGE, formatClock, outlineUsable, storyConsentProblems, type OutlineDoc, type OutlineSection, type TalkingPoint } from "@/lib/write/rules";
import { Gate, gateFor } from "@/components/Gate";
import { useUnsavedWarning } from "@/components/ui/useUnsavedWarning";
import { useOnVersionChange, useServerState } from "@/components/ui/useServerState";
import { AiActionNote } from "@/components/ui/AiActionNote";
import { AiResultNote } from "@/components/ui/AiResultNote";
import { ErrorNote } from "@/components/ui/ErrorNote";
import { StepFooter } from "@/components/ui/StepFooter";
import { WhatToDo } from "@/components/ui/WhatToDo";
import { GENERIC_ERROR, aiNote } from "@/lib/ui/copy";

export interface OutlineVersionRow { id: string; version: number; status: "draft" | "final"; source: string; created_at: string; finalized_at: string | null }

const KINDS = ["hook", "care", "idea", "evidence", "implication", "cta", "close"] as const;
const POINT_KINDS = ["claim", "example", "number", "story", "to_find"] as const;
const CONSENT = [["not_a_story", "not a story"], ["named_with_permission", "named, with permission"], ["pseudonymized", "pseudonymized"], ["composite", "composite, said so on stage"]] as const;

// S4.2 Outline Builder: every line editable in place, reorder, add or delete points, running time total,
// story consent chips, Finalize. Editing saves a new user version; history is kept.
export function OutlineEditor({ talkId, versionId, doc: initial, status, versions, slotMinutes, wpm = 150, hasBrief, briefUnsaved = false, outlinesLeft, hasScript }: { talkId: string; versionId: string | null; doc: OutlineDoc | null; status: "draft" | "final" | null; versions: OutlineVersionRow[]; slotMinutes: number; wpm?: number; hasBrief: boolean; briefUnsaved?: boolean; outlinesLeft: number | null; hasScript: boolean }) {
  // Follows the server: a generated outline, a saved edit or another version shows as soon as it exists.
  // The text belongs to the version on screen (ASTRA-7): another version starts from its own saved text.
  const [dirty, setDirty] = useState(false);
  // Text that is typed and not saved yet is not replaced by what the server sends for the same version (A2-H2).
  const [doc, setDoc] = useServerState<OutlineDoc | null>(initial, versionId, { dirty });
  const [msg, setMsg] = useState<{ code: string; message: string } | null>(null);
  const [pending, start] = useTransition();
  const router = useRouter();
  const final = status === "final";
  useUnsavedWarning(dirty);
  // While a save, a new draft or a finalize runs, the text is read-only: the result of that action replaces what is on
  // screen, so anything typed meanwhile would vanish (A2-H2). Edits made before the press are what was sent.
  const locked = final || pending;
  const usable = !doc || outlineUsable(doc);
  const total = doc?.sections.reduce((n, s) => n + (s.target_seconds || 0), 0) ?? 0;
  const slot = slotMinutes * 60;
  const consentIssues = doc ? storyConsentProblems(doc) : [];

  // Notes from the last action ("Edits saved", a notice that the content check could not run). Each is for one
  // version and is shown only while that version is on screen.
  const [shown, setShown] = useState<{ for: string | null; saved?: boolean; notice?: string | null; prev?: string | null }>({ for: versionId });
  const savedNote = shown.for === versionId && !!shown.saved;
  const notice = shown.for === versionId ? shown.notice ?? null : null;
  // Set only after a redo: the version that was on screen before the new draft, so the member can go back to it.
  const previousId = shown.for === versionId ? shown.prev ?? null : null;
  useOnVersionChange(versionId, () => { setDirty(false); setShown((s) => (s.for === versionId ? s : { for: versionId })); });
  // An action that makes a new version returns its id, and the page moves to it: the version on screen, the one
  // "Save edits" builds on and the one "Finalize" names are then the same version (ASTRA-7).
  const run = (fn: () => Promise<{ ok: boolean; code?: string; message?: string; data?: { versionId?: string; notice?: string | null } }>, wasSave = false, redoOf: string | null = null) => {
    setAsk(null); setMsg(null); setShown({ for: versionId });
    start(async () => {
      const r = await fn();
      if (!r.ok) { setMsg({ code: r.code ?? "ERROR", message: r.message ?? GENERIC_ERROR }); return; }
      setDirty(false);
      const made = r.data?.versionId;
      setShown({ for: made ?? versionId, saved: wasSave, notice: r.data?.notice ?? null, prev: made && made !== redoOf ? redoOf : null });
      if (made && made !== versionId) router.replace(`/write/outline?v=${made}`); else router.refresh();
    });
  };
  // Upstream changes say what they will hide or reset before they run. The button that asked stays on screen, so focus is not lost.
  const [ask, setAsk] = useState<"redo" | "reopen" | null>(null);
  const update = (fn: (d: OutlineDoc) => OutlineDoc) => { if (!doc || final || pending) return; setDoc(fn(doc)); setDirty(true); };
  const setSection = (i: number, patch: Partial<OutlineSection>) => update((d) => ({ sections: d.sections.map((s, k) => k === i ? { ...s, ...patch } : s) }));
  const setPoint = (i: number, j: number, patch: Partial<TalkingPoint>) => update((d) => ({ sections: d.sections.map((s, k) => k === i ? { ...s, talking_points: s.talking_points.map((p, m) => m === j ? { ...p, ...patch } : p) } : s) }));
  const move = (i: number, dir: -1 | 1) => update((d) => { const a = [...d.sections]; const j = i + dir; if (j < 0 || j >= a.length) return d; [a[i], a[j]] = [a[j], a[i]]; return { sections: a }; });
  const addPoint = (i: number) => update((d) => ({ sections: d.sections.map((s, k) => k === i ? { ...s, talking_points: [...s.talking_points, { id: `${s.id}-p${s.talking_points.length + 1}-${Date.now().toString(36)}`, kind: "claim", text: "", source: "brief", consent: "not_a_story" }] } : s) }));
  const delPoint = (i: number, j: number) => update((d) => ({ sections: d.sections.map((s, k) => k === i ? { ...s, talking_points: s.talking_points.filter((_, m) => m !== j) } : s) }));
  const addSection = () => update((d) => ({ sections: [...d.sections, { id: `s${d.sections.length + 1}-${Date.now().toString(36)}`, kind: "evidence", purpose: "", talking_points: [], story_slot: false, target_seconds: 60, target_words: Math.round(wpm), ending_point: false }] }));
  const delSection = (i: number) => update((d) => ({ sections: d.sections.filter((_, k) => k !== i) }));
  const input = "min-h-9 w-full rounded-[var(--radius)] border border-[var(--input)] bg-[var(--surface)] px-2 py-1 t-body disabled:bg-transparent disabled:border-transparent";

  return (
    <div className="flex flex-col gap-4" aria-busy={pending || undefined}>
      <div className="flex flex-wrap items-end justify-between gap-2">
        <div><h1 className="t-page-title">Outline</h1><p className="t-compact text-[var(--text-secondary)]">Talking points, not prose. Edit every line, then finalize. The script is written only from the finalized outline.</p></div>
        <div className="flex flex-col gap-1">
          <div className="flex flex-wrap gap-2">
            {!final && <Button variant={doc ? "secondary" : "milestone"} disabled={!hasBrief || dirty} loading={pending} loadingLabel="Drafting the outline" onClick={() => doc ? setAsk("redo") : run(() => generateOutline(talkId), false, null)}>{doc ? "Draft again from my brief" : "Draft my outline with our system"}</Button>}
            {doc && !final && <Button disabled={!dirty || !usable} loading={pending} onClick={() => run(() => saveOutline(versionId!, doc), true)}>Save edits</Button>}
            {doc && !final && versionId && <Button variant="milestone" disabled={dirty || consentIssues.length > 0 || !usable} loading={pending} onClick={() => run(() => finalizeOutline(versionId))}>Finalize outline</Button>}
            {final && versionId && <Button variant="ghost" loading={pending} onClick={() => setAsk("reopen")}>Reopen to edit</Button>}
          </div>
          {ask === "redo" && doc && !final && !pending && <InlineConfirm question="Draft the outline again from your brief? It uses one outline. The new outline replaces the one on screen and has to be finalized again. Your current version is kept under Versions." yes="Yes, draft again" no="No, keep this outline" onYes={() => run(() => generateOutline(talkId), false, versionId)} onNo={() => setAsk(null)} />}
          {ask === "reopen" && final && versionId && !pending && <InlineConfirm question={`Reopen this outline to edit? It stops being final, so the script cannot be drafted or continued until you finalize it again.${hasScript ? " Your script stays, and if the outline changes it is marked as written from an earlier outline." : ""}`} yes="Yes, reopen it" no="No, keep it final" onYes={() => run(() => reopenOutline(versionId))} onNo={() => setAsk(null)} />}
          {!final && <AiActionNote>{aiNote({ uses: outlinesLeft !== null ? { left: outlinesLeft, one: "outline", many: "outlines" } : null, keeps: doc ? "Your current version is kept." : null })}</AiActionNote>}
        </div>
      </div>
      {msg && (gateFor(msg.code, msg.message, "Outlines") ? <Gate {...gateFor(msg.code, msg.message, "Outlines")!} onNotNow={() => setMsg(null)} /> : <ErrorNote>{msg.message}</ErrorNote>)}
      {notice && <p role="status" className="rounded-[var(--radius)] border border-[var(--warning-text)] p-3 t-compact">{notice}</p>}
      {savedNote && !dirty && !final && <p role="status" className="t-compact text-[var(--success-text)]">Edits saved.</p>}
      {pending && doc && !final && <p role="status" className="t-compact text-[var(--text-secondary)]">Working on it. Your outline is read-only until this finishes, so nothing you type can be lost.</p>}
      {doc && !final && !usable && <p role="alert" className="t-compact text-[var(--warning-text)]">{OUTLINE_EMPTY_MESSAGE} Until then, Save edits and Finalize outline stay off.</p>}
      {dirty && <p role="status" className="t-compact text-[var(--warning-text)]">Unsaved edits. Press Save edits before you finalize, draft again or leave this page.</p>}
      <WhatToDo steps={["Press Draft my outline with our system. It takes about a minute.", "Read each line and change anything that does not sound like you.", "Press Save edits, then Finalize outline."]} />
      {previousId && !dirty && !final && <AiResultNote title="A new outline is on screen" onKeep={() => setShown((x) => ({ ...x, prev: null }))} onGoBack={() => router.replace(`/write/outline?v=${previousId}`)}><p>Your earlier version is kept under Versions.</p></AiResultNote>}
      {!hasBrief && !final && <Card><p className="t-body text-[var(--text-secondary)]">{briefUnsaved ? <>Your <Link href="/write/brief" className="underline">Idea Brief</Link> has edits that are not saved yet. Open it and press Save brief; the outline is written only from the saved brief.</> : <>Save your <Link href="/write/brief" className="underline">Idea Brief</Link> first (500 characters at least). The outline is written only from it.</>}</p></Card>}
      {final && <div role="status" className="rounded-[var(--radius)] border border-[var(--accent-outline)] bg-[var(--surface-2)] p-3 t-compact">Finalized. {hasScript ? "A script exists for this outline; reopening and changing it marks the script as written from an earlier outline." : "Write the script whenever you are ready."}</div>}
      {consentIssues.length > 0 && <div role="alert" className="rounded-[var(--radius)] border border-[var(--warning-text)] p-3 t-compact">Each story needs a consent chip before finalizing: named with permission, pseudonymized, or composite (said so on stage). {consentIssues.length} to set.</div>}

      {doc && (
        <>
          <div className={cx("flex flex-wrap items-center gap-3 rounded-[var(--radius)] border p-3 t-compact", total > slot ? "border-[var(--warning-text)]" : "border-[var(--border-subtle)]")}>
            <span>Running total <strong className="tabular">{formatClock(total)}</strong> of a {slotMinutes}:00 slot{total > slot ? `, ${formatClock(total - slot)} over` : ` (${formatClock(slot - total)} buffer)`}</span>
            <span className="text-[var(--text-muted)]">{doc.sections.filter((s) => s.ending_point).length} ending point{doc.sections.filter((s) => s.ending_point).length === 1 ? "" : "s"} planned (two is the aim)</span>
          </div>
          <ol className="flex flex-col gap-3">
            {doc.sections.map((s, i) => (
              <li key={s.id}><Card className="flex flex-col gap-2">
                <div className="flex flex-wrap items-center gap-2">
                  <span className="t-label text-[var(--text-muted)]">{i + 1}</span>
                  <select disabled={locked} value={s.kind} onChange={(e) => setSection(i, { kind: e.target.value as any })} className="h-9 min-w-0 max-w-full rounded-[var(--radius)] border border-[var(--input)] bg-[var(--surface)] px-2 t-body" aria-label="Section kind">{KINDS.map((k) => <option key={k} value={k}>{k === "cta" ? "call to action" : k}</option>)}</select>
                  <input disabled={locked} value={s.purpose} onChange={(e) => setSection(i, { purpose: e.target.value })} placeholder="Purpose of this section, one line" className={cx(input, "min-w-[200px] flex-1")} aria-label="Purpose" />
                  <label className="flex items-center gap-1 t-compact tabular">seconds<input disabled={locked} type="number" min={10} value={s.target_seconds} onChange={(e) => setSection(i, { target_seconds: Number(e.target.value), target_words: Math.round((Number(e.target.value) / 60) * wpm) })} className="h-9 w-20 rounded-[var(--radius)] border border-[var(--input)] bg-[var(--surface)] px-2 t-body" aria-label="Target seconds" /></label>
                  <label className="flex items-center gap-1 t-compact"><input disabled={locked} type="checkbox" className="h-6 w-6" checked={s.ending_point} onChange={(e) => setSection(i, { ending_point: e.target.checked })} />ending point</label>
                  {!final && <span className="flex gap-1"><Button size="sm" variant="ghost" disabled={pending} onClick={() => move(i, -1)} aria-label="Move up">Move up</Button><Button size="sm" variant="ghost" disabled={pending} onClick={() => move(i, 1)} aria-label="Move down">Move down</Button><Button size="sm" variant="ghost" disabled={pending} onClick={() => delSection(i)}>Delete section</Button></span>}
                </div>
                <ul className="flex flex-col gap-1 pl-4">
                  {s.talking_points.map((p, j) => (
                    <li key={p.id} className="flex flex-wrap items-start gap-2">
                      <select disabled={locked} value={p.kind} onChange={(e) => setPoint(i, j, { kind: e.target.value as any })} className="h-9 min-w-0 max-w-full rounded-[var(--radius)] border border-[var(--input)] bg-[var(--surface)] px-2 t-body" aria-label="Point kind">{POINT_KINDS.map((k) => <option key={k} value={k}>{k.replace(/_/g, " ")}</option>)}</select>
                      <textarea disabled={locked} value={p.text} onChange={(e) => setPoint(i, j, { text: e.target.value })} rows={2} className={cx(input, "min-w-[220px] flex-1")} aria-label="Talking point" />
                      {p.kind === "story" && <select disabled={locked} value={p.consent} onChange={(e) => setPoint(i, j, { consent: e.target.value as any })} className={cx("h-9 min-w-0 max-w-full rounded-[var(--radius)] border px-2 t-body", p.consent === "not_a_story" ? "border-[var(--warning-text)]" : "border-[var(--input)] bg-[var(--surface)]")} aria-label="Story consent">{CONSENT.map(([v, l]) => <option key={v} value={v}>{l}</option>)}</select>}
                      <span className="t-metadata text-[var(--text-muted)]">{p.source === "to_find" ? "you supply this" : `from ${p.source.replace(/_/g, " ")}`}</span>
                      {!final && <Button size="sm" variant="ghost" disabled={pending} onClick={() => delPoint(i, j)} aria-label="Delete point">Delete point</Button>}
                    </li>
                  ))}
                  {!final && <li><Button size="sm" variant="ghost" disabled={pending} onClick={() => addPoint(i)}>Add a talking point</Button></li>}
                </ul>
              </Card></li>
            ))}
          </ol>
          {!final && <div><Button size="sm" variant="secondary" disabled={pending} onClick={addSection}>Add a section</Button></div>}
        </>
      )}
      {versions.length > 1 && (
        <details className="t-compact"><summary className="cursor-pointer py-3">Versions ({versions.length})</summary>
          <ul className="mt-1 flex flex-col gap-1">{versions.map((v) => <li key={v.id}>v{v.version} · {v.source === "llm" ? "our system's draft" : "your edit"} · {usDate(v.created_at)}{v.status === "final" ? " · final" : ""}{v.id !== versionId ? <> · <Link className="underline" href={`/write/outline?v=${v.id}`}>open</Link></> : null}</li>)}</ul></details>
      )}
      {final && <StepFooter back={{ href: "/write/brief", label: "Idea Brief" }} next={{ href: "/write/script", label: "write the script" }} />}
    </div>
  );
}
