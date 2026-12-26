import { REVIEW_LIMITS, nearLimit, type ReviewField } from "@/lib/reviews/limits";

// A39 A2-L7: under a review field. The counter shows from 90 percent of the limit; the message from the server (or the
// same check in the browser) says which field is too long and by how much. The text itself is never cut or cleared.
export function LimitNote({ field, length, message }: { field: ReviewField; length: number; message?: string | null }) {
  const limit = REVIEW_LIMITS[field];
  const over = length > limit;
  return (
    <>
      {nearLimit(field, length) && <span className={over ? "t-metadata text-[var(--danger-text)]" : "t-metadata text-[var(--text-muted)]"} aria-live="polite">{length.toLocaleString("en-US")} of {limit.toLocaleString("en-US")} characters</span>}
      {message && <span role="alert" className="t-metadata text-[var(--danger-text)]">{message}</span>}
    </>
  );
}
