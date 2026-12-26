// How much text each Find editor accepts. The screens and the server read the same numbers, so a box never promises
// more than the server will keep. Text over a limit is refused with a message and never cut (A2-M9).

export const LIMITS = {
  research: 2000,
  answer: 20000,
  notes: 5000,
  outcomeReason: 1000,
  selfReview: 1000,
  packField: 20000,
} as const;
export type LimitKey = keyof typeof LIMITS;

export const LIMIT_LABELS: Record<LimitKey, string> = {
  research: "This research note",
  answer: "This answer",
  notes: "Your notes",
  outcomeReason: "The reason",
  selfReview: "This self-review answer",
  packField: "This Pitch Pack part",
};

const fmt = (n: number) => n.toLocaleString("en-US");

/** The message for text over its limit. It names the field and the limit, and says nothing was saved. */
export function tooLongMessage(field: string, limit: number, length: number): string {
  return `${field} is too long. The limit is ${fmt(limit)} characters and this has ${fmt(length)}. Nothing was saved and your text is still here. Shorten it by ${fmt(length - limit)} characters and it will save.`;
}

export type LengthCheck = { ok: true } | { ok: false; code: "TOO_LONG"; message: string };
/** Refuses text over the limit. The text is never shortened. */
export function checkLength(text: unknown, limit: number, field: string): LengthCheck {
  const length = typeof text === "string" ? text.length : String(text ?? "").length;
  return length > limit ? { ok: false, code: "TOO_LONG", message: tooLongMessage(field, limit, length) } : { ok: true };
}

/** What a counter beside an editor says: nothing until the text is near the limit (90 percent), then how much is left or over. */
export function counterText(length: number, limit: number): { text: string; over: boolean } | null {
  if (length > limit) return { text: `${fmt(length)} of ${fmt(limit)} characters. ${fmt(length - limit)} too many. It will not save until you shorten it.`, over: true };
  if (length >= Math.floor(limit * 0.9)) return { text: `${fmt(length)} of ${fmt(limit)} characters.`, over: false };
  return null;
}

// A1-H4: the database keeps up to 1,000 application records per member. That is more than the 100 that count toward
// the promise, so the limit a member can reach is the storage one, and the message says so.
export const STORAGE_LIMIT_MESSAGE = "You have reached the most applications we can keep for you (1,000). Nothing new was saved. Write to us and we will make room.";
