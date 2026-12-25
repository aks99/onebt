"use client";
import { useBlurSave } from "@/components/ui/useBlurSave";
import Link from "next/link";
import { useState, useTransition } from "react";
import { useRouter } from "next/navigation";
import { Button, Card, StatusBadge, usDate, type PipelineStatus } from "@onebigtalk/ui";
import { removeTarget, trackEvent, updateTarget } from "@/app/(app)/find/events/actions";
import { callTakesApplications } from "@/lib/catalogue/openNow";
import { CALL_STATUS_LABEL } from "@/lib/catalogue/labels";
import { GENERIC_ERROR } from "@/lib/ui/copy";
import { ErrorNote } from "@/components/ui/ErrorNote";
import { InlineConfirm } from "@/components/ui/InlineConfirm";
import { SaveStatus } from "@/components/ui/SaveStatus";

export interface TargetData { eventId: string; priority: number; note: string | null; name: string; city: string | null; country_code: string | null; event_date: string | null; application_status: string; application_deadline: string | null; expired: boolean; appStatus: string | null; applicationId?: string | null; earlier?: { id: string; label: string }[]; appsKnown?: boolean }

export function TargetRow({ t, showDeadline, freeRecordLeft = false }: { t: TargetData; showDeadline: boolean; freeRecordLeft?: boolean }) {
  const [note, setNote] = useState(t.note ?? "");
  const [msg, setMsg] = useState<string | null>(null);
  const [ask, setAsk] = useState<"remove" | "start" | null>(null);
  const [noteSaved, setNoteSaved] = useState<"idle" | "saved" | "error">("idle");
  const [pending, start] = useTransition();
  const router = useRouter();
  const blurSave = useBlurSave();
  // quiet = a save fired by leaving a field; it must not make Start application or Remove busy, or the click that caused the blur is lost.
  const run = (fn: () => Promise<{ ok: boolean; message?: string }>, quiet = false) => { const work = async () => { const r = await fn(); if (quiet) setNoteSaved(r.ok ? "saved" : "error"); setMsg(r.ok ? null : r.message ?? GENERIC_ERROR); if (r.ok) router.refresh(); }; if (quiet) blurSave.save(work); else start(work); };
  const fmt = usDate;
  const days = t.application_deadline ? Math.ceil((new Date(t.application_deadline + "T00:00:00Z").getTime() - Date.now()) / 86400000) : null;
  return (
    <Card className="flex flex-col gap-2" aria-busy={pending || undefined}>
      <div className="flex flex-wrap items-baseline justify-between gap-2">
        <Link href={`/find/events/${t.eventId}`} className="t-section">{t.name}</Link>
        <span className="t-compact text-[var(--text-secondary)]">{[t.city, t.country_code].filter(Boolean).join(", ")}{t.event_date ? ` · event ${fmt(t.event_date)}` : ""}{t.expired ? " · event cancelled or past" : ""}</span>
      </div>
      <div className="flex flex-wrap items-center gap-2 t-compact">
        <label className="flex items-center gap-1">Priority
          <select value={t.priority} onChange={(e) => run(() => updateTarget(t.eventId, { priority: Number(e.target.value) }))} className="h-9 rounded-[var(--radius)] border border-[var(--input)] bg-[var(--surface)] px-2 t-body" aria-label={`Priority for ${t.name}`}><option value={1}>1 apply first</option><option value={2}>2 soon</option><option value={3}>3 maybe</option></select>
        </label>
        <span>call {(CALL_STATUS_LABEL[t.application_status] ?? t.application_status.replace(/_/g, " ")).toLowerCase()}</span>
        {days !== null && <span className="tabular">{days > 1 ? `${days} days to the deadline` : days === 1 ? "deadline tomorrow" : days === 0 ? "deadline today" : "deadline passed"}{showDeadline && t.application_deadline ? ` (${fmt(t.application_deadline)})` : ""}</span>}
        {t.appStatus && <StatusBadge status={t.appStatus as PipelineStatus} />}
      </div>
      <div className="flex flex-col gap-2 sm:flex-row sm:flex-wrap sm:items-center">
        <input value={note} onChange={(e) => { setNote(e.target.value); setNoteSaved("idle"); }} onBlur={() => { if (note !== (t.note ?? "")) run(() => updateTarget(t.eventId, { note }), true); }} placeholder="Private note" className="h-11 shrink-0 rounded-[var(--radius)] border border-[var(--input)] bg-[var(--surface)] px-3 t-body sm:min-w-56 sm:flex-1" aria-label={`Note for ${t.name}`} />
        <div className="flex flex-wrap gap-2">
          {t.appsKnown !== false && !t.appStatus && callTakesApplications(t) && <Button size="sm" loading={pending} aria-expanded={freeRecordLeft ? ask === "start" : undefined} onClick={() => (freeRecordLeft ? setAsk("start") : run(() => trackEvent(t.eventId)))}>Start application</Button>}
          {(t.earlier ?? []).map((a) => <Link key={a.id} href={`/find/applications/${a.id}`} className="inline-flex min-h-10 items-center t-metadata underline">{a.label}</Link>)}
          {t.appStatus && t.applicationId && <Link href={`/find/applications/${t.applicationId}`} className="inline-flex h-10 items-center rounded-[var(--radius)] border border-[var(--border-strong)] px-3 t-compact">Open the application</Link>}
          <Button size="sm" variant="ghost" loading={pending} aria-label={`Remove ${t.name} from Saved events`} aria-expanded={ask === "remove"} onClick={() => setAsk("remove")}>Remove</Button>
        </div>
      </div>
      {ask === "remove" && <InlineConfirm question={`Remove ${t.name} from your Saved events? Its priority and note go with it.${t.appStatus ? " Your application for it stays on the board." : ""}`} yes="Yes, remove it" no="Keep it" busy={pending} onYes={() => { setAsk(null); run(() => removeTarget(t.eventId)); }} onNo={() => setAsk(null)} />}
      {ask === "start" && <InlineConfirm question={`The free plan includes one application record, and starting ${t.name} uses it. Members keep every application. Start this one?`} yes="Yes, start it" no="Not now" busy={pending} onYes={() => { setAsk(null); run(() => trackEvent(t.eventId)); }} onNo={() => setAsk(null)} />}
      <SaveStatus state={blurSave.saving ? "saving" : noteSaved} savedText="✓ Note saved" />
      {msg && <ErrorNote>{msg}</ErrorNote>}
    </Card>
  );
}
