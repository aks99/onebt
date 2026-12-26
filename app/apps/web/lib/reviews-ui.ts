import { dueDay, isOverdue } from "@/lib/reviews/sla";

// Shared UI helpers for the paid $497 human reviews (decision 5A). Pure functions, no I/O.
// The API returns snake_case rows. Everything here tolerates missing fields so a slightly different row never crashes the screen.

export type ReviewKind = "application_review" | "script_review";
export const REVIEW_KINDS: { kind: ReviewKind; title: string; blurb: string }[] = [
  { kind: "application_review", title: "Application Review", blurb: "A coach reads your speaker application the way an organizer would and marks up the text." },
  { kind: "script_review", title: "Script Review", blurb: "A coach reads your talk script with organizer eyes and marks up the text." },
];
export const kindLabel = (k: string) => REVIEW_KINDS.find((x) => x.kind === k)?.title ?? "Review";

export interface TrackedEdit { location: string; before: string; after: string; reason: string }
export interface ReviewResult { organizer_eyes: string; edits: TrackedEdit[]; next_step: string }
export interface ReviewRow {
  id: string; kind: string; status: string; created_at?: string | null; purchased_at?: string | null; submitted_at?: string | null; due_at?: string | null; returned_at?: string | null;
  submission_text?: string | null; submission_notes?: string | null; application_id?: string | null; script_id?: string | null; member_email?: string | null;
  result?: Partial<ReviewResult> | null; rubric?: Partial<ReviewResult> | null; notes?: Partial<ReviewResult> | string | null;
  opened_at?: string | null;
  sla_status?: string | null; business_days_remaining?: number | null; organizer_eyes?: string | null; edits?: TrackedEdit[] | null; next_step?: string | null;
}

// P1-L9: the same rule the database applies (review_has_content): text counts only when it holds a character that is
// not a space, punctuation or a control character, so "..." or "---" is no more a submission than an empty box.
// The database's punctuation class is ASCII punctuation.
export function hasReadableText(text: string | null | undefined): boolean {
  return /[^\s!-/:-@[-`{-~\x00-\x1f\x7f]/.test(text ?? "");
}
/** A paid review can be submitted with readable text, or with a chosen application or script. Notes alone are not enough. */
export function canSubmitReview(text: string | null | undefined, chosen: string | null | undefined): boolean {
  return hasReadableText(text) || !!chosen;
}
export const SUBMISSION_HINT = "Paste your text, or choose an application or script to review. Notes alone are not enough.";

export function reviewResult(r: ReviewRow): ReviewResult {
  // Coach feedback lives in `notes` ({ organizer_eyes, edits, next_step }); also accept `rubric`, `result` and flat fields.
  let notes: Partial<ReviewResult> = {};
  if (typeof r.notes === "string") { try { const p = JSON.parse(r.notes); if (p && typeof p === "object") notes = p; } catch { /* plain-text notes */ } }
  else if (r.notes) notes = r.notes;
  const pick = <K extends keyof ReviewResult>(k: K) => notes[k] ?? r.rubric?.[k] ?? r.result?.[k] ?? (r as Partial<ReviewResult>)[k];
  return {
    organizer_eyes: pick("organizer_eyes") ?? "",
    edits: (pick("edits") ?? []) as TrackedEdit[],
    next_step: pick("next_step") ?? "",
  };
}

// Business days (Mon to Fri) from `from` to `to`; negative when `to` is earlier. Holidays are not modelled.
export function businessDaysBetween(from: Date, to: Date): number {
  if (to.getTime() === from.getTime()) return 0;
  const sign = to > from ? 1 : -1; const a = sign === 1 ? from : to; const b = sign === 1 ? to : from;
  let n = 0; const d = new Date(Date.UTC(a.getUTCFullYear(), a.getUTCMonth(), a.getUTCDate()));
  const end = Date.UTC(b.getUTCFullYear(), b.getUTCMonth(), b.getUTCDate());
  while (d.getTime() < end) { d.setUTCDate(d.getUTCDate() + 1); const w = d.getUTCDay(); if (w !== 0 && w !== 6) n++; }
  return sign * n;
}

export interface Sla { label: string; tone: "ok" | "warn" | "late" | "done" | "idle" }
export function slaBadge(r: Pick<ReviewRow, "status" | "due_at"> & Partial<Pick<ReviewRow, "sla_status" | "business_days_remaining">>, now: Date = new Date(), audience: "member" | "admin" = "member"): Sla {
  if (r.status === "purchased") return { label: audience === "admin" ? "Awaiting member submission" : "Awaiting your submission", tone: "idle" };
  if (r.status === "returned") return { label: "Returned", tone: "done" };
  if (r.status === "refunded" || r.status === "cancelled") return { label: r.status === "refunded" ? "Refunded" : "Cancelled", tone: "idle" };
  // Prefer the server-computed SLA; fall back to the client calculation only when absent.
  const bd = r.business_days_remaining; const s = (r.sla_status ?? "").toLowerCase();
  if (typeof bd === "number" || s) {
    if (/overdue|breach|late/.test(s) || (typeof bd === "number" && bd < 0)) return { label: "Overdue", tone: "late" };
    if (typeof bd === "number") return { label: `Due in ${bd} business day${bd === 1 ? "" : "s"}`, tone: /risk|warn/.test(s) || bd <= 1 ? "warn" : "ok" };
    return { label: s.replace(/_/g, " ").replace(/^./, (c) => c.toUpperCase()), tone: "idle" };
  }
  if (!r.due_at) return { label: r.status === "purchased" ? "Awaiting your submission" : "In progress", tone: "idle" };
  // A39 A2-L8: due_at is a date. It is overdue after the end of that UTC day, the same rule as the server's (lib/reviews/sla.ts).
  if (isOverdue(r.due_at, now)) return { label: "Overdue", tone: "late" };
  const left = businessDaysBetween(now, new Date(`${dueDay(r.due_at)}T00:00:00Z`));
  return { label: `Due in ${left} business day${left === 1 ? "" : "s"}`, tone: left <= 1 ? "warn" : "ok" };
}

export const EMPTY_EDIT: TrackedEdit = { location: "", before: "", after: "", reason: "" };
export const MAX_EDITS = 3;

// Validation for the coach fulfillment form. Returns an error message or null.
export function fulfillmentProblem(f: { organizer_eyes: string; edits: TrackedEdit[]; next_step: string }): string | null {
  if (!f.organizer_eyes.trim()) return "Write the organizer-eyes paragraph.";
  if (!f.next_step.trim()) return "Add one next step.";
  if (f.edits.length > MAX_EDITS) return `At most ${MAX_EDITS} tracked-change edits.`;
  for (const [i, e] of f.edits.entries()) if (!e.location.trim() || !e.after.trim() || !e.reason.trim()) return `Edit ${i + 1} needs a location, the new text and a reason.`;
  return null;
}
export const cleanEdits = (edits: TrackedEdit[]) => edits.filter((e) => e.location.trim() || e.before.trim() || e.after.trim() || e.reason.trim());

// Parses any of the shapes the list endpoints may return.
export function rowsFrom(json: unknown): ReviewRow[] {
  if (Array.isArray(json)) return json as ReviewRow[];
  const o = json as { reviews?: ReviewRow[]; data?: ReviewRow[] } | null;
  return o?.reviews ?? o?.data ?? [];
}

// Where the "your review is ready" email stands, for the coach. The daily run sends it again for a review returned in the
// last 14 days that has not been read (review_ready_notices_due); after that nothing retries it.
export type NoticeState = "sent" | "read" | "pending" | "failed";
export const NOTICE_RETRY_DAYS = 14;
export function noticeState(row: { returned_at?: string | null; opened_at?: string | null }, emailLogged: boolean, now: Date = new Date()): NoticeState {
  if (emailLogged) return "sent";
  if (row.opened_at) return "read";
  const t = row.returned_at ? Date.parse(row.returned_at) : NaN;
  return Number.isFinite(t) && now.getTime() - t > NOTICE_RETRY_DAYS * 86400000 ? "failed" : "pending";
}
export const NOTICE_TEXT: Record<NoticeState, string> = {
  sent: "The member was emailed that the review is ready.",
  read: "The member has already read the review.",
  pending: "The email to the member has not gone out yet. The daily run tries again, so nothing needs doing.",
  failed: "The email to the member never went out, and it is no longer retried. Please tell the member yourself that the review is ready.",
};

// The page a $497 buyer lands on after paying (success_url /reviews?bought=<kind>). The review row is made when Stripe
// confirms the payment, which can be a moment after the member is back. A review of that kind made in the last day
// counts as the one just bought.
export function boughtNotice(bought: string | undefined, rows: { kind: string; created_at?: string | null }[], now: Date = new Date()): { state: "paid" | "waiting"; kind: ReviewKind } | null {
  const kind = REVIEW_KINDS.find((k) => k.kind === bought)?.kind;
  if (!kind) return null;
  const recent = rows.some((r) => r.kind === kind && r.created_at && now.getTime() - Date.parse(r.created_at) < 86400000);
  return { state: recent ? "paid" : "waiting", kind };
}
