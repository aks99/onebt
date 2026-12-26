"use client";
import { useUnsavedWarning } from "@/components/ui/useUnsavedWarning";
import { fingerprint } from "@/lib/ui/serverState";
import { onRadioGroupKeyDown, radioTabIndex } from "@/lib/ui/radiogroup";
import { useMemo, useRef, useState, useTransition } from "react";
import { Button, Card, cx } from "@onebigtalk/ui";
import { createSaveQueue, mergeChecklist, redactText, slidesReadiness, type ChecklistItem } from "@/lib/phase2-client";
import { GENERIC_ERROR } from "@/lib/ui/copy";
import { CopyButton, MsgBanner, Notice, PageHead, inputClass, taClass, type Msg } from "@/components/amplify/shared";

// F2.13 Slides readiness checklist and F2.16 redaction tool (runs entirely in the browser; nothing is sent anywhere).
export function SlidesRedact({ talkId, initialItems, initialNotes, scriptText, updatedAt }: { talkId: string; initialItems: ChecklistItem[] | null; initialNotes: string; scriptText: string; updatedAt?: string | null }) {
  const queue = useRef(createSaveQueue(updatedAt)).current;
  const [items, setItems] = useState<ChecklistItem[]>(() => mergeChecklist(initialItems)); const [notes, setNotes] = useState(initialNotes);
  const [msg, setMsg] = useState<Msg>(null); const [ok, setOk] = useState<string | null>(null); const [pending, start] = useTransition();
  const [saved, setSaved] = useState(() => fingerprint({ items, notes }));
  const dirty = fingerprint({ items, notes }) !== saved;
  useUnsavedWarning(dirty);
  const ready = slidesReadiness(items);
  const sections = useMemo(() => Array.from(new Set(items.map((i) => i.section))), [items]);
  const patch = (id: string, p: Partial<ChecklistItem>) => { setItems((xs) => xs.map((x) => (x.id === id ? { ...x, ...p } : x))); setOk(null); };
  const save = () => { setMsg(null); setOk(null); start(async () => {
    const r = await queue.save("slides_checklist", talkId, { items, notes });
    if (!r.ok) setMsg({ code: r.code ?? "ERROR", message: r.message ?? GENERIC_ERROR }); else { setSaved(fingerprint({ items, notes })); setOk("Checklist saved."); }
  }); };

  const [source, setSource] = useState<"script" | "paste">(scriptText ? "script" : "paste"); const [pasted, setPasted] = useState("");
  const [o, setO] = useState({ emails: true, phones: true, amounts: true }); const [customRaw, setCustomRaw] = useState("");
  const custom = useMemo(() => customRaw.split(/[\n,]/).map((s) => s.trim()).filter(Boolean), [customRaw]);
  const text = source === "script" ? scriptText : pasted;
  const red = useMemo(() => redactText(text, { ...o, custom }), [text, o, custom]);
  const toggle = "flex min-h-11 items-center gap-2 t-compact";

  return (
    <div className="flex flex-col gap-4" aria-busy={pending || undefined}>
      <PageHead title="Slides & Redact">Check your deck before the event, and strip names, contact details and money from text before you share it. Slides are optional: many strong talks use none.</PageHead>
      <MsgBanner msg={msg} what="Slides checklist" onClear={() => setMsg(null)} />
      <Notice text={ok} />
      <Card className="flex flex-col gap-3">
        <div className="flex flex-wrap items-center justify-between gap-2"><h2 className="t-section">Slides readiness</h2><span className="t-compact tabular text-[var(--text-secondary)]">{ready.done} of {ready.total} checked</span></div>
        <div className="h-2 w-full rounded-full bg-[var(--surface-2)]" role="progressbar" aria-valuenow={ready.percent} aria-valuemin={0} aria-valuemax={100} aria-label="Slides readiness"><div className="h-2 rounded-full bg-[var(--accent-solid)]" style={{ width: `${ready.percent}%` }} /></div>
        {ready.ready && <p className="t-compact text-[var(--success-text)]">All checks done. Your deck is ready for the organizer.</p>}
        {sections.map((s) => (
          <section key={s} aria-label={s}><h3 className="t-label text-[var(--text-muted)]">{s}</h3>
            <ul className="flex flex-col gap-2">{items.filter((i) => i.section === s).map((i) => (
              <li key={i.id} className="rounded-[var(--radius)] border border-[var(--border-subtle)] p-2">
                <label className={cx(toggle, "items-start py-2")}><input type="checkbox" className="mt-0.5 h-5 w-5 shrink-0" checked={i.checked} onChange={(e) => patch(i.id, { checked: e.target.checked })} /><span className={i.checked ? "text-[var(--text-secondary)]" : ""}>{i.label}</span></label>
                <input aria-label={`Note for: ${i.label}`} value={i.note ?? ""} onChange={(e) => patch(i.id, { note: e.target.value })} placeholder="Note (optional)" className={inputClass} />
              </li>))}</ul>
          </section>
        ))}
        <label className="flex flex-col t-metadata">Overall notes<textarea value={notes} rows={3} onChange={(e) => setNotes(e.target.value)} className={taClass} /></label>
        <p className="t-metadata text-[var(--text-secondary)]">Never use TED or TEDx logos on slides. The organizer supplies approved branding if any is needed.</p>
        <div><Button loading={pending} onClick={save}>Save checklist</Button>{dirty && <span role="status" className="t-metadata ml-2 text-[var(--warning-text)]">Unsaved changes.</span>}</div>
      </Card>

      <Card className="flex flex-col gap-3">
        <h2 className="t-section">Redaction tool</h2>
        <p className="t-compact text-[var(--text-secondary)]">Runs in your browser only. Nothing you paste here is uploaded or saved.</p>
        <div className="flex flex-wrap gap-2" role="radiogroup" aria-label="Text source">
          {(() => {
            const opts = [
              { value: "script" as const, disabled: !scriptText, label: "My script" },
              { value: "paste" as const, disabled: false, label: "Paste text" },
            ];
            return opts.map((opt) => (
              <button
                key={opt.value}
                type="button"
                role="radio"
                aria-checked={source === opt.value}
                disabled={opt.disabled}
                tabIndex={radioTabIndex(opts, source, opt.value)}
                onClick={() => setSource(opt.value)}
                onKeyDown={(e) => onRadioGroupKeyDown(e, opts, source, setSource)}
                className={cx("min-h-11 rounded-[var(--radius)] border px-3 t-compact disabled:opacity-60", source === opt.value ? "border-[var(--accent-solid)] bg-[var(--surface-2)] font-medium" : "border-[var(--input)]")}
              >{opt.label}</button>
            ));
          })()}
        </div>
        {source === "paste" && <textarea aria-label="Text to redact" value={pasted} rows={6} onChange={(e) => setPasted(e.target.value)} className={taClass} placeholder="Paste the text to redact" />}
        <div className="flex flex-wrap gap-x-4">
          <label className={toggle}><input type="checkbox" className="h-5 w-5" checked={o.emails} onChange={(e) => setO({ ...o, emails: e.target.checked })} />Emails</label>
          <label className={toggle}><input type="checkbox" className="h-5 w-5" checked={o.phones} onChange={(e) => setO({ ...o, phones: e.target.checked })} />Phone numbers</label>
          <label className={toggle}><input type="checkbox" className="h-5 w-5" checked={o.amounts} onChange={(e) => setO({ ...o, amounts: e.target.checked })} />Dollar amounts</label>
        </div>
        <label className="flex flex-col t-metadata">Names or organizations to remove (comma or line separated)<textarea value={customRaw} rows={2} onChange={(e) => setCustomRaw(e.target.value)} className={taClass} placeholder="Jane Doe, Acme Corp" /></label>
        <p className="t-compact" aria-live="polite">{red.count} item{red.count === 1 ? "" : "s"} redacted.</p>
        <div className="grid grid-cols-1 gap-3 md:grid-cols-2">
          <div className="min-w-0"><p className="t-label text-[var(--text-muted)]">Original</p><pre className="max-h-80 overflow-auto whitespace-pre-wrap break-words rounded-[var(--radius)] bg-[var(--surface-2)] p-3 t-compact">{text || "Nothing to show yet."}</pre></div>
          <div className="min-w-0"><p className="t-label text-[var(--text-muted)]">Redacted</p><pre className="max-h-80 overflow-auto whitespace-pre-wrap break-words rounded-[var(--radius)] bg-[var(--surface-2)] p-3 t-compact">{red.text || "Nothing to show yet."}</pre></div>
        </div>
        <div><CopyButton text={red.text} label="Copy redacted text" /></div>
      </Card>
    </div>
  );
}
