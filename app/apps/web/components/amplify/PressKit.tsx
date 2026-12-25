"use client";
import Link from "next/link";
import { useRef, useState, useTransition } from "react";
import { Button, Card } from "@onebigtalk/ui";
import { useUnsavedWarning } from "@/components/ui/useUnsavedWarning";
import { GENERIC_ERROR } from "@/lib/ui/copy";
import { createSaveQueue, type PressKitContent } from "@/lib/phase2-client";
import { ComplianceNote, MsgBanner, Notice, PageHead, inputClass, taClass, type Msg } from "./shared";

// F4.7 Press kit: editor on one side, a clean preview on the other; PDF and Markdown come from the saved copy.
const lines = (s: string) => s.split("\n").map((x) => x.trim()).filter(Boolean);

// neverSaved: the fields are pre-filled but nothing is stored yet, so a download would not match the preview.
export function PressKit({ talkId, initial, neverSaved = false, updatedAt }: { talkId: string; initial: PressKitContent; neverSaved?: boolean; updatedAt?: string | null }) {
  const queue = useRef(createSaveQueue(updatedAt)).current;
  const [unsaved, setUnsaved] = useState(neverSaved);
  const [c, setC] = useState<PressKitContent>(initial);
  const [msg, setMsg] = useState<Msg>(null); const [ok, setOk] = useState<string | null>(null);
  const [pending, start] = useTransition(); const [dirty, setDirty] = useState(false);
  useUnsavedWarning(dirty);
  const set = (patch: Partial<PressKitContent>) => { setC((x) => ({ ...x, ...patch })); setDirty(true); setOk(null); };
  const save = () => { setMsg(null); setOk(null); start(async () => {
    const r = await queue.save("press_kit", talkId, { content: c });
    if (!r.ok) setMsg({ code: r.code ?? "ERROR", message: r.message ?? GENERIC_ERROR }); else { setOk("Press kit saved."); setDirty(false); setUnsaved(false); }
  }); };
  const dl = "inline-flex min-h-11 items-center rounded-[var(--radius)] border border-[var(--border)] px-3 t-compact hover:bg-[var(--surface-2)]";
  return (
    <div className="flex flex-col gap-4" aria-busy={pending || undefined}>
      <PageHead title="Press kit">One page an organizer, host or journalist can use. Link the official video only, and describe the event as an independently organized TEDx event.</PageHead>
      <ComplianceNote />
      <MsgBanner msg={msg} what="Press kit" onClear={() => setMsg(null)} />
      <Notice text={ok} />
      <div className="grid grid-cols-1 gap-4 lg:grid-cols-2">
        <Card className="flex min-w-0 flex-col gap-3">
          <h2 className="t-section">Edit</h2>
          <div className="grid grid-cols-1 gap-2 sm:grid-cols-2">
            <label className="flex flex-col t-metadata">Speaker name<input value={c.speaker_name ?? ""} onChange={(e) => set({ speaker_name: e.target.value })} className={inputClass} /></label>
            <label className="flex flex-col t-metadata">Event name<input value={c.event_name ?? ""} placeholder="TEDxYourCity" onChange={(e) => set({ event_name: e.target.value })} className={inputClass} /></label>
          </div>
          <label className="flex flex-col t-metadata">One-sentence idea<input value={c.one_sentence_idea} onChange={(e) => set({ one_sentence_idea: e.target.value })} className={inputClass} /></label>
          <label className="flex flex-col t-metadata">Bio<textarea value={c.bio} rows={4} onChange={(e) => set({ bio: e.target.value })} className={taClass} /></label>
          <label className="flex flex-col t-metadata">Talk abstract<textarea value={c.abstract} rows={4} onChange={(e) => set({ abstract: e.target.value })} className={taClass} /></label>
          <label className="flex flex-col t-metadata">Pull quotes (one per line)<textarea defaultValue={c.pull_quotes.join("\n")} rows={3} onChange={(e) => set({ pull_quotes: lines(e.target.value) })} className={taClass} /></label>
          <label className="flex flex-col t-metadata">Speaking topics (one per line)<textarea defaultValue={c.speaking_topics.join("\n")} rows={3} onChange={(e) => set({ speaking_topics: lines(e.target.value) })} className={taClass} /></label>
          <label className="flex flex-col t-metadata">Prior stages (one per line)<textarea defaultValue={c.prior_stages.join("\n")} rows={3} onChange={(e) => set({ prior_stages: lines(e.target.value) })} className={taClass} /></label>
          <p className="t-metadata break-all">Official video: {c.official_video_url || "added here once you record the official link"}. <Link href="/amplify/launch" className="underline">{c.official_video_url ? "Change it on Launch" : "Record it on Launch"}</Link></p>
          <div className="grid grid-cols-1 gap-2 sm:grid-cols-2">
            <label className="flex flex-col t-metadata">Contact email<input type="email" value={c.contact_email} onChange={(e) => set({ contact_email: e.target.value })} className={inputClass} /></label>
            <label className="flex flex-col t-metadata">Website (optional)<input inputMode="url" value={c.contact_website ?? ""} onChange={(e) => set({ contact_website: e.target.value })} className={inputClass} /></label>
          </div>
          <div className="flex flex-wrap items-center gap-2">
            <Button loading={pending} onClick={save}>Save press kit</Button>
            <a className={`${dl} ${unsaved ? "cursor-not-allowed opacity-60" : ""}`} aria-disabled={unsaved || undefined} href={unsaved ? undefined : `/api/export/press-kit/${talkId}?format=pdf`}>Download PDF</a>
            <a className={`${dl} ${unsaved ? "cursor-not-allowed opacity-60" : ""}`} aria-disabled={unsaved || undefined} href={unsaved ? undefined : `/api/export/press-kit/${talkId}?format=md`}>Download Markdown</a>
          </div>
          {unsaved ? <p className="t-metadata text-[var(--text-muted)]">Not saved yet. Check the pre-filled fields and save once; downloads open after that.</p>
            : dirty && <p className="t-metadata text-[var(--warning-text)]">Unsaved changes. Downloads use the last saved version.</p>}
        </Card>
        <Card className="min-w-0 break-words" aria-label="Preview">
          <p className="t-label text-[var(--text-muted)]">Preview</p>
          <h2 className="t-title mt-1">{c.speaker_name || "Speaker name"}</h2>
          {c.event_name && <p className="t-compact text-[var(--text-secondary)]">{c.event_name}, an independently organized TEDx event</p>}
          {c.one_sentence_idea && <p className="t-body mt-3 font-medium">{c.one_sentence_idea}</p>}
          {c.bio && <><h3 className="t-label mt-4 text-[var(--text-muted)]">Bio</h3><p className="t-body whitespace-pre-wrap">{c.bio}</p></>}
          {c.abstract && <><h3 className="t-label mt-4 text-[var(--text-muted)]">About the talk</h3><p className="t-body whitespace-pre-wrap">{c.abstract}</p></>}
          {c.pull_quotes.length > 0 && <><h3 className="t-label mt-4 text-[var(--text-muted)]">Pull quotes</h3>{c.pull_quotes.map((q, i) => <blockquote key={i} className="t-body mt-1 border-l-2 border-[var(--accent-solid)] pl-3 italic">{q}</blockquote>)}</>}
          {c.speaking_topics.length > 0 && <><h3 className="t-label mt-4 text-[var(--text-muted)]">Speaking topics</h3><ul className="t-body list-disc pl-5">{c.speaking_topics.map((t, i) => <li key={i}>{t}</li>)}</ul></>}
          {c.prior_stages.length > 0 && <><h3 className="t-label mt-4 text-[var(--text-muted)]">Prior stages</h3><ul className="t-body list-disc pl-5">{c.prior_stages.map((t, i) => <li key={i}>{t}</li>)}</ul></>}
          {c.official_video_url && <p className="t-compact mt-4 break-all">Watch: {c.official_video_url}</p>}
          <p className="t-compact mt-2 break-all text-[var(--text-secondary)]">{[c.contact_email, c.contact_website].filter(Boolean).join(" · ")}</p>
        </Card>
      </div>
    </div>
  );
}
