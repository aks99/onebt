"use client";
import { useCallback, useEffect, useState } from "react";
import { Button, Card, cx } from "@onebigtalk/ui";
import { EMPTY_EDIT, MAX_EDITS, cleanEdits, fulfillmentProblem, kindLabel, reviewResult, rowsFrom, slaBadge, type ReviewRow, type TrackedEdit } from "@/lib/reviews-ui";
import { inputClass, taClass } from "@/components/amplify/shared";
import { dueDayLabel } from "@/lib/dates";
import { LimitNote } from "@/components/reviews/LimitNote";
import { firstTooLong, type ReviewField } from "@/lib/reviews/limits";
import { useUnsavedWarning } from "@/components/ui/useUnsavedWarning";

// Decision 5A (admin side): the coach sees every member review with its SLA and submission, then uploads the written return.
const tone = { ok: "text-[var(--text)]", warn: "text-[var(--warning-text)]", late: "text-[var(--danger-text)]", done: "text-[var(--success-text)]", idle: "text-[var(--text-secondary)]" } as const;

export function AdminReviews() {
  const [rows, setRows] = useState<ReviewRow[] | null>(null);
  const [err, setErr] = useState<string | null>(null);
  const load = useCallback(async () => {
    try { const r = await fetch("/api/admin/reviews", { cache: "no-store" }); if (!r.ok) throw new Error("load"); setRows(rowsFrom(await r.json())); setErr(null); }
    catch { setErr("We couldn't load the reviews. Refresh to try again."); }
  }, []);
  useEffect(() => { void load(); }, [load]);
  const open = (rows ?? []).filter((r) => r.status !== "returned");
  const done = (rows ?? []).filter((r) => r.status === "returned");
  return (
    <div className="flex flex-col gap-4">
      {err && <p role="alert" className="t-compact text-[var(--danger-text)]">{err}</p>}
      {rows === null && !err && <p className="t-compact text-[var(--text-secondary)]">Loading…</p>}
      {rows && <p className="t-compact text-[var(--text-secondary)]">{open.length} open, {done.length} returned.</p>}
      <div className="flex flex-col gap-3">{open.map((r) => <Item key={r.id} row={r} onChanged={load} />)}</div>
      {done.length > 0 && <details><summary className="cursor-pointer py-3 t-section">Returned ({done.length})</summary><div className="mt-3 flex flex-col gap-3">{done.map((r) => <Item key={r.id} row={r} onChanged={load} />)}</div></details>}
    </div>
  );
}

function Item({ row, onChanged }: { row: ReviewRow; onChanged: () => void }) {
  const sla = slaBadge(row, new Date(), "admin");
  const body = [row.submission_text, (row as any).submission_reference_text, row.submission_notes ? `Member notes: ${row.submission_notes}` : ""].filter(Boolean).join("\n\n");
  return (
    <Card className="flex flex-col gap-3">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div><h2 className="t-title">{kindLabel(row.kind)}</h2><p className="t-metadata text-[var(--text-muted)]">{row.member_email ?? "Member"} · status {String(row.status).replace(/_/g, " ")}{row.due_at && row.status !== "purchased" ? ` · due ${dueDayLabel(row.due_at)}, end of day UTC` : ""}</p></div>
        <span className={cx("t-metadata rounded-full bg-[var(--surface-2)] px-2 py-1", tone[sla.tone])}>{sla.label}</span>
      </div>
      {body ? <details open={row.status === "in_progress"}><summary className="cursor-pointer py-3 t-compact">Submission</summary><pre className="mt-2 max-h-80 overflow-auto whitespace-pre-wrap rounded-[var(--radius)] bg-[var(--surface-2)] p-3 t-compact">{body}</pre></details> : <p className="t-compact text-[var(--text-secondary)]">{row.status === "purchased" ? "Paid. The member has not submitted anything yet." : "No submission text."}</p>}
      {row.status === "in_progress" && <FulfillForm reviewId={row.id} onDone={onChanged} />}
      {row.status === "returned" && <ReturnedView row={row} />}
    </Card>
  );
}

function ReturnedView({ row }: { row: ReviewRow }) {
  const r = reviewResult(row);
  return (
    <div className="flex flex-col gap-2 t-compact">
      <p><strong>Organizer eyes:</strong> {r.organizer_eyes}</p>
      {r.edits.map((e, i) => <p key={i}><strong>{e.location}:</strong> <del>{e.before}</del> <ins>{e.after}</ins> ({e.reason})</p>)}
      <p><strong>Next step:</strong> {r.next_step}</p>
    </div>
  );
}

function FulfillForm({ reviewId, onDone }: { reviewId: string; onDone: () => void }) {
  const [eyes, setEyes] = useState(""); const [next, setNext] = useState(""); const [edits, setEdits] = useState<TrackedEdit[]>([]);
  const [busy, setBusy] = useState(false); const [err, setErr] = useState<string | null>(null);
  // A39 A2-L7: a message about one field is shown beside that field, and the text stays where it is.
  const [fieldErr, setFieldErr] = useState<{ field: ReviewField; message: string } | null>(null);
  // A half-written review is not saved anywhere until it is sent: ask before leaving the page.
  useUnsavedWarning(!!(eyes.trim() || next.trim() || edits.length));
  const setEdit = (i: number, patch: Partial<TrackedEdit>) => setEdits((es) => es.map((e, j) => (j === i ? { ...e, ...patch } : e)));
  const submit = async (e: React.FormEvent) => {
    e.preventDefault();
    const payload = { organizer_eyes: eyes, edits: cleanEdits(edits), next_step: next };
    const long = firstTooLong({ organizer_eyes: eyes, next_step: next });
    if (long) { setErr(null); setFieldErr({ field: long.field, message: long.message }); return; }
    const problem = fulfillmentProblem(payload);
    if (problem) { setErr(problem); return; }
    setBusy(true); setErr(null); setFieldErr(null);
    try {
      const r = await fetch(`/api/admin/reviews/${reviewId}/fulfill`, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(payload) });
      if (!r.ok) {
        const j = await r.json().catch(() => ({}));
        if (j?.error === "TOO_LONG" && (j.field === "organizer_eyes" || j.field === "next_step")) setFieldErr({ field: j.field, message: j.message ?? "That is too long." });
        else setErr(j?.message ?? "We couldn't save the review. Please try again.");
      } else onDone();
    } catch { setErr("We couldn't reach the server. Please try again."); } finally { setBusy(false); }
  };
  return (
    <form onSubmit={submit} className="flex flex-col gap-3 border-t border-[var(--border-subtle)] pt-3">
      <h3 className="t-label text-[var(--text-muted)]">Return the review</h3>
      <label className="flex flex-col t-metadata">Organizer-eyes paragraph<textarea value={eyes} onChange={(e) => { setEyes(e.target.value); setFieldErr(null); }} rows={5} className={taClass} aria-invalid={fieldErr?.field === "organizer_eyes" || undefined} /><LimitNote field="organizer_eyes" length={eyes.length} message={fieldErr?.field === "organizer_eyes" ? fieldErr.message : null} /></label>
      <div className="flex flex-col gap-2">
        <div className="flex items-center justify-between"><span className="t-metadata">Tracked-change edits ({edits.length} of {MAX_EDITS})</span>
          <Button type="button" size="sm" variant="ghost" className="min-h-11" disabled={edits.length >= MAX_EDITS} onClick={() => setEdits((es) => [...es, { ...EMPTY_EDIT }])}>Add edit</Button></div>
        {edits.map((ed, i) => (
          <div key={i} className="grid grid-cols-1 gap-2 rounded-[var(--radius)] border border-[var(--border-subtle)] p-3 sm:grid-cols-2">
            <label className="flex flex-col t-metadata sm:col-span-2">Location<input value={ed.location} onChange={(e) => setEdit(i, { location: e.target.value })} className={inputClass} placeholder="e.g. Question 2, second sentence" /></label>
            <label className="flex flex-col t-metadata">Before<textarea value={ed.before} onChange={(e) => setEdit(i, { before: e.target.value })} rows={3} className={taClass} /></label>
            <label className="flex flex-col t-metadata">After<textarea value={ed.after} onChange={(e) => setEdit(i, { after: e.target.value })} rows={3} className={taClass} /></label>
            <label className="flex flex-col t-metadata sm:col-span-2">Reason<input value={ed.reason} onChange={(e) => setEdit(i, { reason: e.target.value })} className={inputClass} /></label>
            <div className="sm:col-span-2"><Button type="button" size="sm" variant="ghost" className="min-h-11" onClick={() => setEdits((es) => es.filter((_, j) => j !== i))}>Remove edit</Button></div>
          </div>
        ))}
      </div>
      <label className="flex flex-col t-metadata">One next step<input value={next} onChange={(e) => { setNext(e.target.value); setFieldErr(null); }} className={inputClass} aria-invalid={fieldErr?.field === "next_step" || undefined} /><LimitNote field="next_step" length={next.length} message={fieldErr?.field === "next_step" ? fieldErr.message : null} /></label>
      {err && <p role="alert" className="t-compact text-[var(--danger-text)]">{err}</p>}
      <div><Button type="submit" loading={busy}>Send review to member</Button></div>
    </form>
  );
}
