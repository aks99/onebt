"use client";
import { useUnsavedWarning } from "@/components/ui/useUnsavedWarning";
import { fingerprint, savedMark } from "@/lib/ui/serverState";
import { useRef, useState, useTransition } from "react";
import { createSaveQueue } from "@/lib/phase2-client";
import { Button, Card } from "@onebigtalk/ui";
import { GuidedHint } from "@/components/ui/GuidedHint";
import { AiActionNote } from "@/components/ui/AiActionNote";
import { aiNote, GENERIC_ERROR } from "@/lib/ui/copy";
import { LinterNotice, MsgBanner, Notice, PageHead, inputClass, taClass, type LinterFlagItem, type Msg } from "@/components/amplify/shared";
import { TEDX_REMINDER, callPhase2bAi, postPhase2b, type TitleCandidate } from "@/lib/phase2b-client";

// F2.14 Catchphrase & title workshop. Compliance reminder is always visible, in either UI mode.
export function TitleWorkshop({ talkId, updatedAt = null, lockedIdea, initialCandidates, initialWinner }: { talkId: string; updatedAt?: string | null; lockedIdea: string; initialCandidates: TitleCandidate[]; initialWinner: { title: string; catchphrase: string } | null }) {
  const queue = useRef(createSaveQueue(updatedAt, (kind, id, payload) => postPhase2b({ ...payload, kind, talkId: id }))).current;
  const [cands, setCands] = useState<TitleCandidate[]>(initialCandidates);
  const [winner, setWinner] = useState(initialWinner);
  const [audience, setAudience] = useState(""); const [notes, setNotes] = useState("");
  const [msg, setMsg] = useState<Msg>(null); const [ok, setOk] = useState<string | null>(null);
  const [lint, setLint] = useState<{ linterRan?: boolean; flags?: LinterFlagItem[] } | null>(null);
  const [pending, start] = useTransition();
  const fail = (m: string, code = "ERROR") => setMsg({ code, message: m });
  const [saved, setSaved] = useState(() => fingerprint({ cands: initialCandidates, winner: initialWinner }));
  const dirty = fingerprint({ cands, winner }) !== saved;
  useUnsavedWarning(dirty);
  // The shortlist a new generation replaces: the id it came with, or a mark of the saved one the page opened with.
  const [generation, setGeneration] = useState(() => savedMark(initialCandidates));
  const upd = (i: number, patch: Partial<TitleCandidate>) => {
    const cur = cands[i];
    const next = cands.map((x, j) => j === i ? { ...x, ...patch } : x);
    setCands(next);
    if (cur && winner && winner.title === cur.title && winner.catchphrase === cur.catchphrase) {
      const updated = next[i];
      setWinner({ title: updated.title, catchphrase: updated.catchphrase });
    }
  };
  const persist = (list: TitleCandidate[], w: { title: string; catchphrase: string } | null, done: string, onSuccess?: () => void) => {
    setMsg(null); setOk(null);
    start(async () => {
      const r = await queue.save("title_save", talkId, { candidates: list, winner_title: w?.title ?? "", winner_catchphrase: w?.catchphrase ?? "" });
      if (!r.ok) return fail(r.message ?? GENERIC_ERROR, r.code);
      onSuccess?.();
      setSaved(fingerprint({ cands: list, winner: w }));
      setOk(done);
    });
  };
  const generate = () => { setMsg(null); setOk(null); setLint(null); start(async () => {
    const r = await callPhase2bAi<{ candidates: TitleCandidate[] }>("title_workshop", talkId, { locked_idea: lockedIdea, audience, notes }, generation);
    if (!r.ok) return fail(r.message, r.code);
    if (r.generation) setGeneration(r.generation);
    setLint({ linterRan: r.linterRan, flags: r.flags });
    const list = r.data?.candidates ?? []; if (!list.length) return fail("No ideas came back. Add an audience or angle note and try again.");
    setCands(list); setOk("Ideas ready. Edit freely, then pick a winner.");
  }); };

  return (
    <div className="flex flex-col gap-4" aria-busy={pending || undefined}>
      <PageHead title="Titles and catchphrase">Shape a short title and one catchphrase for your locked idea.</PageHead>
      <GuidedHint title="TEDx reminder" compliance>{TEDX_REMINDER}</GuidedHint>
      <GuidedHint title="How it works">Tell us who you are speaking to and the angle you like. Draft a shortlist, edit the wording, and choose one winner. Short, concrete and curious beats clever.</GuidedHint>
      {!lockedIdea && <Card><p className="t-compact text-[var(--text-secondary)]">Lock an idea in the Idea Lab first so the titles have something to work from.</p></Card>}
      <Card className="flex flex-col gap-3">
        <label className="flex flex-col gap-1 t-compact">Audience<input className={inputClass} value={audience} onChange={(e) => setAudience(e.target.value)} placeholder="e.g. students, local business owners" /></label>
        <label className="flex flex-col gap-1 t-compact">Angle or notes<textarea className={taClass} rows={3} value={notes} onChange={(e) => setNotes(e.target.value)} /></label>
        <div className="flex flex-col gap-1"><div><Button loading={pending} loadingLabel="Drafting" disabled={!lockedIdea} onClick={generate}>Draft titles with our system</Button></div><AiActionNote>{aiNote()}</AiActionNote></div>
      </Card>
      <MsgBanner msg={msg} what="Title workshop" onClear={() => setMsg(null)} /><Notice text={ok} />
      {lint && <LinterNotice linterRan={lint.linterRan} flags={lint.flags} />}
      {winner && <Card milestone><p className="t-label text-[var(--text-muted)]">WINNER</p><p className="t-title">{winner.title}</p><p className="t-body text-[var(--text-secondary)]">{winner.catchphrase}</p></Card>}
      {cands.length > 0 && (
          <ul className="grid gap-3 md:grid-cols-2">
            {cands.map((c, i) => {
              const isWin = winner?.title === c.title && winner?.catchphrase === c.catchphrase;
              return (
                <li key={i}><Card className="flex h-full flex-col gap-2">
                  <label className="flex flex-col gap-1 t-compact">Title<input className={inputClass} value={c.title} onChange={(e) => upd(i, { title: e.target.value })} /></label>
                  <label className="flex flex-col gap-1 t-compact">Catchphrase<input className={inputClass} value={c.catchphrase} onChange={(e) => upd(i, { catchphrase: e.target.value })} /></label>
                  <p className="t-compact text-[var(--text-secondary)]">Angle: {c.angle}</p>
                  <p className={`t-metadata ${c.tedx_compliant ? "text-[var(--success-text)]" : "text-[var(--danger-text)]"}`}>{c.tedx_compliant ? "✓ Fits TEDx naming guidance" : "! Check TEDx naming guidance before using"}</p>
                  {c.notes && <p className="t-metadata text-[var(--text-muted)]">{c.notes}</p>}
                  <div className="mt-auto flex gap-1">
                    <Button size="sm" variant={isWin ? "milestone" : "secondary"} className="min-h-11" disabled={pending} onClick={() => { const w = { title: c.title, catchphrase: c.catchphrase }; persist(cands, w, "Winner saved.", () => setWinner(w)); }}>{isWin ? "Winner" : "Select as winner"}</Button>
                    <Button size="sm" variant="ghost" className="min-h-11" onClick={() => { setCands((l) => l.filter((_, j) => j !== i)); if (isWin) setWinner(null); }}>Remove</Button>
                  </div>
                </Card></li>
              );
            })}
          </ul>
      )}
      {/* The save stays on screen whenever there is something to save, including an emptied shortlist: removing the
          last candidate is a change like any other, and without this button it could never be saved and the removed
          candidate (and its winner) came back on reload (Codex audit, finding 32). */}
      {(cands.length > 0 || dirty) && (
        <div className="flex flex-wrap items-center gap-2">
          {cands.length === 0 && <p className="t-compact text-[var(--text-secondary)]">No candidates left. Save to clear your saved shortlist{initialWinner ? " and its winner" : ""}, or generate new ideas.</p>}
          <Button variant="secondary" loading={pending} onClick={() => persist(cands, winner, cands.length === 0 ? "Shortlist cleared." : "Shortlist saved.")}>Save shortlist</Button>
          {dirty && <span role="status" className="t-metadata text-[var(--warning-text)]">Unsaved changes.</span>}
        </div>
      )}
    </div>
  );
}
