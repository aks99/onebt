"use client";
import Link from "next/link";
import { useCallback, useEffect, useRef, useState } from "react";
import { Button, Card, cx } from "@onebigtalk/ui";
import { PRICING } from "@/lib/product";
import { REVIEW_KINDS, SUBMISSION_HINT, canSubmitReview, kindLabel, reviewResult, rowsFrom, slaBadge, type ReviewKind, type ReviewRow } from "@/lib/reviews-ui";
import { taClass } from "@/components/amplify/shared";
import { ErrorNote } from "@/components/ui/ErrorNote";
import { LimitNote } from "@/components/reviews/LimitNote";
import { firstTooLong, tooLong, type ReviewField } from "@/lib/reviews/limits";
import { dueDayLabel } from "@/lib/dates";

// Decision 5A: the two paid $497 human reviews. Buy, submit the text, read the coach's written return.
export interface ReviewChoice { id: string; label: string }
const toneClass = { ok: "text-[var(--text)]", warn: "text-[var(--warning-text)]", late: "text-[var(--danger-text)]", done: "text-[var(--success-text)]", idle: "text-[var(--text-secondary)]" } as const;

// canBuy: the member has a paid plan. Checkout applies the same rule. Without one the reviews already bought stay
// readable (and can still be submitted); only the purchase buttons give way to a link to the plans.
export function MemberReviews({ applications, scripts, canBuy }: { applications: ReviewChoice[]; scripts: ReviewChoice[]; canBuy: boolean }) {
  const [rows, setRows] = useState<ReviewRow[] | null>(null);
  const [loadErr, setLoadErr] = useState<string | null>(null);
  const [notice, setNotice] = useState<{ tone: "info" | "error"; text: string } | null>(null);
  const [buying, setBuying] = useState<ReviewKind | null>(null);

  const load = useCallback(async () => {
    try {
      const r = await fetch("/api/reviews", { cache: "no-store" });
      if (!r.ok) throw new Error("load");
      setRows(rowsFrom(await r.json())); setLoadErr(null);
    } catch { setLoadErr("We couldn't load your reviews. Refresh to try again."); }
  }, []);
  useEffect(() => { void load(); }, [load]);

  const buy = async (kind: ReviewKind) => {
    setBuying(kind); setNotice(null);
    try {
      const r = await fetch("/api/reviews/checkout", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ kind }) });
      const j = await r.json().catch(() => ({}));
      if (r.status === 503 && (j?.error === "stripe_not_configured" || j?.code === "stripe_not_configured")) {
        setNotice({ tone: "info", text: "Paid reviews aren't switched on yet because payments are not connected. Nothing was charged. Please check back soon." });
      } else if (!r.ok) setNotice({ tone: "error", text: j?.message ?? "We couldn't start checkout. Nothing was charged. Please try again." });
      else if (j?.url) window.location.assign(j.url as string);
      else setNotice({ tone: "error", text: "Checkout did not return a payment link. Nothing was charged." });
    } catch { setNotice({ tone: "error", text: "We couldn't reach checkout. Nothing was charged. Please try again." }); }
    finally { setBuying(null); }
  };

  return (
    <div className="flex flex-col gap-4">
      {notice && <p role={notice.tone === "error" ? "alert" : "status"} className={cx("rounded-[var(--radius)] border border-[var(--border-subtle)] bg-[var(--surface-2)] p-3 t-compact", notice.tone === "error" && "text-[var(--danger-text)]")}>{notice.text}</p>}
      <div className="grid gap-4 md:grid-cols-2">
        {REVIEW_KINDS.map((k) => (
          <Card key={k.kind} className="flex flex-col gap-2">
            <h2 className="t-section">{k.title}</h2>
            <p className="t-compact text-[var(--text-secondary)]">{k.blurb} Written notes come back within {PRICING.addons.slaBusinessDays} business days.</p>
            <p className="t-compact">A written paragraph from an organizer's point of view, up to three tracked-change edits, and one next step.</p>
            {canBuy && <div><Button loading={buying === k.kind} onClick={() => buy(k.kind)}>Purchase review (${PRICING.addons.applicationReview})</Button></div>}
          </Card>
        ))}
      </div>
      {!canBuy && (
        <Card className="flex flex-col gap-2">
          <h2 className="t-section">Human reviews are for members</h2>
          <p className="t-compact text-[var(--text-secondary)]">Choose a plan to buy a review. Any review you already have stays below.</p>
          <div><Link href="/pricing" className="inline-flex min-h-11 items-center rounded-[var(--radius)] bg-[var(--primary)] px-4 t-compact font-medium text-[var(--primary-foreground)]">See the plans</Link></div>
        </Card>
      )}
      <p className="t-metadata text-[var(--text-muted)]">Reviews are written by a person on our team, not by AI. They cannot promise that an organizer will choose you, and we never contact organizers for you.</p>

      <section className="flex flex-col gap-3" aria-label="Your reviews">
        <h2 className="t-section">Your reviews</h2>
        {loadErr && <ErrorNote>{loadErr}</ErrorNote>}
        {rows === null && !loadErr && <p className="t-compact text-[var(--text-secondary)]">Loading your reviews…</p>}
        {rows?.length === 0 && <p className="t-compact text-[var(--text-secondary)]">You have not bought a review. Reviews you buy show here.</p>}
        {rows?.map((r) => <ReviewCard key={r.id} row={r} applications={applications} scripts={scripts} onChanged={load} startOpen={startsOpen(r, rows)} />)}
      </section>
    </div>
  );
}

function ReviewCard({ row, applications, scripts, onChanged, startOpen }: { row: ReviewRow; applications: ReviewChoice[]; scripts: ReviewChoice[]; onChanged: () => void; startOpen: boolean }) {
  const sla = slaBadge(row);
  const isApp = row.kind === "application_review";
  const choices = isApp ? applications : scripts;
  return (
    <Card id={`review-${row.id}`} className="flex scroll-mt-24 flex-col gap-3">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <h3 className="t-title">{kindLabel(row.kind)}</h3>
        <span className={cx("t-metadata rounded-full bg-[var(--surface-2)] px-2 py-1", toneClass[sla.tone])}>{sla.label}</span>
      </div>
      {row.status === "purchased" && <SubmitForm row={row} choices={choices} isApp={isApp} onDone={onChanged} />}
      {row.status === "in_progress" && <p className="t-compact text-[var(--text-secondary)]">Submitted. A coach is reading it. You'll see the written notes here, within {PRICING.addons.slaBusinessDays} business days of your submission.</p>}
      {row.status === "returned" && <Returned row={row} startOpen={startOpen} />}
    </Card>
  );
}

function SubmitForm({ row, choices, isApp, onDone }: { row: ReviewRow; choices: ReviewChoice[]; isApp: boolean; onDone: () => void }) {
  const [text, setText] = useState(""); const [notes, setNotes] = useState(""); const [pick, setPick] = useState("");
  const [busy, setBusy] = useState(false); const [err, setErr] = useState<string | null>(null);
  // A39 A2-L7: a message about one field is shown beside that field, and the text stays where it is.
  const [fieldErr, setFieldErr] = useState<{ field: ReviewField; message: string } | null>(null);
  const submit = async (e: React.FormEvent) => {
    e.preventDefault(); setErr(null); setFieldErr(null);
    const long = firstTooLong({ submission_text: text, submission_notes: notes });
    if (long) { setFieldErr({ field: long.field, message: long.message }); return; }
    // P1-L9: notes alone are not enough; the server refuses a submission with no text and nothing chosen.
    if (!canSubmitReview(text, pick)) { setErr(SUBMISSION_HINT); return; }
    setBusy(true);
    try {
      const r = await fetch(`/api/reviews/${row.id}/submit`, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ submission_text: text.trim() || undefined, submission_notes: notes.trim() || undefined, ...(isApp ? { application_id: pick || undefined } : { script_version_id: pick || undefined }) }) });
      if (!r.ok) {
        const j = await r.json().catch(() => ({}));
        if (j?.error === "TOO_LONG" && (j.field === "submission_text" || j.field === "submission_notes")) setFieldErr({ field: j.field, message: j.message ?? tooLong(j.field, j.field === "submission_text" ? text : notes)?.message ?? "That is too long." });
        else setErr(j?.message ?? "We couldn't submit that. Please try again.");
      } else onDone();
    } catch { setErr("We couldn't reach the server. Please try again."); } finally { setBusy(false); }
  };
  return (
    <form onSubmit={submit} className="flex flex-col gap-2">
      <p className="t-compact text-[var(--text-secondary)]">Paid. Send us what you want reviewed. The {PRICING.addons.slaBusinessDays}-business-day clock starts when you submit. {SUBMISSION_HINT}</p>
      {choices.length > 0 && (
        <label className="flex flex-col t-metadata">{isApp ? "Which application? (optional)" : "Which script? (optional)"}
          <select value={pick} onChange={(e) => setPick(e.target.value)} className="h-11 rounded-[var(--radius)] border border-[var(--input)] bg-[var(--surface)] px-2 t-body">
            <option value="">Paste text instead</option>
            {choices.map((c) => <option key={c.id} value={c.id}>{c.label}</option>)}
          </select>
        </label>
      )}
      <label className="flex flex-col t-metadata">{isApp ? "Application text" : "Script text"}<textarea value={text} onChange={(e) => { setText(e.target.value); setFieldErr(null); }} rows={8} className={taClass} placeholder="Paste it here" aria-invalid={fieldErr?.field === "submission_text" || undefined} /><LimitNote field="submission_text" length={text.length} message={fieldErr?.field === "submission_text" ? fieldErr.message : null} /></label>
      <label className="flex flex-col t-metadata">Notes for the coach (optional)<textarea value={notes} onChange={(e) => { setNotes(e.target.value); setFieldErr(null); }} rows={3} className={taClass} placeholder="The event, the deadline, what worries you" aria-invalid={fieldErr?.field === "submission_notes" || undefined} /><LimitNote field="submission_notes" length={notes.length} message={fieldErr?.field === "submission_notes" ? fieldErr.message : null} /></label>
      {err && <ErrorNote>{err}</ErrorNote>}
      <div><Button type="submit" loading={busy}>Submit for review</Button></div>
    </form>
  );
}

// A1-M10: a returned review starts folded, unless it is the only one or the member came for it from the link on
// Today (#review-<id>). Whether it starts open or not, it counts as opened only once its text is really on screen.
export function startsOpen(row: ReviewRow, rows: ReviewRow[]): boolean {
  const returned = rows.filter((x) => x.status === "returned");
  if (returned.length === 1) return true;
  try { return typeof window !== "undefined" && window.location.hash === `#review-${row.id}`; } catch { return false; }
}

function Returned({ row, startOpen }: { row: ReviewRow; startOpen: boolean }) {
  const r = reviewResult(row);
  const [open, setOpen] = useState(startOpen);
  // opened_at null is unopened; undefined is a database without the column, where there is nothing to mark.
  const [opened, setOpened] = useState(row.opened_at !== null);
  const body = useRef<HTMLDivElement>(null);
  const posted = useRef(false);
  // P2-M6, A1-M10: each review posts at most once and only for itself, when its content is on screen. Where the browser
  // cannot tell what is on screen (no IntersectionObserver), opening it by hand is the moment. A failed call is
  // ignored: the card on Today stays.
  useEffect(() => {
    if (!open || opened || posted.current) return;
    const mark = () => {
      if (posted.current) return;
      posted.current = true; setOpened(true);
      void fetch(`/api/reviews/${row.id}/opened`, { method: "POST" }).catch(() => undefined);
    };
    const el = body.current;
    if (!el || typeof IntersectionObserver === "undefined") { mark(); return; }
    const seen = new IntersectionObserver((entries) => { if (entries.some((e) => e.isIntersecting)) { mark(); seen.disconnect(); } }, { threshold: 0.1 });
    seen.observe(el);
    return () => seen.disconnect();
  }, [open, opened, row.id]);
  const date = row.returned_at ? dueDayLabel(row.returned_at) : "";
  return (
    <div className="flex flex-col gap-3">
      <button type="button" aria-expanded={open} aria-controls={`review-body-${row.id}`} onClick={() => setOpen((o) => !o)} className="flex min-h-11 flex-wrap items-center justify-between gap-2 rounded-[var(--radius)] border border-[var(--border-subtle)] px-3 py-2 text-left t-compact">
        <span>{kindLabel(row.kind)} returned{date ? ` ${date}` : ""}</span>
        <span className="flex items-center gap-2">{!opened && <span className="rounded-full bg-[var(--accent-solid)] px-2 py-0.5 t-metadata text-[var(--accent-foreground)]">New</span>}<span className="t-metadata text-[var(--text-muted)]">{open ? "Hide" : "Read"}</span></span>
      </button>
      {open && <div id={`review-body-${row.id}`} ref={body} className="flex flex-col gap-3">{content(r)}</div>}
    </div>
  );
}

function content(r: ReturnType<typeof reviewResult>) {
  return (
    <div className="flex flex-col gap-3">
      <div><h4 className="t-label text-[var(--text-muted)]">Through an organizer's eyes</h4><p className="t-body whitespace-pre-wrap">{r.organizer_eyes}</p></div>
      {r.edits.length > 0 && (
        <div className="flex flex-col gap-2"><h4 className="t-label text-[var(--text-muted)]">Tracked changes</h4>
          <ol className="flex flex-col gap-2">
            {r.edits.map((e, i) => (
              <li key={i} className="flex flex-col gap-1 rounded-[var(--radius)] border border-[var(--border-subtle)] p-3 t-compact">
                <span className="t-metadata text-[var(--text-muted)]">{i + 1}. {e.location}</span>
                {e.before && <p><del className="text-[var(--danger-text)]">{e.before}</del></p>}
                <p><ins className="text-[var(--success-text)]">{e.after}</ins></p>
                <p className="text-[var(--text-secondary)]">Why: {e.reason}</p>
              </li>
            ))}
          </ol></div>
      )}
      <div><h4 className="t-label text-[var(--text-muted)]">Your next step</h4><p className="t-body">{r.next_step}</p></div>
    </div>
  );
}
