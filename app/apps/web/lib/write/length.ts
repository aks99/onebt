// Talk length and pace limits, and how a typed value is read (P2-L4). One place, so the server clamp, the
// box and the label agree: an empty box is never read as 0, and a value outside the range is corrected where
// the member can see it.
export const SLOT_RANGE = { min: 3, max: 18 } as const;
export const WPM_RANGE = { min: 110, max: 190 } as const;

export type LengthInput = { kind: "empty" } | { kind: "ok"; n: number } | { kind: "clamped"; n: number; note: string };

export function readLengthInput(raw: string, range: { min: number; max: number }, what: "length" | "pace"): LengthInput {
  const t = String(raw ?? "").trim();
  if (!t) return { kind: "empty" };
  const x = Number(t);
  if (!Number.isFinite(x)) return { kind: "empty" };
  const n = Math.round(x);
  if (n >= range.min && n <= range.max) return { kind: "ok", n };
  const c = Math.max(range.min, Math.min(range.max, n));
  const unit = what === "length" ? "minutes" : "words a minute";
  return { kind: "clamped", n: c, note: `${what === "length" ? "A talk" : "A pace"} can be ${range.min} to ${range.max} ${unit}, so ${t} was changed to ${c}.` };
}

// Server side: a value that is not a usable number is left as it is stored, never turned into the minimum.
export function usableLength(v: unknown, range: { min: number; max: number }): number | null {
  if (v === null || v === undefined || (typeof v === "string" && !v.trim())) return null;
  const x = Number(v);
  if (!Number.isFinite(x) || x <= 0) return null;
  return Math.max(range.min, Math.min(range.max, Math.round(x)));
}
