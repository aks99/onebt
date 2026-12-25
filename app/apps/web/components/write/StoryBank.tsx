"use client";
import { useRef, useState, useTransition } from "react";
import { Button, Card } from "@onebigtalk/ui";
import { GuidedHint } from "@/components/ui/GuidedHint";
import { AiActionNote } from "@/components/ui/AiActionNote";
import { aiNote } from "@/lib/ui/copy";
import { LinterNotice, MsgBanner, Notice, PageHead, inputClass, taClass, type LinterFlagItem, type Msg } from "@/components/amplify/shared";
import { savedMark } from "@/lib/ui/serverState";
import { useUnsavedWarning } from "@/components/ui/useUnsavedWarning";
import { STORY_LIMITS, overlongMessage } from "@/lib/phase2b/limits";
import { PLACEMENTS, PLACEMENT_LABELS, STORY_PROMPTS, callPhase2bAi, postPhase2b, type Placement, type StoryCard } from "@/lib/phase2b-client";
import type { PlanState } from "@/lib/access";
import { MembersOnly } from "@/components/workspace/MembersOnly";
import { CoreStories, type BankCard } from "@/components/stories/CoreStories";

const blank = (prompt_key: string, raw_notes = ""): StoryCard => ({ prompt_key, raw_notes, title: "", moment: "", turning_point: "", takeaway: "", placement: "middle" });

// A count that appears once a field is close to its limit (the same numbers the server keeps: lib/phase2b/limits.ts).
function Count({ value, field }: { value: string; field: keyof typeof STORY_LIMITS }) {
  const { max, label } = STORY_LIMITS[field];
  if (value.length < Math.floor(max * 0.8)) return null;
  return <span className={`t-metadata tabular ${value.length >= max ? "text-[var(--warning-text)]" : "text-[var(--text-muted)]"}`} aria-live="polite">{value.length.toLocaleString("en-US")} of {max.toLocaleString("en-US")} characters{value.length >= max ? `. ${label} is at its limit.` : ""}</span>;
}

// A card the AI drafted that could not be saved yet. It stays on screen until it is saved or dismissed.
type Loose = { key: string; generation: string | null; index: number; card: StoryCard; message: string };

// F2.6 Story extraction: typed notes in, editable story cards out. Text only.
// `core` adds the Seven Core Stories section above the prompt card. Absent, the screen is exactly what it was.
export function StoryBank({ talkId, initial, lockedIdea, core }: { talkId: string; initial: StoryCard[]; lockedIdea: string; core?: { access: boolean; plan: PlanState | null; themes: string[] } | null }) {
  const [cards, setCards] = useState<StoryCard[]>(initial);
  const [promptKey, setPromptKey] = useState(STORY_PROMPTS[0].key);
  const [notes, setNotes] = useState("");
  const [editing, setEditing] = useState<StoryCard | null>(null);
  const [msg, setMsg] = useState<Msg>(null); const [ok, setOk] = useState<string | null>(null);
  const [lint, setLint] = useState<{ linterRan?: boolean; flags?: LinterFlagItem[] } | null>(null);
  const [pending, start] = useTransition();
  // What the editor held when it was opened. Different from it means unsaved changes (A2-M7).
  const [baseline, setBaseline] = useState<string | null>(null);
  const [switchTo, setSwitchTo] = useState<StoryCard | "new" | null>(null);
  const [loose, setLoose] = useState<Loose[]>([]);
  const savedOfGeneration = useRef<Record<string, number[]>>({});
  const prompt = STORY_PROMPTS.find((p) => p.key === promptKey)!;
  const fail = (m: string, code = "ERROR") => setMsg({ code, message: m });

  // The last extraction, or a mark of the cards the page opened with. It moves on once cards of an extraction are in the
  // bank: if none could be saved, the next try gets the same cards back and is not charged again.
  const [generation, setGeneration] = useState(() => savedMark(initial.map((c) => c.id ?? c.title)));
  // The generation moves on only when every card of it is in the bank or was dismissed, so nothing is drafted twice (A2-M8).
  const settleGeneration = (gen: string | null, left: Loose[]) => { if (gen && !left.some((l) => l.generation === gen)) setGeneration(gen); };
  const saveCard = async (card: StoryCard) => {
    const long = overlongMessage("story_save", card);
    if (long) return { ok: false as const, code: "TOO_LONG", message: long };
    return postPhase2b<StoryCard>({ kind: "story_save", talkId, ...card });
  };
  const extract = () => { setMsg(null); setOk(null); setLint(null); start(async () => {
    const r = await callPhase2bAi<{ stories: Omit<StoryCard, "prompt_key" | "raw_notes">[] }>("story_extract", talkId, { locked_idea: lockedIdea, prompt_key: promptKey, raw_notes: notes }, generation);
    if (!r.ok) return fail(r.message, r.code);
    const gen = r.generation ?? null;
    setLint({ linterRan: r.linterRan, flags: r.flags });
    const stories = r.data?.stories ?? [];
    if (!stories.length) { settleGeneration(gen, loose); return fail("No story cards came back. Add a little more detail and try again."); }
    const done = (gen && savedOfGeneration.current[gen]) || [];
    const saved: StoryCard[] = [];
    const failedCards: Loose[] = [];
    for (let index = 0; index < stories.length; index++) {
      // The same drafted cards coming back (a retry): the ones already in the bank are not saved a second time.
      if (done.includes(index)) continue;
      const s = stories[index];
      const card: StoryCard = { ...blank(promptKey, notes), ...s };
      const w = await saveCard(card);
      if (w.ok && w.data?.id) saved.push({ ...card, ...w.data });
      if (w.ok && w.data?.id && gen) (savedOfGeneration.current[gen] ??= []).push(index);
      if (!(w.ok && w.data?.id)) {
        const message = (w.ok ? undefined : w.message) ?? "Could not save this story card.";
        failedCards.push({ key: `${gen ?? "g"}:${index}`, generation: gen, index, card, message });
      }
    }
    // Cards of this generation that were left over from the last try are replaced by this try's leftovers.
    const next = [...loose.filter((l) => l.generation !== gen || !gen), ...failedCards];
    setLoose(next);
    if (saved.length) setCards((c) => [...saved, ...c]);
    settleGeneration(gen, next);
    if (failedCards.length > 0) {
      setOk(`${saved.length} of ${stories.length} story card${stories.length === 1 ? "" : "s"} saved. ${failedCards.length} could not be saved. They are below. Save each one, or dismiss it.`);
    } else {
      setOk(`${stories.length} story card${stories.length === 1 ? "" : "s"} added. Edit them to sound like you.`);
    }
  }); };
  const saveLoose = (l: Loose) => { setMsg(null); setOk(null); start(async () => {
    const w = await saveCard(l.card);
    if (!(w.ok && w.data?.id)) { const message = (w.ok ? undefined : w.message) ?? "Could not save this story card."; setLoose((cur) => cur.map((x) => x.key === l.key ? { ...x, message } : x)); return; }
    if (l.generation) (savedOfGeneration.current[l.generation] ??= []).push(l.index);
    setCards((c) => [{ ...l.card, ...w.data } as StoryCard, ...c]);
    const left = loose.filter((x) => x.key !== l.key); setLoose(left); settleGeneration(l.generation, left);
    setOk("Story card saved.");
  }); };
  const dismissLoose = (l: Loose) => { const left = loose.filter((x) => x.key !== l.key); setLoose(left); settleGeneration(l.generation, left); };
  // The editor's fields are locked while a story is being saved (Codex audit, finding 30). The save sends the card
  // as it was at the click and then closes the editor, so anything typed in between was dropped without a word.
  // As a second guard the editor is closed only if it still holds the card that was saved; if it somehow changed,
  // it stays open with the newer text, now pointing at the saved row, so the next save updates it.
  const [savingStory, setSavingStory] = useState(false);
  const editingRef = useRef<StoryCard | null>(null);
  editingRef.current = editing;
  // then: the card to open once this one is saved (the member chose Save when asked about leaving it).
  const save = (then?: StoryCard | "new") => { if (!editing || savingStory) return; const sent = editing; setMsg(null); setOk(null); setSavingStory(true); start(async () => {
    try {
      const r = await saveCard(sent);
      if (!r.ok) { setSwitchTo(null); return fail(r.message, r.code); }
      const saved = { ...sent, ...(r.data ?? {}) } as StoryCard;
      setCards((c) => sent.id ? c.map((x) => x.id === sent.id ? saved : x) : [saved, ...c]);
      if (editingRef.current === sent) {
        setSwitchTo(null);
        if (then) open(then === "new" ? blank(promptKey, notes) : then); else { setEditing(null); setBaseline(null); }
        setOk("Story saved.");
      }
      else { setSwitchTo(null); setEditing((e) => (e ? { ...e, id: saved.id } : e)); setOk("Story saved. The editor has newer changes that are not saved yet."); }
    } finally { setSavingStory(false); }
  }); };
  const open = (card: StoryCard) => { setEditing(card); setBaseline(JSON.stringify(card)); };
  const dirtyStory = !!editing && JSON.stringify(editing) !== baseline;
  useUnsavedWarning(dirtyStory);
  // Choosing another card, or a new one, with unsaved text asks first: Save, Discard or Cancel (A2-M7).
  const goTo = (target: StoryCard | "new") => {
    if (dirtyStory && editing !== target && !(typeof target !== "string" && target.id && target.id === editing?.id)) { setSwitchTo(target); return; }
    open(target === "new" ? blank(promptKey, notes) : target);
  };
  const del = (c: StoryCard) => { if (!window.confirm(`Delete the story "${c.title || "Untitled"}"? This cannot be undone.`)) return; if (!c.id) return setCards((x) => x.filter((y) => y !== c)); start(async () => {
    const r = await postPhase2b({ kind: "story_delete", talkId, id: c.id }); if (!r.ok) return fail(r.message, r.code);
    setCards((x) => x.filter((y) => y.id !== c.id));
  }); };
  const set = (k: keyof StoryCard, v: string) => setEditing((e) => e && { ...e, [k]: v } as StoryCard);

  return (
    <div className="flex flex-col gap-4" aria-busy={pending || undefined}>
      <PageHead title="Story bank">Turn your memories into story cards you can place in the talk. Typed notes only.</PageHead>
      <GuidedHint title="How it works">Pick a prompt, type rough notes, and let our system shape them into cards. Each card is a moment, a turning point and a takeaway. Tag where it might sit: hook, middle, close or backup.</GuidedHint>
      {core && (core.access
        // The section and the list below share one set of cards, so a story saved in either place shows in the other.
        ? <CoreStories talkId={talkId} cards={cards as BankCard[]} themes={core.themes}
            onSaved={(row) => setCards((c) => (c.some((x) => x.id === row.id) ? c.map((x) => (x.id === row.id ? { ...x, ...row } : x)) : [row as StoryCard, ...c]))} />
        : <MembersOnly level={2} plan={core.plan} title="Your 7 core stories" lead="Seven moments most talks are built from, each with a prompt and a card you can edit."
            points={["A prompt for each of the seven", "A draft card from your typed notes"]} />)}
      <Card className="flex flex-col gap-3">
        <label className="flex flex-col gap-1 t-compact">Prompt
          <select className={inputClass} value={promptKey} onChange={(e) => setPromptKey(e.target.value)}>{STORY_PROMPTS.map((p) => <option key={p.key} value={p.key}>{p.label}</option>)}</select>
        </label>
        <p className="t-compact text-[var(--text-secondary)]">{prompt.prompt}</p>
        <label className="flex flex-col gap-1 t-compact">Your raw notes<textarea className={taClass} rows={6} value={notes} maxLength={STORY_LIMITS.raw_notes.max} onChange={(e) => setNotes(e.target.value)} /><Count value={notes} field="raw_notes" /></label>
        <div className="flex flex-wrap gap-2">
          <Button loading={pending} loadingLabel="Drafting" disabled={notes.trim().length < 20 || notes.length > STORY_LIMITS.raw_notes.max} onClick={extract}>Draft story cards with our system</Button>
          <Button variant="secondary" disabled={savingStory} onClick={() => goTo("new")}>Add a card by hand</Button>
        </div>
        <AiActionNote>{aiNote()}</AiActionNote>
        {notes.trim().length < 20 && notes.length > 0 && <p className="t-metadata text-[var(--text-muted)]">Write a few more words (20 characters or more).</p>}
      </Card>
      <MsgBanner msg={msg} what="Story extraction" onClear={() => setMsg(null)} /><Notice text={ok} />
      {lint && <LinterNotice linterRan={lint.linterRan} flags={lint.flags} />}
      {loose.length > 0 && (
        <Card className="flex flex-col gap-2">
          <h2 className="t-section">Not saved yet</h2>
          <p className="t-compact text-[var(--text-secondary)]">These cards were drafted but could not be saved. Nothing was drafted twice and nothing more was used. Save each one, or dismiss it.</p>
          <ul className="grid gap-3 md:grid-cols-2">{loose.map((l) => (
            <li key={l.key}><Card className="flex h-full flex-col gap-2">
              <h3 className="t-body font-medium">{l.card.title || "Untitled"}</h3>
              {l.card.moment && <p className="t-compact">{l.card.moment}</p>}
              {l.card.turning_point && <p className="t-compact text-[var(--text-secondary)]"><strong>Turning point:</strong> {l.card.turning_point}</p>}
              {l.card.takeaway && <p className="t-compact text-[var(--text-secondary)]"><strong>Takeaway:</strong> {l.card.takeaway}</p>}
              <p role="alert" className="t-compact text-[var(--warning-text)]">{l.message}</p>
              <div className="mt-auto flex gap-1"><Button size="sm" className="min-h-11" disabled={pending} onClick={() => saveLoose(l)}>Save this one</Button><Button size="sm" variant="ghost" className="min-h-11" disabled={pending} onClick={() => dismissLoose(l)}>Dismiss</Button></div>
            </Card></li>
          ))}</ul>
        </Card>
      )}
      {switchTo && editing && (
        <div role="group" aria-label="Unsaved story" className="flex flex-wrap items-center gap-2 rounded-[var(--radius)] border border-[var(--border-strong)] bg-[var(--surface-2)] p-3 t-compact">
          <span className="basis-full">You have unsaved changes to this story. What would you like to do?</span>
          <Button size="sm" loading={savingStory} disabled={!editing.title.trim()} onClick={() => save(switchTo)}>Save</Button>
          <Button size="sm" variant="secondary" disabled={savingStory} onClick={() => { const t = switchTo; setSwitchTo(null); open(t === "new" ? blank(promptKey, notes) : t); }}>Discard</Button>
          <Button size="sm" variant="ghost" disabled={savingStory} onClick={() => setSwitchTo(null)}>Cancel</Button>
        </div>
      )}
      {editing && (
        <Card className="flex flex-col gap-2">
          <h2 className="t-section">{editing.id ? "Edit story" : "New story"}</h2>
          <fieldset disabled={savingStory} className="m-0 flex min-w-0 flex-col gap-2 border-0 p-0">
            <legend className="sr-only">Story details</legend>
            <label className="flex flex-col gap-1 t-compact">Title<input className={inputClass} value={editing.title} maxLength={STORY_LIMITS.title.max} onChange={(e) => set("title", e.target.value)} /><Count value={editing.title} field="title" /></label>
            <label className="flex flex-col gap-1 t-compact">The moment<textarea className={taClass} rows={3} value={editing.moment} maxLength={STORY_LIMITS.moment.max} onChange={(e) => set("moment", e.target.value)} /><Count value={editing.moment} field="moment" /></label>
            <label className="flex flex-col gap-1 t-compact">Turning point<textarea className={taClass} rows={2} value={editing.turning_point} maxLength={STORY_LIMITS.turning_point.max} onChange={(e) => set("turning_point", e.target.value)} /><Count value={editing.turning_point} field="turning_point" /></label>
            <label className="flex flex-col gap-1 t-compact">Takeaway<textarea className={taClass} rows={2} value={editing.takeaway} maxLength={STORY_LIMITS.takeaway.max} onChange={(e) => set("takeaway", e.target.value)} /><Count value={editing.takeaway} field="takeaway" /></label>
            <label className="flex flex-col gap-1 t-compact">Placement
              <select className={inputClass} value={editing.placement} onChange={(e) => set("placement", e.target.value as Placement)}>{PLACEMENTS.map((p) => <option key={p} value={p}>{PLACEMENT_LABELS[p]}</option>)}</select>
            </label>
          </fieldset>
          <div className="flex gap-2"><Button disabled={pending || !editing.title.trim()} loading={pending} loadingLabel="Saving" onClick={() => save()}>Save story</Button><Button variant="ghost" disabled={savingStory} onClick={() => setEditing(null)}>Cancel</Button></div>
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
              <div className="mt-auto flex gap-1"><Button size="sm" variant="ghost" className="min-h-11" disabled={savingStory} onClick={() => goTo(c)}>Edit</Button><Button size="sm" variant="ghost" className="min-h-11" onClick={() => del(c)}>Delete</Button></div>
            </Card></li>
          ))}
        </ul>
      )}
    </div>
  );
}
