"use client";
import { callIsOpenNow, callTakesApplications } from "@/lib/catalogue/openNow";
import Link from "next/link";
import { useEffect, useState, useTransition } from "react";
import { useRouter } from "next/navigation";
import { Button, Card, DeadlineChip, cx, usDate } from "@onebigtalk/ui";
import { removeTarget, reportEvent, saveTarget, trackEvent, watchEvent } from "@/app/(app)/find/events/actions";
import { Gate, gateFor } from "@/components/Gate";
import type { MatchResult } from "@/lib/catalogue/matching";
import { EVENT_TYPE_LABEL } from "@/lib/catalogue/labels";
import { GENERIC_ERROR } from "@/lib/ui/copy";
import { ErrorNote } from "@/components/ui/ErrorNote";
import { InlineConfirm } from "@/components/ui/InlineConfirm";

export interface EventCardData {
  id: string; name: string; city: string | null; country_code: string | null; event_date: string | null; event_type: string; theme: string | null;
  application_status: string; application_deadline: string | null; deadline_time: string | null; deadline_timezone: string | null; deadline_timezone_status: "stated" | "inferred" | "unknown";
  last_verified_at: string | null; source: string; curator_verified: boolean; expired: boolean;
}
export interface MemberState { targeted: boolean; tracked: boolean; watched: boolean; applicationId?: string | null; earlier?: { id: string; label: string }[] }

const STATUS_LABEL: Record<string, string> = { open: "OPEN", announced: "OPENS SOON", rolling: "ROLLING", closed: "CLOSED", nomination: "BY NOMINATION", invitation_only: "INVITATION ONLY", stale: "NOT CHECKED RECENTLY", unknown: "STATUS UNKNOWN" };

// S3.4 event row: name, place, date, status, deadline chip, match, three "why" lines, one caution, actions.
// Colour never carries a meaning alone; the status is always a word.
// What a watch will do for this member: the daily job emails once when the event opens, only to a member whose
// reminder emails are on. `emails` says whether that is so; when it is not, the card says why instead of promising.
export interface WatchEmails { remindersOn: boolean; memberAccess: boolean }
export function watchNote(emails: WatchEmails | undefined): "email" | "reminders_off" | "no_access" {
  if (!emails) return "email";
  if (!emails.memberAccess) return "no_access";
  return emails.remindersOn ? "email" : "reminders_off";
}
export function EventCard({ ev, match, state, showDeadline, emails, freeRecordLeft = false }: { ev: EventCardData; match: MatchResult | null; state: MemberState; showDeadline: boolean; emails?: WatchEmails; freeRecordLeft?: boolean }) {
  const [memberTz, setMemberTz] = useState<string | undefined>(undefined);
  useEffect(() => { try { setMemberTz(Intl.DateTimeFormat().resolvedOptions().timeZone); } catch { /* unknown zone: the organizer's time still shows */ } }, []);
  const [msg, setMsg] = useState<{ code: string; message: string } | null>(null);
  const [report, setReport] = useState(false);
  const [reported, setReported] = useState(false);
  // The free plan keeps one application record: Start application asks first, so it is not used by one stray click.
  const [askStart, setAskStart] = useState(false);
  const [pending, start] = useTransition();
  const router = useRouter();
  const run = (fn: () => Promise<{ ok: boolean; code?: string; message?: string }>) => start(async () => { const r = await fn(); if (!r.ok) setMsg({ code: r.code ?? "ERROR", message: r.message ?? GENERIC_ERROR }); else { setMsg(null); router.refresh(); } });
  const note = watchNote(emails);
  // "Tell me when it opens" makes sense only while the call is not open. The same test as the daily job (call_is_accepting).
  const openNow = callIsOpenNow(ev);
  const noApply = !callTakesApplications(ev);
  const fmt = usDate;
  const verifiedDays = ev.last_verified_at ? Math.floor((Date.now() - new Date(ev.last_verified_at).getTime()) / 86400000) : null;
  return (
    <Card className={cx("flex flex-col gap-2", ev.expired && "border-dashed text-[var(--text-secondary)]")} aria-busy={pending || undefined}>
      <div className="flex flex-wrap items-baseline justify-between gap-x-3 gap-y-1">
        <Link href={`/find/events/${ev.id}`} className="t-section">{ev.name}</Link>
        <span className="t-compact text-[var(--text-secondary)]">{[ev.city, ev.country_code].filter(Boolean).join(", ")}{ev.event_date ? ` · ${fmt(ev.event_date)}` : ""} · {EVENT_TYPE_LABEL[ev.event_type] ?? ev.event_type}</span>
      </div>
      <div className="flex flex-wrap items-center gap-2 t-compact">
        <span className={cx("rounded-full border px-2 py-0.5 font-medium", ev.application_status === "open" ? "border-[var(--accent-outline)]" : "border-[var(--border-subtle)] text-[var(--text-secondary)]")}>{ev.expired ? "EVENT CANCELLED OR PAST" : STATUS_LABEL[ev.application_status] ?? ev.application_status}</span>
        {ev.application_deadline && !ev.expired && <DeadlineChip deadline={ev.application_deadline} deadlineTime={ev.deadline_time} organizerTimezone={ev.deadline_timezone} timezoneStatus={ev.deadline_timezone_status} verifiedAt={ev.last_verified_at} sourceType={ev.source === "google_sheet" ? "google_sheet" : "curator"} hidden={!showDeadline} memberTimezone={memberTz} />}
        {verifiedDays !== null && verifiedDays > 60 && <span className="rounded-full border border-[var(--warning-text)] px-2 py-0.5 text-[var(--warning-text)]">Not checked recently: last checked {verifiedDays} days ago</span>}
      </div>
      {match && (
        <div className="t-compact">
          <span className="font-medium tabular">Match: {Math.min(100, Math.round((match.score / 11.5) * 100))} out of 100</span>
          <span className="text-[var(--text-secondary)]"> · Why: {match.why.join("; ")}</span>
          {match.caution && <span className="block text-[var(--warning-text)]">Caution: {match.caution}</span>}
        </div>
      )}
      {msg && (gateFor(msg.code, msg.message, "Saving events") ? <Gate {...gateFor(msg.code, msg.message, "Saving events")!} onNotNow={() => setMsg(null)} /> : <ErrorNote>{msg.message}</ErrorNote>)}
      <div className="flex flex-wrap gap-2">
        {!noApply && (state.tracked ? <Link href={state.applicationId ? `/find/applications/${state.applicationId}` : "/find/applications"} className="inline-flex h-10 items-center rounded-[var(--radius)] border border-[var(--border-strong)] px-3 t-compact">{state.applicationId ? "Application started: open it" : "Application started: open your applications"}</Link> : <Button size="sm" loading={pending} aria-expanded={freeRecordLeft ? askStart : undefined} onClick={() => (freeRecordLeft ? setAskStart(true) : run(() => trackEvent(ev.id)))}>Start application</Button>)}
        {(state.earlier ?? []).map((a) => <Link key={a.id} href={`/find/applications/${a.id}`} className="inline-flex min-h-10 items-center t-metadata underline">{a.label}</Link>)}
        {state.targeted ? <Button size="sm" variant="ghost" loading={pending} onClick={() => run(() => removeTarget(ev.id))}>Saved. Remove?</Button> : <Button size="sm" variant="secondary" loading={pending} onClick={() => run(() => saveTarget(ev.id))}>Save for later</Button>}
        {(!openNow || state.watched) && <Button size="sm" variant="ghost" aria-pressed={state.watched} loading={pending} onClick={() => run(() => watchEvent(ev.id, !state.watched))}>{openNow ? "Stop watching this event" : state.watched ? "✓ Tell me when it opens" : "Tell me when it opens"}</Button>}
        <Button size="sm" variant="ghost" aria-expanded={report} onClick={() => { setReported(false); setReport((v) => !v); }}>Report outdated</Button>
      </div>
      {askStart && !state.tracked && <InlineConfirm question={`The free plan includes one application record, and starting ${ev.name} uses it. Members keep every application. Start this one?`} yes="Yes, start it" no="Not now" busy={pending} onYes={() => { run(() => trackEvent(ev.id)); setAskStart(false); }} onNo={() => setAskStart(false)} />}
      {state.watched && openNow && <p role="status" className="t-compact text-[var(--text-secondary)]">You are watching this event and its call is open now. You can apply today.</p>}
      {state.watched && !openNow && (
        <p role="status" className="t-compact text-[var(--text-secondary)]">
          {note === "email" && "We will email you once when it opens. Press the button again to stop."}
          {note === "reminders_off" && <>You are watching this event, but your reminder emails are off, so no email will be sent. <Link href="/find/events#reminder-emails" className="underline">Turn reminder emails on</Link>. Press the button again to stop watching.</>}
          {note === "no_access" && <>You are watching this event. Emails when an event opens come with membership, so none will be sent on your current plan. Press the button again to stop watching.</>}
        </p>
      )}
      {reported && !report && <p role="status" className="t-compact text-[var(--success-text)]">Sent to the curators. Thank you; they check every report.</p>}
      {report && (
        <form className="flex flex-col gap-2 rounded-[var(--radius)] bg-[var(--surface-2)] p-3" onSubmit={(e) => { e.preventDefault(); const f = new FormData(e.currentTarget); run(async () => { const r = await reportEvent(ev.id, String(f.get("kind")) as any, String(f.get("url") ?? ""), String(f.get("note") ?? "")); if (r.ok) { setReport(false); setReported(true); } return r; }); }}>
          <div className="grid gap-2 sm:grid-cols-[180px_1fr]">
            <select name="kind" className="h-11 rounded-[var(--radius)] border border-[var(--input)] bg-[var(--surface)] px-3 t-body" aria-label="What is this about"><option value="outdated">Listing is outdated</option><option value="tip">I have a tip or a link</option><option value="pay_to_play">Event asks speakers to pay</option></select>
            <input name="url" inputMode="url" placeholder="Link that shows it (optional)" aria-label="Link that shows it (optional)" className="h-11 rounded-[var(--radius)] border border-[var(--input)] bg-[var(--surface)] px-3 t-body" />
          </div>
          <textarea name="note" rows={2} placeholder="What did you see?" aria-label="What did you see?" className="rounded-[var(--radius)] border border-[var(--input)] bg-[var(--surface)] p-2 t-body" />
          <div className="flex gap-2"><Button size="sm" type="submit" loading={pending}>Send to the curators</Button><Button size="sm" type="button" variant="ghost" onClick={() => setReport(false)}>Cancel</Button></div>
        </form>
      )}
    </Card>
  );
}
