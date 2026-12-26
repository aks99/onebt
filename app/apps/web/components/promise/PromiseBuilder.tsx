"use client";
import { useRef, useState } from "react";
import Link from "next/link";
import { Gate, gateFor } from "@/components/Gate";
import { AiActionNote } from "@/components/ui/AiActionNote";
import { StepFooter } from "@/components/ui/StepFooter";
import { SentenceBuilder, type SentenceValue } from "@/components/workspace/SentenceBuilder";
import { aiNote } from "@/lib/ui/copy";
import { TEMPLATES, isComplete } from "@/lib/workspace/sentences";
import type { SentenceKey } from "@/lib/workspace/types";
import { saveSentence, suggestSentence } from "@/app/(app)/find/promise/actions";

// The first three sentences (plan 5.1): the promise, what sets the talk apart, and the answer at a party.

const CARDS: { key: "promise" | "divergent" | "party"; title: string; freeform: string; lead: string }[] = [
  { key: "promise", title: "Speaker Promise", freeform: "Your Speaker Promise, in your own words", lead: "Who you help and what changes for them." },
  { key: "divergent", title: "Divergent Talk Line", freeform: "Your Divergent Talk Line, in your own words", lead: "What most speakers say, and what you show instead." },
  { key: "party", title: "Say it at a party in 10 seconds", freeform: "Your answer, in your own words", lead: "" },
];
const EMPTY: SentenceValue = { parts: {}, sentence: "", mode: "builder", source: "member" };
const NUMBER = ["None", "One", "Two", "Three"];

function Card({ talkId, k, title, freeform, lead, saved, wpm, onDone }: { talkId: string; k: SentenceKey; title: string; freeform: string; lead: string; saved: SentenceValue | null; wpm: number | null; onDone: (done: boolean) => void }) {
  const spec = TEMPLATES[k];
  const generation = useRef<string | undefined>(undefined);
  const [notes, setNotes] = useState<string[]>([]);
  const [notice, setNotice] = useState<string | null>(null);
  const [gate, setGate] = useState<{ code: string; message: string } | null>(null);
  const g = gate ? gateFor(gate.code, gate.message, "Suggested wording") : null;
  return (
    <section aria-labelledby={`card-${k}`} className="flex flex-col gap-3 rounded-[var(--radius-card)] border border-[var(--border)] bg-[var(--surface)] p-4 sm:p-6">
      <h2 id={`card-${k}`} className="t-section">{title}</h2>
      {lead && <p className="t-compact text-[var(--text-secondary)]">{lead}</p>}
      <SentenceBuilder
        template={spec} initial={saved ?? EMPTY} freeformLabel={freeform} maxWords={spec.maxWords} wpm={k === "party" ? wpm : undefined} hint={spec.hint}
        tools={{ talkId, fieldKey: `sentence.${k}` }}
        onSave={async (v) => {
          const r = await saveSentence(talkId, k, v);
          if (r.ok) onDone(isComplete(k, v.parts, v.mode, v.sentence));
          return r.ok ? { ok: true } : { ok: false, message: r.message };
        }}
        onSuggest={spec.freeformOnly ? undefined : async (typed) => {
          setGate(null); setNotice(null);
          const r = await suggestSentence(talkId, k, typed, generation.current);
          if (!r.ok) {
            if (gateFor(r.code, r.message, "Suggested wording")) { setGate({ code: r.code, message: r.message }); return { ok: false, message: "Not available right now." }; }
            return { ok: false, message: r.message };
          }
          generation.current = r.data?.generation;
          setNotes(r.data?.notes ?? []); setNotice(r.data?.notice ?? null);
          return { ok: true, parts: r.data?.parts ?? {} };
        }}
      />
      {g && <Gate {...g} onNotNow={() => setGate(null)} />}
      {notice && <p role="status" className="t-metadata rounded-[var(--radius)] bg-[var(--surface-2)] p-3 text-[var(--text-secondary)]">{notice}</p>}
      {notes.length > 0 && (
        <div className="t-compact text-[var(--text-secondary)]">
          <p className="t-label">What our system could not find in your material</p>
          <ul className="list-disc pl-5 [overflow-wrap:anywhere]">{notes.map((n) => <li key={n}>{n}</li>)}</ul>
        </div>
      )}
      {!spec.freeformOnly && <AiActionNote>{aiNote({ keeps: "Your own words are kept." })}</AiActionNote>}
    </section>
  );
}

export function PromiseBuilder({ talkId, wpm, saved }: { talkId: string; wpm: number | null; saved: Partial<Record<SentenceKey, SentenceValue & { complete?: boolean }>> }) {
  const [done, setDone] = useState<Record<string, boolean>>(() => Object.fromEntries(CARDS.map((c) => [c.key, !!saved[c.key]?.complete])));
  const count = CARDS.filter((c) => done[c.key]).length;
  return (
    <div className="flex flex-col gap-4">
      <p role="status" className="t-compact text-[var(--text-secondary)]">{count === 0 ? "None of the three is finished yet." : count === CARDS.length ? "All three are finished." : `${NUMBER[count]} of the three ${count === 1 ? "is" : "are"} finished.`}</p>
      {CARDS.map((c) => (
        <Card key={c.key} talkId={talkId} k={c.key} title={c.title} freeform={c.freeform} lead={c.lead} saved={saved[c.key] ?? null} wpm={wpm}
          onDone={(d) => setDone((s) => ({ ...s, [c.key]: d }))} />
      ))}
      <section aria-labelledby="where-this-goes" className="flex flex-col gap-3 rounded-[var(--radius-card)] border border-[var(--border)] bg-[var(--surface)] p-4 sm:p-6">
        <h2 id="where-this-goes" className="t-section">Where this goes</h2>
        <p className="t-compact text-[var(--text-secondary)]">Your sentences are context for the drafts our system writes for you. They are never quoted as a sales line.</p>
        <ul className="flex flex-col gap-1 t-body">
          <li><Link href="/find/pitch" className="inline-flex min-h-11 items-center underline underline-offset-2">Pitch Pack drafts</Link></li>
          <li><Link href="/amplify/launch" className="inline-flex min-h-11 items-center underline underline-offset-2">Bio rewrites</Link></li>
          <li><Link href="/find/avatar" className="inline-flex min-h-11 items-center underline underline-offset-2">Organizer and audience profile</Link></li>
          <li><Link href="/journey/scorecard" className="inline-flex min-h-11 items-center underline underline-offset-2">Your Readiness Scorecard</Link></li>
        </ul>
      </section>
      <StepFooter back={{ href: "/find/idea-lab", label: "Idea Lab" }} next={{ href: "/find/events", label: "Event Finder" }} />
    </div>
  );
}
