"use client";
import { useRef, useState, useTransition } from "react";
import { fingerprint } from "@/lib/ui/serverState";
import { GENERIC_ERROR } from "@/lib/ui/copy";
import { createSaveQueue } from "@/lib/phase2-client";
import { Button, Card } from "@onebigtalk/ui";
import { useUnsavedWarning } from "@/components/ui/useUnsavedWarning";
import { GuidedHint } from "@/components/ui/GuidedHint";
import { MsgBanner, Notice, PageHead, inputClass, taClass, type Msg } from "@/components/amplify/shared";
import { postPhase2b, type OneSheetContent } from "@/lib/phase2b-client";

// F1.4.5 Speaker one-sheet: a single page you can attach to an application. Text and links only.
// neverSaved: the fields are pre-filled but nothing is stored yet, so a download would be an empty page.
export function OneSheetBuilder({ talkId, updatedAt = null, initial, neverSaved = false }: { talkId: string; updatedAt?: string | null; initial: OneSheetContent; neverSaved?: boolean }) {
  const queue = useRef(createSaveQueue(updatedAt, (kind, id, payload) => postPhase2b({ ...payload, kind, talkId: id }))).current;
  const [unsaved, setUnsaved] = useState(neverSaved);
  const [c, setC] = useState<OneSheetContent>({ ...initial, talk_takeaways: [...initial.talk_takeaways, "", "", ""].slice(0, 3) });
  const [msg, setMsg] = useState<Msg>(null); const [ok, setOk] = useState<string | null>(null); const [pending, start] = useTransition();
  const [saved, setSaved] = useState(() => fingerprint(c));
  const dirty = fingerprint(c) !== saved;
  useUnsavedWarning(dirty);
  const patch = (p: Partial<OneSheetContent>) => { setC((x) => ({ ...x, ...p })); setOk(null); };
  const save = () => start(async () => {
    const r = await queue.save("one_sheet_save", talkId, { content: { ...c, talk_takeaways: c.talk_takeaways.map((t) => t.trim()).filter(Boolean) } });
    if (!r.ok) {
      setMsg({ code: r.code ?? "ERROR", message: r.message ?? GENERIC_ERROR });
      return;
    }
    setMsg(null);
    setSaved(fingerprint(c));
    setUnsaved(false);
    setOk("One-sheet saved.");
  });
  const base = `/api/export/one-sheet/${talkId}`;
  const text = (k: "speaker_name" | "headline" | "contact_email" | "contact_website" | "location", label: string, type = "text") => (
    <label className="flex flex-col gap-1 t-compact">{label}<input className={inputClass} type={type} value={c[k]} onChange={(e) => patch({ [k]: e.target.value })} /></label>);
  return (
    <div className="flex flex-col gap-4" aria-busy={pending || undefined}>
      <PageHead title="Speaker one-sheet">One page for organizers: who you are, your idea and where you have spoken.</PageHead>
      <GuidedHint title="How it works">We pre-fill from your locked idea and prior stages. Edit anything, save, then download a PDF or Markdown copy to attach to applications.</GuidedHint>
      <GuidedHint title="Reminder" compliance>The one-sheet is yours to send. It describes an idea for an independently organized TEDx event and carries no TED or TEDx logo and no promise of acceptance.</GuidedHint>
      <Card className="flex flex-col gap-3">
        {text("speaker_name", "Speaker name")}{text("headline", "Headline")}
        <label className="flex flex-col gap-1 t-compact">Locked idea<textarea className={taClass} rows={2} value={c.locked_idea} onChange={(e) => patch({ locked_idea: e.target.value })} /></label>
        <label className="flex flex-col gap-1 t-compact">Short bio<textarea className={taClass} rows={4} value={c.bio} onChange={(e) => patch({ bio: e.target.value })} /></label>
        {[0, 1, 2].map((i) => <label key={i} className="flex flex-col gap-1 t-compact">Key takeaway {i + 1}<input className={inputClass} value={c.talk_takeaways[i] ?? ""} onChange={(e) => patch({ talk_takeaways: c.talk_takeaways.map((t, j) => j === i ? e.target.value : t) })} /></label>)}
        <label className="flex flex-col gap-1 t-compact">Prior stages (one per line)<textarea className={taClass} rows={4} value={c.prior_stages.join("\n")} onChange={(e) => patch({ prior_stages: e.target.value.split("\n") })} /></label>
        {text("contact_email", "Contact email", "email")}{text("contact_website", "Website", "url")}{text("location", "Location")}
        <div className="flex flex-wrap items-center gap-2">
          <Button loading={pending} loadingLabel="Saving" onClick={save}>Save one-sheet</Button>
          <a href={unsaved ? undefined : `${base}?format=pdf`} aria-disabled={unsaved || undefined} className={`inline-flex h-11 items-center rounded-[var(--radius)] border border-[var(--border-strong)] px-4 t-compact ${unsaved ? "cursor-not-allowed opacity-60" : ""}`}>Download PDF</a>
          <a href={unsaved ? undefined : `${base}?format=md`} aria-disabled={unsaved || undefined} className={`inline-flex h-11 items-center rounded-[var(--radius)] border border-[var(--border-strong)] px-4 t-compact ${unsaved ? "cursor-not-allowed opacity-60" : ""}`}>Download Markdown</a>
        </div>
        {unsaved ? <p className="t-metadata text-[var(--text-muted)]">Not saved yet. Check the pre-filled fields and save once; downloads open after that.</p>
          : dirty && <p className="t-metadata text-[var(--text-muted)]">Save first: downloads use your last saved version.</p>}
      </Card>
      <MsgBanner msg={msg} what="One-sheet" onClear={() => setMsg(null)} /><Notice text={ok} />
    </div>
  );
}
