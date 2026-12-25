"use client";
import { useEffect, useId, useRef, useState } from "react";
import { Button } from "@onebigtalk/ui";
import { AiActionNote } from "@/components/ui/AiActionNote";
import { InlineConfirm } from "@/components/ui/InlineConfirm";
import { useUnsavedWarning } from "@/components/ui/useUnsavedWarning";
import { MsgBanner, Notice, taClass, type Msg } from "@/components/amplify/shared";
import { YourTurn } from "@/components/workspace/YourTurn";
import { aiNote } from "@/lib/ui/copy";
import { STORY_LIMITS } from "@/lib/phase2b/limits";
import { CORE_STORY_TYPES, blankCoreStory, coreCount, coreSlots, type CoreStory } from "@/lib/workspace/stories";
import type { StoryType } from "@/lib/workspace/types";
import { draftStoryFromNotes, saveCoreStory } from "@/app/(app)/write/stories/actions";
import { StoryCardFields } from "./StoryCardFields";

// A story row as the Story bank keeps it: the old fields plus the three the core section adds.
export type BankCard = Omit<CoreStory, "story_type" | "themes" | "origin"> & { story_type?: StoryType | null; themes?: string[]; origin?: string; created_at?: string };

const LOST = { code: "TRY_AGAIN", message: "We could not read the answer. Try again." };
const asCard = (row: BankCard | undefined, type: StoryType): CoreStory =>
  row ? { ...blankCoreStory(type), ...row, story_type: type, themes: row.themes ?? [], origin: row.origin ?? "core_prompt" } : blankCoreStory(type);
const same = (a: CoreStory, b: CoreStory) => JSON.stringify(a) === JSON.stringify(b);
// What the member has put into the card's own text. A new draft must not replace it without asking.
const hasTyped = (c: CoreStory) => !!(c.title.trim() || c.moment.trim() || c.turning_point.trim() || c.takeaway.trim());

function Slot({ talkId, type, label, prompt, row, complete, themes, onSaved, onDirty }: {
  talkId: string; type: StoryType; label: string; prompt: string; row: BankCard | undefined; complete: boolean; themes: string[];
  onSaved: (row: BankCard) => void; onDirty: (type: StoryType, dirty: boolean) => void;
}) {
  const id = useId();
  const [open, setOpen] = useState(false);
  const [card, setCard] = useState<CoreStory>(() => asCard(row, type));
  const [baseline, setBaseline] = useState<CoreStory>(card);
  const [missing, setMissing] = useState<string[]>([]);
  const [generation, setGeneration] = useState<string | undefined>();
  const [pendingDraft, setPendingDraft] = useState<{ card: CoreStory; missing: string[] } | null>(null);
  const [msg, setMsg] = useState<Msg>(null); const [note, setNote] = useState<string | null>(null); const [ok, setOk] = useState<string | null>(null);
  const [drafting, setDrafting] = useState(false); const [saving, setSaving] = useState(false);
  const busy = useRef(false);
  const cardRef = useRef(card); cardRef.current = card;
  const dirty = !same(card, baseline);

  // A story saved or deleted in the list below shows here without a reload, unless the member has unsaved text in this box.
  const seen = useRef(JSON.stringify(row ?? null));
  useEffect(() => {
    const now = JSON.stringify(row ?? null);
    if (now === seen.current) return;
    seen.current = now;
    // The story was deleted below while the member has unsaved text here: the text stays, as a new story.
    if (dirty) { if (!row) setCard((c) => ({ ...c, id: undefined })); return; }
    const next = asCard(row, type); setCard(next); setBaseline(next);
  }, [row, type, dirty]);
  useEffect(() => { onDirty(type, dirty); }, [type, dirty]); // eslint-disable-line react-hooks/exhaustive-deps

  const notes = card.raw_notes;
  const canDraft = notes.trim().length >= 20 && notes.length <= STORY_LIMITS.raw_notes.max;
  const draft = async () => {
    if (busy.current) return; busy.current = true; setDrafting(true); setMsg(null); setNote(null); setOk(null);
    try {
      const r = await draftStoryFromNotes(talkId, { storyType: type, notes, replaces: generation });
      if (!r.ok || !r.data) return setMsg(r.ok ? LOST : { code: r.code, message: r.message });
      const d = r.data;
      setGeneration(d.generation); setNote(d.notice);
      // The draft is only a suggestion: typed text stays unless the member says to replace it.
      if (hasTyped(cardRef.current)) setPendingDraft({ card: d.card, missing: d.missing });
      else { setCard((c) => ({ ...c, ...d.card, id: c.id, raw_notes: c.raw_notes })); setMissing(d.missing); }
    } catch { setMsg(LOST); } finally { busy.current = false; setDrafting(false); }
  };
  const applyDraft = () => { if (!pendingDraft) return; const d = pendingDraft; setCard((c) => ({ ...c, ...d.card, id: c.id, raw_notes: c.raw_notes })); setMissing(d.missing); setPendingDraft(null); };
  const save = async () => {
    if (busy.current) return; busy.current = true; setSaving(true); setMsg(null); setOk(null);
    try {
      const sent = card;
      const r = await saveCoreStory(talkId, sent);
      if (!r.ok || !r.data) return setMsg(r.ok ? LOST : { code: r.code, message: r.message });
      const saved = r.data as BankCard & { id: string };
      seen.current = JSON.stringify(saved);
      const next = asCard(saved, type);
      // Text typed while the save ran is kept, now pointing at the saved row.
      setCard((c) => (same(c, sent) ? next : { ...c, id: saved.id })); setBaseline(next);
      onSaved(saved); setOk("Saved. It is in your Story Bank.");
    } catch { setMsg(LOST); } finally { busy.current = false; setSaving(false); }
  };

  const title = row?.title?.trim();
  return (
    <li className="rounded-[var(--radius)] border border-[var(--border)] bg-[var(--surface)]">
      <button type="button" aria-expanded={open} aria-controls={`${id}-panel`} onClick={() => setOpen((o) => !o)}
        className="flex min-h-11 w-full min-w-0 items-start gap-3 p-3 text-left">
        <span aria-hidden="true" className="t-body w-5 shrink-0">{complete ? "✓" : "○"}</span>
        <span className="flex min-w-0 flex-col">
          <span className="t-body font-medium">{label}{complete ? <span className="sr-only"> (written)</span> : null}</span>
          <span className="t-compact text-[var(--text-secondary)] [overflow-wrap:anywhere]">{title || "Not written yet"}</span>
        </span>
      </button>
      {open && (
        <div id={`${id}-panel`} className="flex flex-col gap-3 border-t border-[var(--border)] p-3">
          <p className="t-lede">{prompt}</p>
          <YourTurn hint="Rough notes are fine. Typed words only.">
            <label className="flex flex-col gap-1 t-compact">Your notes for {label}
              <textarea className={`${taClass} t-editor-body`} rows={5} value={notes} maxLength={STORY_LIMITS.raw_notes.max} onChange={(e) => setCard((c) => ({ ...c, raw_notes: e.target.value }))} />
            </label>
            <div className="flex flex-wrap gap-2">
              <Button variant="secondary" className="min-h-11" loading={drafting} loadingLabel="Drafting" disabled={!canDraft || saving} onClick={draft}>Draft a story card with our system</Button>
            </div>
            <AiActionNote>{aiNote()}</AiActionNote>
            {notes.length > 0 && notes.trim().length < 20 && <p className="t-metadata text-[var(--text-muted)]">Write a few more words (20 characters or more) to ask for a draft. Or fill in the card by hand below.</p>}
          </YourTurn>
          <MsgBanner msg={msg} what="Story drafting" onClear={() => setMsg(null)} />
          {note && <p role="status" className="t-compact text-[var(--warning-text)]">{note}</p>}
          {pendingDraft && <InlineConfirm question="You have already written on this card. Replace it with the new draft?" yes="Use the draft" no="Keep my text" onYes={applyDraft} onNo={() => setPendingDraft(null)} />}
          {missing.length > 0 && (
            <div role="status" className="t-compact"><p className="font-medium">Questions to answer in your own words</p><ul className="list-disc pl-5">{missing.map((m) => <li key={m} className="[overflow-wrap:anywhere]">{m}</li>)}</ul></div>
          )}
          <StoryCardFields card={card} onChange={setCard} themes={themes} disabled={saving} />
          <div className="flex flex-wrap items-center gap-2">
            <Button variant="secondary" className="min-h-11" loading={saving} loadingLabel="Saving" disabled={!card.title.trim() || drafting} onClick={save}>Save story</Button>
            {dirty && <span className="t-metadata text-[var(--text-muted)]">Unsaved edits</span>}
          </div>
          <Notice text={ok} />
        </div>
      )}
    </li>
  );
}

export function CoreStories({ talkId, cards, themes, onSaved }: { talkId: string; cards: BankCard[]; themes: string[]; onSaved: (row: BankCard) => void }) {
  const slots = coreSlots(cards);
  const count = coreCount(cards);
  const [dirtyTypes, setDirtyTypes] = useState<Record<string, boolean>>({});
  const onDirty = (t: StoryType, d: boolean) => setDirtyTypes((m) => (m[t] === d ? m : { ...m, [t]: d }));
  useUnsavedWarning(Object.values(dirtyTypes).some(Boolean));
  const heading = useId();
  return (
    <section aria-labelledby={heading} className="flex flex-col gap-3">
      <div>
        <h2 id={heading} className="t-section">Your 7 core stories</h2>
        <p role="status" className="t-compact text-[var(--text-secondary)]">{count} of 7 core stories</p>
      </div>
      <ul className="flex flex-col gap-2">
        {CORE_STORY_TYPES.map((t) => {
          const slot = slots[t.type];
          return <Slot key={t.type} talkId={talkId} type={t.type} label={t.label} prompt={t.prompt} row={slot?.row as BankCard | undefined} complete={!!slot?.complete} themes={themes} onSaved={onSaved} onDirty={onDirty} />;
        })}
      </ul>
    </section>
  );
}
