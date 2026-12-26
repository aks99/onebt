import { authorship } from "./rules";

// Form Mapper (F1.3.2): maps an organizer's form fields onto the member's Pitch Pack so each answer is
// pre-filled from the right source and trimmed to the field's limit. Works with the curator's per-event
// `form_fields` ([{key,label,limit_type,limit,required}]) or a sensible default set when none is known.

export interface FormField { key: string; label: string; limit_type?: "chars" | "words" | null; limit?: number | null; required?: boolean }
export interface PitchFields { titles?: string[]; one_sentence?: string; idea_statement?: string; why_now?: string; why_you?: string; accomplishment?: string; bio_150?: string; bio_250?: string; youtube_bio?: string; pitch_video_script_90s?: string; links?: string; experience_summary?: string }
export type Source = keyof PitchFields | "member" | "video_link";

// The pitch_pack prompt returns the 90-second video script as three timed parts
// ({ idea_0_30, why_it_matters_30_60, why_you_60_90 }); the screens, the pacer and the form mapper read one text.
// This turns either shape into that text (three paragraphs in spoken order), so a pack saved in the old shape
// still opens.
export function pitchScriptText(v: unknown): string {
  if (typeof v === "string") return v;
  if (!v || typeof v !== "object") return "";
  const o = v as Record<string, unknown>;
  const known = ["idea_0_30", "why_it_matters_30_60", "why_you_60_90"].map((k) => o[k]);
  const parts = (known.some((x) => typeof x === "string" && x.trim()) ? known : Object.values(o)).filter((x): x is string => typeof x === "string" && x.trim() !== "");
  return parts.map((x) => x.trim()).join("\n\n");
}
/** Pack fields as the app reads them: the video script is always one text. */
export function normalizePackFields<T extends object>(fields: T | null | undefined): T {
  const f = { ...(fields ?? {}) } as Record<string, unknown>;
  if ("pitch_video_script_90s" in f) f.pitch_video_script_90s = pitchScriptText(f.pitch_video_script_90s);
  return f as T;
}

export const DEFAULT_FORM_FIELDS: FormField[] = [
  { key: "one_sentence", label: "Your idea in one sentence", limit_type: "words", limit: 15, required: true },
  { key: "idea_statement", label: "Describe your talk idea", limit_type: "words", limit: 250, required: true },
  { key: "why_this_event", label: "Why this event and this audience", limit_type: "words", limit: 150, required: true },
  { key: "why_you", label: "Why are you the person to give this talk", limit_type: "words", limit: 150, required: true },
  { key: "bio", label: "Short bio", limit_type: "words", limit: 150, required: true },
  { key: "past_speaking", label: "Previous speaking experience (optional)", limit_type: "words", limit: 100, required: false },
  { key: "links", label: "Links (website, LinkedIn, videos)", limit_type: null, limit: null, required: false },
  { key: "video_link", label: "Pitch video link (if the form asks for one)", limit_type: null, limit: null, required: false },
];

// Exact field keys the app and the curators use. These are decided first: the key says what the field is, whatever
// words its label happens to contain (A2-M12: "experience_summary" is the speaking background, not the idea summary).
const KNOWN_KEYS: Record<string, Source> = {
  one_sentence: "one_sentence", one_line: "one_sentence", tagline: "one_sentence",
  idea_statement: "idea_statement", why_now: "why_now", why_this_event: "why_now", why_you: "why_you", accomplishment: "accomplishment",
  experience_summary: "experience_summary", speaking_experience: "experience_summary", past_speaking: "experience_summary", previous_speaking: "experience_summary",
  titles: "titles", title: "titles", bio_150: "bio_150", bio_250: "bio_250", youtube_bio: "youtube_bio",
};
const bioSource = (f: FormField): Source => f.limit_type === "words" && (f.limit ?? 999) <= 160 ? "bio_150" : f.limit_type === "chars" && (f.limit ?? 9999) <= 1000 ? "bio_150" : "bio_250";

// Decides which Pitch Pack field feeds a form field, from its key and label. Order: the exact key, then specific
// subjects (video, links, titles, speaking experience, bio), then the questions about the event and the speaker, and
// only last general words such as "summary" or "idea".
export function sourceFor(f: FormField): Source {
  // P2-L2: the field's own key comes first. The label of the standard Links field ("Links (website, LinkedIn, videos)")
  // contains the word "video", which used to make it the video link, a field that is always left empty.
  const key = f.key.toLowerCase();
  if (/video/.test(key)) return "video_link";
  if (/^(links?|urls?|websites?|social(_links)?|profile_links?)$/.test(key)) return "links";
  const known = KNOWN_KEYS[key];
  if (known) return known;
  const label = f.label.toLowerCase();
  // A label that lists places to look (website, LinkedIn, social) is the Links field even when it mentions videos.
  if (/website|linkedin|social|^links?\b\s*(\(|$|:)/.test(label) && !/^(pitch )?video/.test(label)) return "links";
  const k = `${f.key} ${f.label}`.toLowerCase();
  if (/video|(youtube|vimeo|loom)\W+(link|url|pitch)/.test(k)) return "video_link";
  if (/link|url|website|linkedin|social/.test(k)) return "links";
  if (/title/.test(k)) return "titles";
  // Specific subjects: they win over the general words below.
  if (/speaking (experience|background|history)|previous (speaking|talks?)|prior (speaking|talks?)|past (speaking|talks?)|spoken|experience.?summary/.test(k)) return "experience_summary";
  // "Have you given a TEDx talk before?", "Where have you presented before?": a question about earlier talks.
  if (/(have you|did you|ever)\b.{0,25}\b(given|delivered|presented|performed)\b|\b(given|delivered|presented|performed)\b.{0,40}\bbefore\b/.test(k)) return "experience_summary";
  // Asking about the speaker as a person is the bio, whatever the form calls it: "personal summary", "tell us about yourself".
  if (/(^|[^a-z])(bio|biography)([^a-z]|$)|(personal|professional|career|speaker) (summary|statement|profile|introduction)|about[ _-]?(yourself|me|you)([^a-z]|$)|introduce yourself/.test(k)) return bioSource(f);
  if (/why (this|our|the) (event|audience|city|stage)|why now|theme|audience|relevan/.test(k)) return "why_now";
  if (/why (you|are you|should we|do you)|qualif|expertise|credib|authority/.test(k)) return "why_you";
  if (/accomplish|achievement|proud/.test(k)) return "accomplishment";
  if (/experience|speaking|previous talk|prior/.test(k)) return "experience_summary";
  if (/one.?sentence|one.?line|in a sentence|summar|tagline|idea statement in one/.test(k) && !/describe|statement$/.test(k)) return "one_sentence";
  if (/idea|talk|describe|abstract|proposal|pitch|statement|what/.test(k)) return "idea_statement";
  return "member";
}

export function trimToLimit(text: string, f: FormField) {
  const t = (text ?? "").trim();
  if (!f.limit || !f.limit_type) return t;
  if (f.limit_type === "words") { const words = t.split(/\s+/).filter(Boolean); return words.length <= f.limit ? t : words.slice(0, f.limit).join(" "); }
  if (t.length <= f.limit) return t;
  // A word that ends exactly at the limit is kept; only a word the limit would cut in half is dropped.
  const cut = t.slice(0, f.limit);
  return /\s/.test(t[f.limit]) ? cut.trimEnd() : cut.replace(/\s+\S*$/, "");
}

export function countFor(text: string, f: FormField) {
  const t = (text ?? "").trim();
  return f.limit_type === "words" ? t.split(/\s+/).filter(Boolean).length : t.length;
}

export function overLimit(text: string, f: FormField) {
  return !!f.limit && !!f.limit_type && countFor(text, f) > f.limit;
}

// A pack field the member edited in Pitch Studio is marked "user" as a whole, whatever the size of the edit. It
// counts as the member's own words only when less than this share of it is still the AI's wording, by the same
// word-level measure the authorship meter uses. Texts that share nothing but everyday words stay well under it.
export const OWN_WORDS_MAX_AI_SHARE = 0.25;
/** Share (0 to 1) of `text` whose words are still present in the AI original. */
export function aiShareKept(text: string, aiOriginal: string): number {
  const t = (text ?? "").trim();
  if (!t || !aiOriginal?.trim()) return 0;
  const split = authorship({ field: t }, { field: "ai_assisted" }, { field: aiOriginal });
  return split.ai_kept_chars / (split.ai_kept_chars + split.typed_chars);
}

// Pre-fills every form field from the pack. Fields with no source stay empty for the member.
// Each answer keeps the authorship of the pack field it came from (ASTRA-18):
//  * a field the member wrote in Pitch Studio (packSources says "user", and it is not the AI's wording) is the
//    member's own words and has no AI original;
//  * a field marked "user" that is the AI text with edits is an edited AI draft ("ai_assisted") and keeps the pack's
//    AI text as its original, so one changed word does not turn an AI answer into the member's (Codex audit,
//    finding 11): the authorship meter measures it, and it is not copied where the organizer prohibits AI drafting;
//  * anything else came from OneBigTalk as it stands: the draft, or a polish, a restored version or a builder sentence the
//    member accepted. Its original is that very text, so all of it is counted, not only the words the first draft shares.
// The original is cut to the same limit as the answer, so the meter measures against what the AI actually wrote.
export function prefill(fields: FormField[], pack: PitchFields, packSources?: Record<string, string> | null, aiFields?: PitchFields | null): { answers: Record<string, string>; sources: Record<string, PrefillSource>; originals: Record<string, string>; mapping: Record<string, Source> } {
  const answers: Record<string, string> = {}, sources: Record<string, PrefillSource> = {}, originals: Record<string, string> = {}, mapping: Record<string, Source> = {};
  const read = (from: PitchFields | null | undefined, src: Source): string => {
    if (!from || src === "member" || src === "video_link") return "";
    const value = src === "titles" ? (from.titles ?? [])[0] : from[src];
    return typeof value === "string" ? value : "";
  };
  for (const f of fields) {
    const src = sourceFor(f); mapping[f.key] = src;
    const text = trimToLimit(read(pack, src), f);
    answers[f.key] = text;
    if (!text) { sources[f.key] = "empty"; continue; }
    const ai = trimToLimit(read(aiFields, src), f);
    if (packSources?.[src] === "user" && text !== ai) {
      if (aiShareKept(text, ai) < OWN_WORDS_MAX_AI_SHARE) { sources[f.key] = "user"; continue; }
      sources[f.key] = "ai_assisted";
      originals[f.key] = ai;
      continue;
    }
    sources[f.key] = "llm";
    originals[f.key] = text;
  }
  return { answers, sources, originals, mapping };
}
export type PrefillSource = "llm" | "user" | "ai_assisted" | "empty";

export function fieldsForEvent(formFields: unknown, savedAnswers?: Record<string, unknown> | null): FormField[] {
  const arr = Array.isArray(formFields) ? (formFields as FormField[]).filter((f) => f && f.key) : [];
  if (arr.length) return arr.map((f) => ({ key: String(f.key), label: f.label ?? String(f.key), limit_type: f.limit_type ?? null, limit: f.limit ?? null, required: f.required ?? false }));

  // An expired trial can still display answers the member saved using a custom form.
  const savedFields = Object.entries(savedAnswers ?? {})
    .filter(([key, answer]) => typeof answer === "string" && !DEFAULT_FORM_FIELDS.some((field) => field.key === key))
    .map(([key]) => ({ key, label: key.replace(/[_-]+/g, " ") }));
  return [...DEFAULT_FORM_FIELDS, ...savedFields];
}
