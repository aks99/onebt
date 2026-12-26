import type { SentenceKey } from "./types";

// The six fill-in sentences (plan 5.1). Pure: the browser builder and the server save both read this file, so the
// preview a member sees and the sentence that is saved and judged "complete" can never disagree.

export interface SentenceTemplate {
  key: SentenceKey; lead?: string; tail?: string;
  slots: { id: string; before: string; placeholder: string; maxChars: number; options?: string[] }[];
}
export interface SentenceSpec extends SentenceTemplate {
  label: string; hint?: string; maxWords: number;
  freeformOnly?: boolean;   // the party version has no blanks
}

const slot = (id: string, before: string, placeholder: string, maxChars: number, options?: string[]) => ({ id, before, placeholder, maxChars, ...(options ? { options } : {}) });

export const TEMPLATES: Record<SentenceKey, SentenceSpec> = {
  promise: { key: "promise", label: "Your Speaker Promise", maxWords: 40, tail: ".", slots: [
    slot("who", "I help", "who", 80), slot("verb", "", "see or get", 3, ["see", "get"]), slot("what", "", "what", 120), slot("result", "so they", "result", 120)] },
  divergent: { key: "divergent", label: "Your Divergent Talk Line", maxWords: 40, tail: ".", slots: [
    slot("usual", "Unlike most speakers who say", "the usual message", 120), slot("instead", ", I show", "what you show instead", 120)] },
  party: { key: "party", label: "Say it at a party in 10 seconds", hint: "No jargon. The way you would answer: so what is your talk about?", maxWords: 35, freeformOnly: true, slots: [] },
  thesis: { key: "thesis", label: "Your thesis", maxWords: 45, tail: ".", slots: [
    slot("belief", "Most people believe", "common belief", 120), slot("claim", ". I will show that", "your claim", 120), slot("reason", ", because", "your strongest reason", 140)] },
  // 15 words is the database limit on ideas.throughline, so the hook is held to it everywhere.
  hook: { key: "hook", label: "Your idea in one sentence", maxWords: 15, tail: "?", slots: [
    slot("assumed", "What if", "the thing everyone assumes", 70), slot("claim", "is really", "your surprising claim", 70)] },
  bio: { key: "bio", label: "Your short bio", maxWords: 60, tail: ".", slots: [
    slot("name", "", "Name", 60), slot("role", "is a", "what you do, in plain words", 80), slot("work", "who", "the work behind this idea", 140),
    slot("proof", ".", "one piece of proof", 160), slot("pronoun", ".", "He, She or They", 4, ["He", "She", "They"]), slot("place", "lives in", "place", 60)] },
};

export const SENTENCE_KEYS = Object.keys(TEMPLATES) as SentenceKey[];
const specFor = (key: unknown): SentenceSpec | null => (typeof key === "string" && Object.hasOwn(TEMPLATES, key) ? TEMPLATES[key as SentenceKey] : null);

/** Words between whitespace, including a lone dash, as in the idea sentence limit. */
export function wordCount(text: string): number {
  return String(text ?? "").split(/\s+/).filter(Boolean).length;
}

/** Seconds to say that many words at the talk's pace. A missing or silly pace falls back to 150 words a minute. */
export function estimateSeconds(words: number, wpm?: number | null): number {
  const pace = typeof wpm === "number" && Number.isFinite(wpm) && wpm >= 60 && wpm <= 300 ? wpm : 150;
  return Math.max(0, Math.round((Math.max(0, words) / pace) * 60));
}

const clean = (s: string) => s.replace(/\s+/g, " ").trim();
function cap(s: string, max: number): string {
  let out = s.slice(0, max);
  if (/[\uD800-\uDBFF]$/.test(out)) out = out.slice(0, -1);   // never leave half of an emoji
  return out.trim();
}

/** Keeps only this template's blanks, as trimmed single-line text within each blank's limit. A blank with options keeps
 * an option only (matched without regard to case). Anything else, including prototype keys, is dropped. */
export function validateParts(key: SentenceKey, parts: unknown): Record<string, string> {
  const spec = specFor(key);
  const out: Record<string, string> = {};
  if (!spec || !parts || typeof parts !== "object" || Array.isArray(parts)) return out;
  for (const s of spec.slots) {
    if (!Object.hasOwn(parts, s.id)) continue;
    const raw = (parts as Record<string, unknown>)[s.id];
    if (typeof raw !== "string") continue;
    let v = cap(clean(raw), s.maxChars);
    if (s.options) v = s.options.find((o) => o.toLowerCase() === v.toLowerCase()) ?? "";
    if (v) out[s.id] = v;
  }
  return out;
}

// Common words a member may capitalize by habit in the middle of a sentence. Only these are lowered: a name or a brand
// ("Maria", "NASA", "Python") is never touched, because we cannot tell it from a careless capital.
const LOWER_WORDS = new Set(["the", "a", "an", "my", "our", "your", "their", "his", "her", "its", "how", "what", "why", "when", "people", "everyone", "everybody", "nobody", "most", "many", "we", "they", "it", "you", "there", "this", "that", "to", "no", "not", "being"]);
function midSentence(v: string): string {
  const first = v.split(" ")[0];
  return LOWER_WORDS.has(first.toLowerCase()) && first !== first.toLowerCase() && first.slice(1) === first.slice(1).toLowerCase() ? v[0].toLowerCase() + v.slice(1) : v;
}
const startSentence = (v: string) => v[0].toUpperCase() + v.slice(1);
const trimStop = (v: string) => v.replace(/[\s.,;:!?]+$/, "");

// The words before a blank can depend on another blank (a or an, live or lives).
function beforeText(key: SentenceKey, slotId: string, before: string, parts: Record<string, string>): string {
  if (key !== "bio") return before;
  if (slotId === "role") return /^[aeiou]/i.test(parts.role ?? "") && !/^(eu|one|uni|use|usu|uti|usa|uk)/i.test(parts.role ?? "") ? "is an" : "is a";
  if (slotId === "place") return parts.pronoun === "They" ? "live in" : "lives in";
  return before;
}

/**
 * The sentence the blanks make. Spacing and punctuation are written here, so a member never types them:
 * a final full stop, question mark or comma a member types in a blank is dropped where the template adds its own, a
 * blank that opens a sentence gets its capital, and a common word capitalized mid-sentence is lowered.
 * blanks "show" (default): an empty blank appears as its placeholder in brackets, for the preview AND for a saved
 * incomplete sentence. A half-filled sentence that read as finished could be copied into a form; the brackets keep it
 * obviously unfinished, and positioningText never reads a sentence that is not complete.
 * blanks "hide": empty blanks are left out, for counting only the member's own words.
 */
export function compose(key: SentenceKey, parts: unknown, opts: { blanks?: "show" | "hide" } = {}): string {
  const spec = specFor(key);
  if (!spec || spec.freeformOnly) return "";
  const p = validateParts(key, parts);
  const show = opts.blanks !== "hide";
  const tokens: { text: string; value: boolean }[] = [];
  if (spec.lead) tokens.push({ text: spec.lead, value: false });
  spec.slots.forEach((s, i) => {
    const v = p[s.id];
    if (!v && !show) return;
    const b = beforeText(key, s.id, s.before, p);
    if (b) tokens.push({ text: b, value: false });
    const opensSentence = (i === 0 && !spec.lead && !b) || /^[.?!]$/.test(b);
    tokens.push({ text: v ? (s.options ? v : opensSentence ? startSentence(v) : midSentence(v)) : `[${s.placeholder}]`, value: !!v });
  });
  if (spec.tail) tokens.push({ text: spec.tail, value: false });
  let out = "";
  tokens.forEach((t, i) => {
    const punct = /^[.,;:?!]/.test(t.text);
    if (i > 0) {
      const prev = tokens[i - 1];
      if (punct && prev.value) out = trimStop(out);
      if (!punct) out += " ";
    }
    out += t.text;
  });
  return out.trim();
}

const PLACEHOLDERS = new Set(Object.values(TEMPLATES).flatMap((template) =>
  template.slots.map((slot) => `[${slot.placeholder.toLowerCase()}]`)));

export function hasTemplatePlaceholder(text: string): boolean {
  return (text.match(/\[[^\[\]]*\]/g) ?? []).some((part) => PLACEHOLDERS.has(clean(part).toLowerCase()));
}

/** Complete: every blank filled (builder) or at least 20 characters (freeform), and within the word limit. The party
 * version has no blanks, so it is always judged as freeform. */
export function isComplete(key: SentenceKey, parts: unknown, mode: "builder" | "freeform", sentence: string): boolean {
  const spec = specFor(key);
  if (!spec) return false;
  if (mode === "freeform" || spec.freeformOnly) {
    const text = typeof sentence === "string" ? sentence.trim() : "";
    return text.length >= 20 && !hasTemplatePlaceholder(text) && wordCount(text) <= spec.maxWords;
  }
  const p = validateParts(key, parts);
  if (!spec.slots.every((s) => p[s.id])) return false;
  const text = compose(key, p);
  return !hasTemplatePlaceholder(text) && wordCount(text) <= spec.maxWords;
}
