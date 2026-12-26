"use client";
import { useRef, useState } from "react";
import Link from "next/link";
import { Button } from "@onebigtalk/ui";
import { ErrorNote } from "@/components/ui/ErrorNote";
import { InlineConfirm } from "@/components/ui/InlineConfirm";
import { SentenceBuilder, type SentenceValue } from "@/components/workspace/SentenceBuilder";
import { TEMPLATES, isComplete, wordCount } from "@/lib/workspace/sentences";
import type { FieldSource, SentenceKey } from "@/lib/workspace/types";
import { saveSentence } from "@/app/(app)/find/promise/actions";
import { updateIdeaField } from "@/app/(app)/find/idea-lab/actions";
import { updatePackField } from "@/app/(app)/find/pitch/actions";

// The thesis, hook and bio builders, for other pages to host. Each saves its own blanks. The two that can put their
// sentence into another box do it only on a press, and only with text that was saved from this builder.

export interface BuilderCardSaved { parts: Record<string, string>; sentence: string; mode: "builder" | "freeform"; source: FieldSource }

const EMPTY: SentenceValue = { parts: {}, sentence: "", mode: "builder", source: "member" };

type Last = { sentence: string; source: FieldSource; complete: boolean };

function Card({ talkId, k, saved, initial, freeform, children }: {
  talkId: string; k: SentenceKey; saved: BuilderCardSaved | null; initial?: SentenceValue; freeform: string;
  children?: (s: { last: Last | null; pending: boolean }) => React.ReactNode;
}) {
  const spec = TEMPLATES[k];
  const [last, setLast] = useState<Last | null>(() => (saved?.sentence.trim() ? { sentence: saved.sentence, source: saved.source, complete: isComplete(k, saved.parts, saved.mode, saved.sentence) } : null));
  const [pending, setPending] = useState(false);
  return (
    <section aria-label={spec.label} className="flex flex-col gap-3 rounded-[var(--radius-card)] border border-[var(--border)] bg-[var(--surface)] p-4">
      <h3 className="t-label">{spec.label}</h3>
      <SentenceBuilder
        template={spec} initial={initial ?? (saved ? { ...saved } : EMPTY)} freeformLabel={freeform} maxWords={spec.maxWords}
        tools={{ talkId, fieldKey: `sentence.${k}` }} onPending={setPending}
        onSave={async (v) => {
          const r = await saveSentence(talkId, k, v);
          if (!r.ok) return { ok: false, message: r.message };
          setLast({ sentence: v.sentence, source: v.source, complete: isComplete(k, v.parts, v.mode, v.sentence) });
          return { ok: true };
        }}
      />
      {children?.({ last, pending })}
    </section>
  );
}

export function ThesisBuilderCard({ talkId, saved, prefill }: { talkId: string; saved: BuilderCardSaved | null; prefill?: string }) {
  // With nothing saved, the latest thesis from the idea expansion is offered as text to edit. It is saved only when the member changes it.
  const start: SentenceValue | undefined = !saved && prefill?.trim() ? { parts: {}, sentence: prefill, mode: "freeform", source: "system" } : undefined;
  return <Card talkId={talkId} k="thesis" saved={saved} initial={start} freeform="Your thesis, in your own words" />;
}

function useUse(run: (sentence: string, source: FieldSource) => Promise<{ ok: boolean; message?: string }>, onUsed?: (s: string) => void) {
  const [busy, setBusy] = useState(false);
  const [used, setUsed] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [asking, setAsking] = useState<Last | null>(null);
  const flight = useRef(false);
  async function go(l: Last) {
    if (flight.current) return;
    flight.current = true; setBusy(true); setError(null); setUsed(null); setAsking(null);
    try {
      const r = await run(l.sentence, l.source);
      if (r.ok) { setUsed(l.sentence); onUsed?.(l.sentence); } else setError(r.message ?? "Could not use it just now. Your sentence is still saved here. Try again.");
    } catch { setError("Could not use it just now. Your sentence is still saved here. Try again."); }
    flight.current = false; setBusy(false);
  }
  return { busy, used, error, asking, setAsking, go };
}

function Outcome({ u }: { u: ReturnType<typeof useUse> }) {
  return (
    <>
      {u.error && <ErrorNote>{u.error}</ErrorNote>}
      {u.used && <p role="status" className="t-compact text-[var(--success-text)]">Used. It is now in place, and the sentence stays saved here.</p>}
    </>
  );
}

export function HookBuilderCard({ talkId, ideaId, saved, current, onUsed }: { talkId: string; ideaId: string; saved: BuilderCardSaved | null; current: string; onUsed?: (sentence: string) => void }) {
  const u = useUse((s, src) => updateIdeaField(ideaId, "throughline", s, src === "member" ? "user" : "llm"), onUsed);
  return (
    <Card talkId={talkId} k="hook" saved={saved} freeform="Your idea in one sentence, in your own words">
      {({ last, pending }) => {
        const words = last ? wordCount(last.sentence) : 0;
        const long = !!last && words > 15;
        const ready = !!last && last.complete && !long && !pending;
        const press = () => { if (!last) return; if (current.trim() && current.trim() !== last.sentence.trim()) u.setAsking(last); else void u.go(last); };
        return (
          <div className="flex flex-col gap-2">
            <div><Button size="lg" disabled={!ready || u.busy} loading={u.busy} onClick={press}>Use this sentence</Button></div>
            {long && <p className="t-compact text-[var(--text-secondary)]">Your idea in one sentence can be 15 words or fewer. This one has {words}.</p>}
            {!long && pending && <p className="t-compact text-[var(--text-secondary)]">Finish saving your changes first.</p>}
            {!long && !pending && !ready && <p className="t-compact text-[var(--text-secondary)]">Fill in every blank to use it.</p>}
            {u.asking && <InlineConfirm question="You already have an idea sentence. Replace it with this one?" yes="Replace it" no="Keep mine" busy={u.busy} onYes={() => void u.go(u.asking!)} onNo={() => u.setAsking(null)} />}
            <Outcome u={u} />
          </div>
        );
      }}
    </Card>
  );
}

export function BioBuilderCard({ talkId, packId, currentBio, saved, onUsed }: { talkId: string; packId: string | null; currentBio: string; saved: BuilderCardSaved | null; onUsed?: (sentence: string) => void }) {
  const u = useUse((s, src) => (packId ? updatePackField(packId, "bio_150", s, src) : Promise.resolve({ ok: false, message: "A Pitch Pack is needed first." })), onUsed);
  return (
    <Card talkId={talkId} k="bio" saved={saved} freeform="Your short bio, in your own words">
      {({ last, pending }) => {
        const ready = !!last && last.complete && !pending && !!packId;
        const press = () => { if (!last) return; if (currentBio.trim() && currentBio.trim() !== last.sentence.trim()) u.setAsking(last); else void u.go(last); };
        return (
          <div className="flex flex-col gap-2">
            {packId ? (
              <>
                <div><Button size="lg" disabled={!ready || u.busy} loading={u.busy} onClick={press}>Use as my 150-word bio</Button></div>
                {pending && <p className="t-compact text-[var(--text-secondary)]">Finish saving your changes first.</p>}
              </>
            ) : (
              <p className="t-compact text-[var(--text-secondary)]">A Pitch Pack is needed before this can become your bio. <Link href="/find/pitch" className="inline-flex min-h-11 items-center underline underline-offset-2">Make your Pitch Pack</Link></p>
            )}
            {u.asking && <InlineConfirm question="You already have a 150-word bio. Replace it with this one?" yes="Replace it" no="Keep mine" busy={u.busy} onYes={() => void u.go(u.asking!)} onNo={() => u.setAsking(null)} />}
            <Outcome u={u} />
          </div>
        );
      }}
    </Card>
  );
}
