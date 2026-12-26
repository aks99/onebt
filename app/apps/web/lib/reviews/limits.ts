// A39 A2-L7: the length limits of the two review forms, in one place. The member form, the coach form and both routes
// read this module, so a limit cannot be changed in one of them and left behind in another.

export const REVIEW_LIMITS = {
  submission_text: 40000,
  submission_notes: 4000,
  organizer_eyes: 4000,
  next_step: 1000,
} as const;
export type ReviewField = keyof typeof REVIEW_LIMITS;

const FIELD_NAME: Record<ReviewField, string> = {
  submission_text: "text to review",
  submission_notes: "notes for the coach",
  organizer_eyes: "organizer-eyes paragraph",
  next_step: "next step",
};

export interface TooLong { error: "TOO_LONG"; field: ReviewField; limit: number; message: string }

/** The answer for a text that is over its limit: the field, the limit and what to do, in plain words. Null when it fits. */
export function tooLong(field: ReviewField, value: unknown): TooLong | null {
  if (typeof value !== "string") return null;
  const limit = REVIEW_LIMITS[field];
  const over = value.length - limit;
  if (over <= 0) return null;
  const n = (x: number) => x.toLocaleString("en-US");
  return { error: "TOO_LONG", field, limit, message: `The ${FIELD_NAME[field]} is ${n(value.length)} characters. The limit is ${n(limit)}. Cut at least ${n(over)} characters and send it again. Nothing was sent, and your text is still here.` };
}

/** The first of the given fields that is over its limit, in the order given. */
export function firstTooLong(values: Partial<Record<ReviewField, unknown>>): TooLong | null {
  for (const field of Object.keys(values) as ReviewField[]) { const t = tooLong(field, values[field]); if (t) return t; }
  return null;
}

/** True from 90 percent of the limit: the counter is shown from there. */
export const nearLimit = (field: ReviewField, length: number) => length >= REVIEW_LIMITS[field] * 0.9;
