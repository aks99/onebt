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
  result?: Partial<ReviewResult> | null; organizer_eyes?: string | null; edits?: TrackedEdit[] | null; next_step?: string | null;
}

export function reviewResult(r: ReviewRow): ReviewResult {
  const src = r.result ?? {};
  return {
    organizer_eyes: src.organizer_eyes ?? r.organizer_eyes ?? "",
    edits: (src.edits ?? r.edits ?? []) as TrackedEdit[],
    next_step: src.next_step ?? r.next_step ?? "",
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
export function slaBadge(r: Pick<ReviewRow, "status" | "due_at">, now: Date = new Date()): Sla {
  if (r.status === "returned") return { label: "Returned", tone: "done" };
  if (r.status === "refunded" || r.status === "cancelled") return { label: r.status === "refunded" ? "Refunded" : "Cancelled", tone: "idle" };
  if (!r.due_at) return { label: r.status === "purchased" ? "Awaiting your submission" : "In progress", tone: "idle" };
  const left = businessDaysBetween(now, new Date(r.due_at));
  if (left < 0 || (left === 0 && new Date(r.due_at) < now)) return { label: "Overdue", tone: "late" };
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
