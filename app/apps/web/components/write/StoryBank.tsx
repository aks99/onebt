"use client";
import { useRef, useState, useTransition } from "react";
import { Button, Card } from "@onebigtalk/ui";
import { GuidedHint } from "@/components/ui/GuidedHint";
import { AiActionNote } from "@/components/ui/AiActionNote";
import { aiNote } from "@/lib/ui/copy";
import { LinterNotice, MsgBanner, Notice, PageHead, inputClass, taClass, type LinterFlagItem, type Msg } from "@/components/amplify/shared";
import { savedMark } from "@/lib/ui/serverState";
import { PLACEMENTS, PLACEMENT_LABELS, STORY_PROMPTS, callPhase2bAi, postPhase2b, type Placement, type StoryCard } from "@/lib/phase2b-client";

const blank = (prompt_key: string, raw_notes = ""): StoryCard => ({ prompt_key, raw_notes, title: "", moment: "", turning_point: "", takeaway: "", placement: "middle" });

// F2.6 Story extraction: typed notes in, editable story cards out. Text only.
export function StoryBank({ talkId, initial, lockedIdea }: { talkId: string; initial: StoryCard[]; lockedIdea: string }) {
  const [cards, setCards] = useState<StoryCard[]>(initial);
  const [promptKey, setPromptKey] = useState(STORY_PROMPTS[0].key);
  const [notes, setNotes] = useState("");
  const [editing, setEditing] = useState<StoryCard | null>(null);
  const [msg, setMsg] = useState<Msg>(null); const [ok, setOk] = useState<string | null>(null);
  const [lint, setLint] = useState<{ linterRan?: boolean; flags?: LinterFlagItem[] } | null>(null);
  const [pending, start] = useTransition();
  const prompt = STORY_PROMPTS.find((p) => p.key === promptKey)!;
  const fail = (m: string, code = "ERROR") => setMsg({ code, message: m });

  // The last extraction, or a mark of the cards the page opened with. It moves on once cards of an extraction are in the
  // bank: if none could be saved, the next try gets the same cards back and is not charged again.
  const [generation, setGeneration] = useState(() => savedMark(initial.map((c) => c.id ?? c.title)));
  const extract = () => { setMsg(null); setOk(null); setLint(null); start(async () => {
    const r = await callPhase2bAi<{ stories: Omit<StoryCard, "prompt_key" | "raw_notes">[] }>("story_extract", talkId, { locked_idea: lockedIdea, prompt_key: promptKey, raw_notes: notes }, generation);
    if (!r.ok) return fail(r.message, r.code);
    const used = () => { if (r.generation) setGeneration(r.generation); };
    setLint({ linterRan: r.linterRan, flags: r.flags });
    const stories = r.data?.stories ?? [];
    if (!stories.length) { used(); return fail("No story cards came back. Add a little more detail and try again."); }
    const saved: StoryCard[] = [];
    let failed = 0;
    let lastErr: Msg = null;
    for (const s of stories) {
      const card: StoryCard = { ...blank(promptKey, notes), ...s };
      const w = await postPhase2b<StoryCard>({ kind: "story_save", talkId, ...card });
      if (w.ok && w.data?.id) saved.push({ ...card, ...w.data });
      else {
        failed++;
        lastErr = { code: (w.ok ? undefined : w.code) ?? "SAVE_FAILED", message: (w.ok ? undefined : w.message) ?? "Could not save one or more story cards." };
      }
    }
    if (saved.length) { used(); setCards((c) => [...saved, ...c]); }
    if (failed > 0) {
      setMsg(lastErr ?? { code: "SAVE_FAILED", message: "Some story cards could not be saved." });
      if (saved.length) setOk(`${saved.length} of ${stories.length} story card${stories.length === 1 ? "" : "s"} saved. ${failed} could not be saved.`);
    } else {
      setOk(`${saved.length} story card${saved.length === 1 ? "" : "s"} added. Edit them to sound like you.`);
    }
  }); };
  // The editor's fields are locked while a story is being saved (Codex audit, finding 30). The save sends the card
  // as it was at the click and then closes the editor, so anything typed in between was dropped without a word.
  // As a second guard the editor is closed only if it still holds the card that was saved; if it somehow changed,
  // it stays open with the newer text, now pointing at the saved row, so the next save updates it.
  const [savingStory, setSavingStory] = useState(false);
  const editingRef = useRef<StoryCard | null>(null);
  editingRef.current = editing;
  const save = () => { if (!editing || savingStory) return; const sent = editing; setMsg(null); setOk(null); setSavingStory(true); start(async () => {
    try {
      const r = await postPhase2b<StoryCard>({ kind: "story_save", talkId, ...sent });
      if (!r.ok) return fail(r.message, r.code);
      const saved = { ...sent, ...(r.data ?? {}) } as StoryCard;
      setCards((c) => sent.id ? c.map((x) => x.id === sent.id ? saved : x) : [saved, ...c]);
      if (editingRef.current === sent) { setEditing(null); setOk("Story saved."); }
      else { setEditing((e) => (e ? { ...e, id: saved.id } : e)); setOk("Story saved. The editor has newer changes that are not saved yet."); }
    } finally { setSavingStory(false); }
  }); };
  const del = (c: StoryCard) => { if (!window.confirm(`Delete the story "${c.title || "Untitled"}"? This cannot be undone.`)) return; if (!c.id) return setCards((x) => x.filter((y) => y !== c)); start(async () => {
    const r = await postPhase2b({ kind: "story_delete", talkId, id: c.id }); if (!r.ok) return fail(r.message, r.code);
    setCards((x) => x.filter((y) => y.id !== c.id));
  }); };
  const set = (k: keyof StoryCard, v: string) => setEditing((e) => e && { ...e, [k]: v } as StoryCard);

  return (
    <div className="flex flex-col gap-4" aria-busy={pending || undefined}>
      <PageHead title="Story bank">Turn your memories into story cards you can place in the talk. Typed notes only.</PageHead>
      <GuidedHint title="How it works">Pick a prompt, type rough notes, and let AI shape them into cards. Each card is a moment, a turning point and a takeaway. Tag where it might sit: hook, middle, close or backup.</GuidedHint>
      <Card className="flex flex-col gap-3">
        <label className="flex flex-col gap-1 t-compact">Prompt
          <select className={inputClass} value={promptKey} onChange={(e) => setPromptKey(e.target.value)}>{STORY_PROMPTS.map((p) => <option key={p.key} value={p.key}>{p.label}</option>)}</select>
        </label>
        <p className="t-compact text-[var(--text-secondary)]">{prompt.prompt}</p>
        <label className="flex flex-col gap-1 t-compact">Your raw notes<textarea className={taClass} rows={6} value={notes} onChange={(e) => setNotes(e.target.value)} /></label>
        <div className="flex flex-wrap gap-2">
          <Button loading={pending} loadingLabel="Drafting" disabled={notes.trim().length < 20} onClick={extract}>Draft story cards with AI</Button>
          <Button variant="secondary" disabled={savingStory} onClick={() => setEditing(blank(promptKey, notes))}>Add a card by hand</Button>
        </div>
        <AiActionNote>{aiNote()}</AiActionNote>
        {notes.trim().length < 20 && notes.length > 0 && <p className="t-metadata text-[var(--text-muted)]">Write a few more words (20 characters or more).</p>}
      </Card>
      <MsgBanner msg={msg} what="Story extraction" onClear={() => setMsg(null)} /><Notice text={ok} />
      {lint && <LinterNotice linterRan={lint.linterRan} flags={lint.flags} />}
      {editing && (
        <Card className="flex flex-col gap-2">
          <h2 className="t-section">{editing.id ? "Edit story" : "New story"}</h2>
          <fieldset disabled={savingStory} className="m-0 flex min-w-0 flex-col gap-2 border-0 p-0">
            <legend className="sr-only">Story details</legend>
            <label className="flex flex-col gap-1 t-compact">Title<input className={inputClass} value={editing.title} onChange={(e) => set("title", e.target.value)} /></label>
            <label className="flex flex-col gap-1 t-compact">The moment<textarea className={taClass} rows={3} value={editing.moment} onChange={(e) => set("moment", e.target.value)} /></label>
            <label className="flex flex-col gap-1 t-compact">Turning point<textarea className={taClass} rows={2} value={editing.turning_point} onChange={(e) => set("turning_point", e.target.value)} /></label>
            <label className="flex flex-col gap-1 t-compact">Takeaway<textarea className={taClass} rows={2} value={editing.takeaway} onChange={(e) => set("takeaway", e.target.value)} /></label>
            <label className="flex flex-col gap-1 t-compact">Placement
              <select className={inputClass} value={editing.placement} onChange={(e) => set("placement", e.target.value as Placement)}>{PLACEMENTS.map((p) => <option key={p} value={p}>{PLACEMENT_LABELS[p]}</option>)}</select>
            </label>
          </fieldset>
          <div className="flex gap-2"><Button disabled={pending || !editing.title.trim()} loading={pending} loadingLabel="Saving" onClick={save}>Save story</Button><Button variant="ghost" disabled={savingStory} onClick={() => setEditing(null)}>Cancel</Button></div>
        </Card>
      )}
      {cards.length === 0 && !editing ? <Card><p className="t-body text-[var(--text-secondary)]">No stories yet. Start with the turning point prompt.</p></Card> : (
        <ul className="grid gap-3 md:grid-cols-2">
          {cards.map((c, i) => (
            <li key={c.id ?? i}><Card className="flex h-full flex-col gap-2">
              <div className="flex items-start justify-between gap-2"><h3 className="t-body font-medium">{c.title || "Untitled"}</h3><span className="t-metadata rounded bg-[var(--surface-2)] px-2 py-1">{PLACEMENT_LABELS[c.placement]}</span></div>
              {c.moment && <p className="t-compact">{c.moment}</p>}
              {c.turning_point && <p className="t-compact text-[var(--text-secondary)]"><strong>Turning point:</strong> {c.turning_point}</p>}
              {c.takeaway && <p className="t-compact text-[var(--text-secondary)]"><strong>Takeaway:</strong> {c.takeaway}</p>}
              <div className="mt-auto flex gap-1"><Button size="sm" variant="ghost" className="min-h-11" disabled={savingStory} onClick={() => setEditing(c)}>Edit</Button><Button size="sm" variant="ghost" className="min-h-11" onClick={() => del(c)}>Delete</Button></div>
            </Card></li>
          ))}
        </ul>
      )}
    </div>
  );
}
