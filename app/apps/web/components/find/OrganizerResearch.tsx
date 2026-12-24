"use client";
import { useState, useTransition } from "react";
import { Button, Card } from "@onebigtalk/ui";
import { GuidedHint } from "@/components/ui/GuidedHint";
import { MsgBanner, Notice, PageHead, inputClass, taClass, type Msg } from "@/components/amplify/shared";
import { postPhase2b, type OrganizerResearchRow } from "@/lib/phase2b-client";
import { safeHttpUrl } from "@/lib/security/safeUrl";

export interface LinkOption { id: string; name: string }
const blank = (): OrganizerResearchRow => ({ event_name: "", theme: "", organizer_names: "", past_talks_notes: "", audience_profile: "", angle_fit: "", source_url: "", event_id: null, application_id: null });
const FIELDS: { k: keyof OrganizerResearchRow; label: string; area?: boolean }[] = [
  { k: "event_name", label: "Event name" }, { k: "theme", label: "Theme" }, { k: "organizer_names", label: "Organizer names" },
  { k: "past_talks_notes", label: "Past talks notes", area: true }, { k: "audience_profile", label: "Audience profile", area: true }, { k: "angle_fit", label: "How your angle fits", area: true }, { k: "source_url", label: "Source URL (a page you read yourself)" },
];

// F1.4.4 Organizer research cards: notes you gather by hand from public pages. No crawling.
export function OrganizerResearch({ talkId, initial, applications }: { talkId: string; initial: OrganizerResearchRow[]; applications: LinkOption[] }) {
  const [rows, setRows] = useState(initial); const [editing, setEditing] = useState<OrganizerResearchRow | null>(null);
  const [msg, setMsg] = useState<Msg>(null); const [ok, setOk] = useState<string | null>(null); const [pending, start] = useTransition();
  const save = () => editing && start(async () => {
    const r = await postPhase2b<OrganizerResearchRow>({ kind: "research_save", talkId, ...editing });
    if (!r.ok) return setMsg({ code: r.code ?? "ERROR", message: r.message });
    const saved = { ...editing, ...(r.data ?? {}) };
    setRows((l) => editing.id ? l.map((x) => x.id === editing.id ? saved : x) : [saved, ...l]); setEditing(null); setOk("Research card saved."); setMsg(null);
  });
  const del = (row: OrganizerResearchRow) => window.confirm(`Delete the research card for ${row.event_name || "this event"}? This cannot be undone.`) && start(async () => {
    if (row.id) { const r = await postPhase2b({ kind: "research_delete", talkId, id: row.id }); if (!r.ok) return setMsg({ code: r.code ?? "ERROR", message: r.message }); }
    setRows((l) => l.filter((x) => x !== row));
  });
  return (
    <div className="flex flex-col gap-4" aria-busy={pending || undefined}>
      <div className="flex flex-wrap items-end justify-between gap-3">
        <PageHead title="Organizer research">One card per event: who runs it, what they have featured, and why your angle fits.</PageHead>
        {!editing && <Button onClick={() => setEditing(blank())}>New research card</Button>}
      </div>
      <GuidedHint title="How it works">Read the event's public pages yourself and note what you find. Cards can link to an application. We do not crawl sites or contact organizers for you.</GuidedHint>
      <GuidedHint title="Reminder" compliance>Research helps you tailor an application. It never guarantees acceptance, and each event is an independently organized TEDx event with its own choices.</GuidedHint>
      <MsgBanner msg={msg} what="Research" onClear={() => setMsg(null)} /><Notice text={ok} />
      {editing && (
        <Card className="flex flex-col gap-2">
          {FIELDS.map((f) => (
            <label key={f.k} className="flex flex-col gap-1 t-compact">{f.label}
              {f.area ? <textarea className={taClass} rows={3} value={String(editing[f.k] ?? "")} onChange={(e) => setEditing({ ...editing, [f.k]: e.target.value })} />
                : <input className={inputClass} type={f.k === "source_url" ? "url" : "text"} value={String(editing[f.k] ?? "")} onChange={(e) => setEditing({ ...editing, [f.k]: e.target.value })} />}
            </label>
          ))}
          <label className="flex flex-col gap-1 t-compact">Linked application (optional)
            <select className={inputClass} value={editing.application_id ?? ""} onChange={(e) => setEditing({ ...editing, application_id: e.target.value || null })}>
              <option value="">None</option>{applications.map((a) => <option key={a.id} value={a.id}>{a.name}</option>)}
            </select>
          </label>
          <div className="flex gap-2"><Button disabled={!editing.event_name.trim() || pending} onClick={save}>Save card</Button><Button variant="ghost" onClick={() => setEditing(null)}>Cancel</Button></div>
        </Card>
      )}
      {rows.length === 0 && !editing ? <Card><p className="t-body text-[var(--text-secondary)]">No research cards yet.</p></Card> : (
        <ul className="grid gap-3 md:grid-cols-2">{rows.map((r, i) => (
          <li key={r.id ?? i}><Card className="flex h-full flex-col gap-1 t-compact">
            <h3 className="t-body font-medium">{r.event_name}</h3>
            {r.theme && <p><strong>Theme:</strong> {r.theme}</p>}{r.organizer_names && <p><strong>Organizers:</strong> {r.organizer_names}</p>}
            {r.past_talks_notes && <p className="text-[var(--text-secondary)]"><strong>Past talks:</strong> {r.past_talks_notes}</p>}
            {r.audience_profile && <p className="text-[var(--text-secondary)]"><strong>Audience:</strong> {r.audience_profile}</p>}
            {r.angle_fit && <p className="text-[var(--text-secondary)]"><strong>Angle fit:</strong> {r.angle_fit}</p>}
            {r.application_id && <p className="t-metadata text-[var(--text-muted)]">Linked: {applications.find((a) => a.id === r.application_id)?.name ?? "application"}</p>}
            {safeHttpUrl(r.source_url) && <a href={safeHttpUrl(r.source_url)!} target="_blank" rel="noreferrer" className="underline">Source</a>}
            <div className="mt-auto flex gap-1"><Button size="sm" variant="ghost" className="min-h-11" onClick={() => setEditing(r)}>Edit</Button><Button size="sm" variant="ghost" className="min-h-11" onClick={() => del(r)}>Delete</Button></div>
          </Card></li>))}</ul>
      )}
    </div>
  );
}
