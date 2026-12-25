"use client";
import { useEffect, useRef, useState } from "react";
import Link from "next/link";
import { Button } from "@onebigtalk/ui";
import { AiActionNote } from "@/components/ui/AiActionNote";
import { InlineConfirm } from "@/components/ui/InlineConfirm";
import { useUnsavedWarning } from "@/components/ui/useUnsavedWarning";
import { CopyButton, MsgBanner, Notice, inputClass, taClass, type Msg } from "@/components/amplify/shared";
import { DraftDisclosure } from "@/components/workspace/DraftDisclosure";
import { StoryCardFields } from "@/components/stories/StoryCardFields";
import { aiNote } from "@/lib/ui/copy";
import { safeHttpUrl } from "@/lib/security/safeUrl";
import { cardFromDraft, type CoreStory } from "@/lib/workspace/stories";
import type { WhatsNewRow } from "@/lib/workspace/queries";
import { addUpdate, archiveUpdate, editUpdate, saveDraftToBank, turnIntoStory } from "@/app/(app)/journey/whats-new/actions";
import { STATUS_WORDS, UPDATE_BODY_MAX, UPDATE_KINDS, isUpdateKind, kindLabel, type UpdateKind } from "./kinds";

type Fields = { kind: UpdateKind; body: string; happenedOn: string; link: string };
const LOST = { code: "TRY_AGAIN", message: "We could not read the answer. Try again." };
const emptyFields = (): Fields => ({ kind: "update", body: "", happenedOn: "", link: "" });

// Adds or edits one update. The typed text stays in the boxes until the server says it is saved.
function UpdateForm({ legend, initial, submit, submitLabel, onDone, onCancel }: {
  legend: string; initial: Fields; submit: (f: Fields) => Promise<{ ok: true } | { ok: false; code: string; message: string }>; submitLabel: string; onDone: () => void; onCancel?: () => void;
}) {
  const [f, setF] = useState<Fields>(initial);
  const [msg, setMsg] = useState<Msg>(null); const [saving, setSaving] = useState(false);
  const busy = useRef(false);
  const dirty = JSON.stringify(f) !== JSON.stringify(initial);
  useUnsavedWarning(dirty);
  const go = async (e: React.FormEvent) => {
    e.preventDefault();
    if (busy.current) return; busy.current = true; setSaving(true); setMsg(null);
    try {
      const r = await submit(f);
      if (!r.ok) return setMsg({ code: r.code, message: r.message });
      setF(initial); onDone();
    } catch { setMsg(LOST); } finally { busy.current = false; setSaving(false); }
  };
  return (
    <form onSubmit={go} className="paper flex min-w-0 flex-col gap-3 rounded-[var(--radius)] border border-[var(--border)] p-3 sm:p-4">
      <label className="flex flex-col gap-1 t-compact">{legend}
        <textarea className={`${taClass} t-editor-body`} rows={4} value={f.body} maxLength={UPDATE_BODY_MAX} onChange={(e) => setF({ ...f, body: e.target.value })} />
      </label>
      <div className="grid gap-3 sm:grid-cols-3">
        <label className="flex min-w-0 flex-col gap-1 t-compact">Kind
          <select className={inputClass} value={f.kind} onChange={(e) => setF({ ...f, kind: isUpdateKind(e.target.value) ? e.target.value : "other" })}>{UPDATE_KINDS.map((k) => <option key={k.kind} value={k.kind}>{k.label}</option>)}</select>
        </label>
        <label className="flex min-w-0 flex-col gap-1 t-compact">Date (optional)
          <input type="date" className={inputClass} value={f.happenedOn} onChange={(e) => setF({ ...f, happenedOn: e.target.value })} />
        </label>
        <label className="flex min-w-0 flex-col gap-1 t-compact">Link (optional)
          <input type="url" inputMode="url" className={inputClass} value={f.link} maxLength={500} onChange={(e) => setF({ ...f, link: e.target.value })} />
        </label>
      </div>
      <p className="t-metadata text-[var(--text-muted)]">A link is kept as you typed it. We never open it.</p>
      <MsgBanner msg={msg} what="Saving this update" onClear={() => setMsg(null)} />
      <div className="flex flex-wrap gap-2">
        <Button type="submit" variant="secondary" className="min-h-11" loading={saving} loadingLabel="Saving" disabled={!f.body.trim()}>{submitLabel}</Button>
        {onCancel && <Button type="button" variant="ghost" className="min-h-11" disabled={saving} onClick={onCancel}>Cancel</Button>}
      </div>
    </form>
  );
}

const pitchText = (c: CoreStory) => [c.title, c.moment, c.turning_point && `Turning point: ${c.turning_point}`, c.takeaway && `Takeaway: ${c.takeaway}`].filter(Boolean).join("\n\n");
const same = (a: CoreStory, b: CoreStory) => JSON.stringify(a) === JSON.stringify(b);

function Item({ item: row, themes, stories, onChange, onRemove, onDirty }: {
  item: WhatsNewRow; themes: string[]; stories: boolean;
  onChange: (row: WhatsNewRow) => void; onRemove: (id: string) => void; onDirty: (id: string, dirty: boolean) => void;
}) {
  // Its story was deleted from the Story Bank (the link is then empty): it is a draft again and can be saved again.
  const item: WhatsNewRow = row.status === "saved" && !row.story_id ? { ...row, status: "drafted" } : row;
  const fromRow = () => { const { card, missing } = cardFromDraft(item.draft, null); return { card: { ...card, raw_notes: item.body, origin: "whats_new" }, missing: Array.isArray(item.draft?.missing) ? missing : [] }; };
  const [{ card: initialCard, missing: initialMissing }] = useState(fromRow);
  const [card, setCard] = useState<CoreStory>(initialCard);
  const [baseline, setBaseline] = useState<CoreStory>(initialCard);
  const [missing, setMissing] = useState<string[]>(initialMissing);
  const [editing, setEditing] = useState(false); const [archiving, setArchiving] = useState(false);
  const [redo, setRedo] = useState<{ card: CoreStory; missing: string[] } | null>(null);
  const [msg, setMsg] = useState<Msg>(null); const [ok, setOk] = useState<string | null>(null); const [note, setNote] = useState<string | null>(null);
  const [work, setWork] = useState<"draft" | "save" | "archive" | null>(null);
  const busy = useRef(false);
  const dirty = !same(card, baseline);
  const dirtyRef = useRef(dirty); dirtyRef.current = dirty;
  useEffect(() => { onDirty(item.id, dirty); }, [item.id, dirty]); // eslint-disable-line react-hooks/exhaustive-deps

  const run = async (kind: "draft" | "save" | "archive", fn: () => Promise<void>) => {
    if (busy.current) return; busy.current = true; setWork(kind); setMsg(null); setOk(null);
    try { await fn(); } catch { setMsg(LOST); } finally { busy.current = false; setWork(null); }
  };
  const draft = () => run("draft", async () => {
    const r = await turnIntoStory(item.id);
    if (!r.ok || !r.data) return setMsg(r.ok ? LOST : { code: r.code, message: r.message });
    setNote(r.data.notice); onChange(r.data.item);
    const next = { card: { ...r.data.card, raw_notes: item.body }, missing: r.data.missing };
    // A new draft never replaces card text the member has already changed.
    if (dirtyRef.current) setRedo(next); else { setCard(next.card); setBaseline(next.card); setMissing(next.missing); }
  });
  const save = () => run("save", async () => {
    const sent = card;
    const r = await saveDraftToBank(item.id, sent);
    if (!r.ok || !r.data) return setMsg(r.ok ? LOST : { code: r.code, message: r.message });
    setBaseline(sent);
    if (r.data.item) onChange(r.data.item); else onChange({ ...item, status: "saved", story_id: r.data.storyId });
    setOk(r.data.already ? "This one was already in your Story Bank." : "Saved to your Story Bank.");
  });
  const archive = () => run("archive", async () => {
    const r = await archiveUpdate(item.id);
    if (!r.ok) { setArchiving(false); return setMsg({ code: r.code, message: r.message }); }
    onRemove(item.id);
  });

  const url = safeHttpUrl(item.link);
  const drafted = item.status === "drafted" || (item.status === "saved" && !!item.draft);
  return (
    <li className="flex min-w-0 flex-col gap-3 rounded-[var(--radius)] border border-[var(--border)] bg-[var(--surface)] p-3 sm:p-4">
      <div className="flex flex-wrap items-center gap-x-3 gap-y-1">
        <span className="t-label tracking-wide">{STATUS_WORDS[item.status] ?? item.status}</span>
        <span className="t-metadata text-[var(--text-secondary)]">{kindLabel(item.kind)}{item.happened_on ? ` · ${item.happened_on}` : ""}</span>
      </div>
      {editing ? (
        <UpdateForm legend="Edit what happened" submitLabel="Save changes" onCancel={() => setEditing(false)}
          initial={{ kind: item.kind, body: item.body, happenedOn: item.happened_on ?? "", link: item.link ?? "" }}
          submit={async (f) => { const r = await editUpdate(item.id, { kind: f.kind, body: f.body, happenedOn: f.happenedOn || null, link: f.link || null }); if (r.ok && r.data) onChange(r.data); return r.ok ? { ok: true } : r; }}
          onDone={() => setEditing(false)} />
      ) : (
        <>
          <p className="t-body whitespace-pre-wrap [overflow-wrap:anywhere]">{item.body}</p>
          {url && <p className="t-compact [overflow-wrap:anywhere]"><a href={url} target="_blank" rel="noopener noreferrer" className="underline underline-offset-2">{url}</a></p>}
        </>
      )}
      {item.status === "saved" && stories && <p className="t-compact"><Link href="/write/stories" className="inline-flex min-h-11 items-center underline underline-offset-2">Open your Story Bank</Link></p>}
      {drafted && (
        <DraftDisclosure title={card.title || "Story draft"} summary={item.status === "saved" ? "Saved. You can still copy it." : "Edit it, then save it or copy it."} defaultOpen={item.status === "drafted"}>
          <div className="flex flex-col gap-3">
            {missing.length > 0 && <div role="status"><p className="font-medium">Questions to answer in your own words</p><ul className="list-disc pl-5">{missing.map((m) => <li key={m} className="[overflow-wrap:anywhere]">{m}</li>)}</ul></div>}
            {note && <p role="status" className="text-[var(--warning-text)]">{note}</p>}
            <StoryCardFields card={card} onChange={setCard} themes={themes} showType disabled={work === "save" || item.status === "saved"} />
            <div className="flex flex-wrap gap-2">
              {stories && item.status !== "saved" && <Button variant="secondary" className="min-h-11" loading={work === "save"} loadingLabel="Saving" disabled={!card.title.trim() || work !== null} onClick={save}>Save to my Story Bank</Button>}
              <CopyButton variant="secondary" label="Copy for a pitch" text={pitchText(card)} />
            </div>
          </div>
        </DraftDisclosure>
      )}
      {redo && <InlineConfirm question="You have changed the card. Replace it with the new draft?" yes="Use the draft" no="Keep my text" onYes={() => { setCard(redo.card); setBaseline(redo.card); setMissing(redo.missing); setRedo(null); }} onNo={() => setRedo(null)} />}
      <MsgBanner msg={msg} what="This update" onClear={() => setMsg(null)} />
      <Notice text={ok} />
      {archiving ? (
        <InlineConfirm question="Archive this update? It leaves this list. A story you already saved stays in your Story Bank." yes="Archive it" no="Keep it" busy={work === "archive"} onYes={archive} onNo={() => setArchiving(false)} />
      ) : (
        <div className="flex flex-wrap gap-2">
          {stories && item.status !== "saved" && (
            <Button variant="secondary" className="min-h-11" loading={work === "draft"} loadingLabel="Drafting" disabled={work !== null} onClick={draft}>
              {item.status === "drafted" ? "Draft it again" : "Turn this into a talk story"}
            </Button>
          )}
          {!editing && <Button variant="ghost" className="min-h-11" disabled={work !== null} onClick={() => setEditing(true)}>Edit</Button>}
          <Button variant="ghost" className="min-h-11" disabled={work !== null} onClick={() => setArchiving(true)}>Archive</Button>
        </div>
      )}
      {stories && item.status === "new" && <AiActionNote>{aiNote()}</AiActionNote>}
    </li>
  );
}

export function WhatsNewInbox({ talkId, initial, themes, stories }: { talkId: string; initial: WhatsNewRow[]; themes: string[]; stories: boolean }) {
  const [items, setItems] = useState<WhatsNewRow[]>(initial);
  const [dirty, setDirty] = useState<Record<string, boolean>>({});
  useUnsavedWarning(Object.values(dirty).some(Boolean));
  return (
    <div className="flex flex-col gap-4">
      <UpdateForm legend="What happened?" submitLabel="Add it" initial={emptyFields()} onDone={() => undefined}
        submit={async (f) => {
          const r = await addUpdate(talkId, { kind: f.kind, body: f.body, happenedOn: f.happenedOn || null, link: f.link || null });
          if (r.ok && r.data) { const row = r.data; setItems((cur) => [row, ...cur]); }
          return r.ok ? { ok: true } : r;
        }} />
      <h2 className="t-section">Your updates</h2>
      {items.length === 0 ? <p className="t-body text-[var(--text-secondary)]">Nothing here yet. Note a win, a mention or a change in your life when it happens.</p> : (
        <ul className="flex flex-col gap-3">
          {items.map((it) => (
            <Item key={it.id} item={it} themes={themes} stories={stories}
              onChange={(row) => setItems((cur) => cur.map((x) => (x.id === row.id ? row : x)))}
              onRemove={(id) => { setItems((cur) => cur.filter((x) => x.id !== id)); setDirty((m) => ({ ...m, [id]: false })); }}
              onDirty={(id, d) => setDirty((m) => (m[id] === d ? m : { ...m, [id]: d }))} />
          ))}
        </ul>
      )}
    </div>
  );
}
