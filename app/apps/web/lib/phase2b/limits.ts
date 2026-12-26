// How much text each field of the Phase 2B screens keeps. The editors (maxLength and a counter) and the validators
// that run on save read the same numbers from here, so a field never accepts more on screen than the server keeps.
// Longer input is refused with a message that names the field and the limit. It is never cut (A2-M9).

export type FieldLimit = { label: string; max: number };
export type FieldSpec = Record<string, FieldLimit>;

export const LONG_TEXT = 12000;

export const STORY_LIMITS = {
  prompt_key: { label: "The prompt", max: 100 },
  raw_notes: { label: "Your raw notes", max: LONG_TEXT },
  title: { label: "Title", max: 300 },
  moment: { label: "The moment", max: LONG_TEXT },
  turning_point: { label: "Turning point", max: LONG_TEXT },
  takeaway: { label: "Takeaway", max: LONG_TEXT },
} satisfies FieldSpec;

export const RESEARCH_LIMITS = {
  event_name: { label: "Event name", max: 300 },
  theme: { label: "Theme", max: 1000 },
  organizer_names: { label: "Organizers", max: LONG_TEXT },
  past_talks_notes: { label: "Notes on past talks", max: LONG_TEXT },
  audience_profile: { label: "Audience", max: LONG_TEXT },
  angle_fit: { label: "How your angle fits", max: LONG_TEXT },
  source_url: { label: "Source link", max: 2000 },
} satisfies FieldSpec;

export const TITLE_CANDIDATE_LIMITS = {
  title: { label: "Title", max: 300 },
  catchphrase: { label: "Catchphrase", max: 500 },
  angle: { label: "Angle", max: 2000 },
  notes: { label: "Notes", max: 2000 },
} satisfies FieldSpec;
export const TITLE_WINNER_LIMITS = {
  winner_title: { label: "Winning title", max: 300 },
  winner_catchphrase: { label: "Winning catchphrase", max: 500 },
} satisfies FieldSpec;

export const INTERVIEW_LIMITS = {
  question: { label: "The question", max: LONG_TEXT },
  answer: { label: "Your answer", max: LONG_TEXT },
} satisfies FieldSpec;

// The three texts of the feedback saved with a practice answer. Far above what our system writes.
export const INTERVIEW_FEEDBACK_LIMITS = {
  strength: { label: "The strength note", max: LONG_TEXT },
  tighten: { label: "The note on what to tighten", max: LONG_TEXT },
  follow_up: { label: "The likely follow-up", max: LONG_TEXT },
} satisfies FieldSpec;

export const ONE_SHEET_LIMITS = {
  speaker_name: { label: "Speaker name", max: 300 },
  headline: { label: "Headline", max: 500 },
  locked_idea: { label: "Your idea", max: LONG_TEXT },
  bio: { label: "Bio", max: LONG_TEXT },
  contact_email: { label: "Contact email", max: 320 },
  contact_website: { label: "Website", max: 2000 },
  location: { label: "Location", max: 300 },
} satisfies FieldSpec;
export const ONE_SHEET_LIST_ITEM = 2000;
export const ONE_SHEET_LIST_MAX = 30;

export const STAGE_STEP_LIMITS = {
  id: { label: "Step id", max: 100 },
  title: { label: "Step title", max: 300 },
  why_it_helps: { label: "Why it helps", max: LONG_TEXT },
  target_timing: { label: "Target timing", max: 300 },
} satisfies FieldSpec;

// How much of the locked idea goes to a draft as context. Its three fields can add up to over 4,000 characters, which on
// top of full notes went past what story_extract accepts, although every box on screen was within its limit.
export const LOCKED_IDEA_CONTEXT_MAX = 2000;
export function lockedIdeaContext(idea: string): string {
  return idea.slice(0, LOCKED_IDEA_CONTEXT_MAX).replace(/[\uD800-\uDBFF]$/, "").trim();   // never half of a character
}

export function tooLongMessage(label: string, max: number, suffix = ""): string {
  return `${label}${suffix} is too long. The limit is ${max.toLocaleString("en-US")} characters. Shorten it and save again. Nothing was saved.`;
}

const text = (v: unknown) => (typeof v === "string" ? v.trim() : "");

function firstIn(spec: FieldSpec, source: Record<string, unknown> | null | undefined, suffix = ""): string | null {
  for (const [key, { label, max }] of Object.entries(spec)) if (text(source?.[key]).length > max) return tooLongMessage(label, max, suffix);
  return null;
}

// The message for the first field of a save request that is over its limit, or null. The route asks this before it
// validates, so overlong text is refused in plain words and the validators never have to cut anything.
export function overlongMessage(kind: string, body: Record<string, any>): string | null {
  switch (kind) {
    case "story_save": return firstIn(STORY_LIMITS, body);
    case "research_save": return firstIn(RESEARCH_LIMITS, body);
    case "interview_save": return firstIn(INTERVIEW_LIMITS, body) ?? firstIn(INTERVIEW_FEEDBACK_LIMITS, body.feedback);
    case "title_save": {
      const cands: any[] = Array.isArray(body.candidates) ? body.candidates : [];
      for (let i = 0; i < cands.length; i++) { const m = firstIn(TITLE_CANDIDATE_LIMITS, cands[i], ` (idea ${i + 1})`); if (m) return m; }
      return firstIn(TITLE_WINNER_LIMITS, body);
    }
    case "one_sheet_save": {
      const c = body.content && typeof body.content === "object" ? body.content : {};
      const m = firstIn(ONE_SHEET_LIMITS, c); if (m) return m;
      for (const [key, label] of [["talk_takeaways", "A takeaway"], ["prior_stages", "A prior stage"]] as const) {
        const list: unknown[] = Array.isArray(c[key]) ? c[key] : [];
        if (list.length > ONE_SHEET_LIST_MAX) return `There are too many entries under ${key === "talk_takeaways" ? "Talk takeaways" : "Prior stages"}. The limit is ${ONE_SHEET_LIST_MAX}. Remove some and save again. Nothing was saved.`;
        if (list.some((x) => text(x).length > ONE_SHEET_LIST_ITEM)) return tooLongMessage(label, ONE_SHEET_LIST_ITEM);
      }
      return null;
    }
    case "stage_ladder_save": {
      const steps: any[] = Array.isArray(body.steps) ? body.steps : [];
      for (let i = 0; i < steps.length; i++) { const m = firstIn(STAGE_STEP_LIMITS, steps[i], ` (step ${i + 1})`); if (m) return m; }
      return null;
    }
    default: return null;
  }
}
