"use client";
import { useUnsavedWarning } from "@/components/ui/useUnsavedWarning";
import { fingerprint, savedMark } from "@/lib/ui/serverState";
import { useRef, useState, useTransition } from "react";
import { Button, Card } from "@onebigtalk/ui";
import { InlineConfirm } from "@/components/ui/InlineConfirm";
import { GENERIC_ERROR } from "@/lib/ui/copy";
import { createSaveQueue, postAi, type PodcastPitch } from "@/lib/phase2-client";
import { ComplianceNote, CopyButton, LinterNotice, MsgBanner, Notice, PageHead, inputClass, taClass, type LinterFlagItem, type Msg } from "./shared";

// F4.9 Long-form article draft and five podcast pitch emails.
export function ArticlePitches({ talkId, initialTitle, initialBody, initialPitches, updatedAt }: { talkId: string; initialTitle: string; initialBody: string; initialPitches: PodcastPitch[]; updatedAt?: string | null }) {
  const queue = useRef(createSaveQueue(updatedAt)).current;
  const [title, setTitle] = useState(initialTitle); const [body, setBody] = useState(initialBody); const [pitches, setPitches] = useState<PodcastPitch[]>(initialPitches);
  const [msg, setMsg] = useState<Msg>(null); const [ok, setOk] = useState<string | null>(null);
  const [lint, setLint] = useState<{ linterRan?: boolean; flags?: LinterFlagItem[] } | null>(null);
  const [pending, start] = useTransition();
  // Unsaved work (a fresh draft or an edit) is whatever differs from the last saved copy.
  const [saved, setSaved] = useState(() => fingerprint({ title: initialTitle, body: initialBody, pitches: initialPitches }));
  const dirty = fingerprint({ title, body, pitches }) !== saved;
  useUnsavedWarning(dirty);
  // The draft Regenerate would replace: the id it came with, or a mark of the saved work the page opened with.
  const [generation, setGeneration] = useState(() => savedMark(initialBody || initialPitches.length ? { title: initialTitle, body: initialBody, pitches: initialPitches } : null));
  const run = (fn: () => Promise<void>) => { setMsg(null); setOk(null); start(fn); };
  const fail = (r: { code?: string; message?: string }) => setMsg({ code: r.code ?? "ERROR", message: r.message ?? GENERIC_ERROR });
  // The question stays open (busy) while the request runs, then closes whichever way it ends.
  const [ask, setAsk] = useState(false);
  const generate = (confirmed = false) => (!confirmed && dirty && (body || pitches.length)) ? setAsk(true) : run(async () => {
    setLint(null);
    const r = await postAi("article_pitches", talkId, {}, generation); setAsk(false); if (!r.ok) return fail(r);
    if (r.generation) setGeneration(r.generation);
    setLint({ linterRan: r.linterRan, flags: r.flags });
    setTitle(r.output?.article_title ?? ""); setBody(r.output?.article_body ?? ""); setPitches((r.output?.podcast_pitches ?? []) as PodcastPitch[]); setOk("Drafted. Edit anything, then save.");
  });
  const save = () => run(async () => {
    const r = await queue.save("pitch_article", talkId, { article_title: title, article_body: body, podcast_pitches: pitches }); if (!r.ok) return fail(r); setSaved(fingerprint({ title, body, pitches })); setOk("Saved.");
  });
  const upd = (i: number, patch: Partial<PodcastPitch>) => setPitches((p) => p.map((x, j) => (j === i ? { ...x, ...patch } : x)));
  const words = body.trim() ? body.trim().split(/\s+/).length : 0;
  return (
    <div className="flex flex-col gap-4" aria-busy={pending || undefined}>
      <PageHead title="Pitches">Turn the talk into a long-form article and five podcast pitches. Everything is a draft you edit and send yourself.</PageHead>
      <ComplianceNote extra="Audio reuse: a podcast may excerpt your talk only from the official TEDx video under TED's usage rules, so link to it rather than sending files. Never promise TEDx or TED endorsement." />
      <MsgBanner msg={msg} what="Pitch tools" onClear={() => setMsg(null)} />
      <Notice text={ok} />
      {lint && <LinterNotice linterRan={lint.linterRan} flags={lint.flags} />}
      <div className="flex flex-wrap gap-2">
        <Button variant="secondary" loading={pending} onClick={() => generate()}>{body || pitches.length ? "Draft again" : "Draft article and pitches with our system"}</Button>
        <Button loading={pending} disabled={!dirty} onClick={save}>Save</Button>
      </div>
      {ask && <InlineConfirm question="Draft again and replace the unsaved draft on this page?" yes="Yes, replace it" no="No, keep mine" busy={pending} onYes={() => generate(true)} onNo={() => setAsk(false)} />}
      {dirty && <p role="status" className="t-compact text-[var(--warning-text)]">Unsaved changes. Save before leaving this page.</p>}
      <Card className="flex flex-col gap-3">
        <h2 className="t-section">Article draft <span className="t-metadata text-[var(--text-muted)]">{words.toLocaleString("en-US")} words</span></h2>
        <label className="flex flex-col t-metadata">Title<input value={title} onChange={(e) => setTitle(e.target.value)} className={inputClass} /></label>
        <label className="flex flex-col t-metadata">Body<textarea value={body} rows={14} onChange={(e) => setBody(e.target.value)} className={taClass} /></label>
        <div><CopyButton text={`${title}\n\n${body}`} label="Copy article" /></div>
      </Card>
      <section className="flex flex-col gap-3" aria-label="Podcast pitches">
        <h2 className="t-section">Podcast pitch emails</h2>
        {pitches.length === 0 && <p className="t-compact text-[var(--text-secondary)]">No pitches yet. Draft them above.</p>}
        <div className="grid grid-cols-1 gap-3 lg:grid-cols-2">
          {pitches.map((p, i) => (
            <Card key={i} className="flex min-w-0 flex-col gap-2">
              <label className="flex flex-col t-metadata">Show angle {i + 1}<input value={p.show_angle} onChange={(e) => upd(i, { show_angle: e.target.value })} className={inputClass} /></label>
              <label className="flex flex-col t-metadata">Subject<input value={p.subject} onChange={(e) => upd(i, { subject: e.target.value })} className={inputClass} /></label>
              <label className="flex flex-col t-metadata">Email<textarea value={p.email_body} rows={8} onChange={(e) => upd(i, { email_body: e.target.value })} className={taClass} /></label>
              <div className="flex flex-wrap gap-1"><CopyButton text={p.subject} label="Copy subject" /><CopyButton text={p.email_body} label="Copy email" /><CopyButton text={`Subject: ${p.subject}\n\n${p.email_body}`} label="Copy all" /></div>
            </Card>
          ))}
        </div>
      </section>
    </div>
  );
}
