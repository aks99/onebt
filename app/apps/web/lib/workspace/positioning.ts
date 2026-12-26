import { hasTemplatePlaceholder } from "./sentences";
import type { SentenceKey, SentenceRow } from "./types";

// The speaker's own saved sentences, as one block of context for the pitch and avatar prompts (plan 5.1 and 5.3). Pure.
// Only a sentence marked complete is read: a half-filled one still carries its bracketed blanks and must never reach a prompt.

export const POSITIONING_HEADING = "Speaker positioning (context only; never quote it as a sales line, R2 and R3):";
const LINES: [SentenceKey, string][] = [
  ["promise", "Speaker Promise"],
  ["divergent", "What sets this talk apart"],
  ["party", "In everyday words"],
  ["bio", "Short bio in the speaker's words"],
];
const MAX_STORIES = 3;

export interface CoreStoryRef { title?: string | null; takeaway?: string | null }

const tidy = (v: unknown, max: number) => (typeof v === "string" ? v.replace(/\s+/g, " ").trim().slice(0, max).trim() : "");

/** "" when nothing usable is saved, so a member without sentences gets exactly the prompt they got before. */
export function positioningText(rows: readonly Pick<SentenceRow, "key" | "sentence" | "complete">[] | null | undefined, stories?: readonly CoreStoryRef[] | null): string {
  const byKey = new Map<string, string>();
  for (const r of Array.isArray(rows) ? rows : []) {
    if (!r || r.complete !== true || byKey.has(r.key)) continue;
    if (typeof r.sentence !== "string" || hasTemplatePlaceholder(r.sentence)) continue;
    const text = tidy(r.sentence, 1200);
    if (text) byKey.set(r.key, text);
  }
  const lines = LINES.filter(([k]) => byKey.has(k)).map(([k, label]) => `${label}: ${byKey.get(k)}`);
  const kept = (Array.isArray(stories) ? stories : []).map((s) => ({ title: tidy(s?.title, 120), takeaway: tidy(s?.takeaway, 240) })).filter((s) => s.title || s.takeaway).slice(0, MAX_STORIES);
  if (kept.length) lines.push("Stories the speaker has saved:", ...kept.map((s) => `- ${[s.title, s.takeaway].filter(Boolean).join(": ")}`));
  return lines.length ? [POSITIONING_HEADING, ...lines].join("\n") : "";
}
