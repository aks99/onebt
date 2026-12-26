// The organizer and audience profile (plan 5.2): its shape, the prompt variables and the stale rule. Pure.

export interface AvatarProfile {
  organizer: { looks_for: string[]; rejects: { reason: string; tied_to: string }[] };
  audience: { who: string; cares_about: string[] };
  myths: { myth: string; how_the_talk_answers: string }[];
  pitch_angles: string[];
  needs_from_speaker: string[];
}

const obj = (v: unknown): Record<string, unknown> => (v && typeof v === "object" && !Array.isArray(v) ? (v as Record<string, unknown>) : {});
const text = (v: unknown) => (typeof v === "string" ? v.trim() : "");
const strings = (v: unknown) => (Array.isArray(v) ? v.map(text).filter(Boolean) : []);

/** The profile as stored, or null when it holds nothing usable ({} included). Missing lists read as empty; never throws. */
export function parseAvatarProfile(raw: unknown): AvatarProfile | null {
  try {
    const r = obj(raw), o = obj(r.organizer), a = obj(r.audience);
    const p: AvatarProfile = {
      organizer: {
        looks_for: strings(o.looks_for),
        rejects: (Array.isArray(o.rejects) ? o.rejects : []).map((x) => ({ reason: text(obj(x).reason), tied_to: text(obj(x).tied_to) })).filter((x) => x.reason),
      },
      audience: { who: text(a.who), cares_about: strings(a.cares_about) },
      myths: (Array.isArray(r.myths) ? r.myths : []).map((x) => ({ myth: text(obj(x).myth), how_the_talk_answers: text(obj(x).how_the_talk_answers) })).filter((x) => x.myth),
      pitch_angles: strings(r.pitch_angles),
      needs_from_speaker: strings(r.needs_from_speaker),
    };
    const empty = !p.organizer.looks_for.length && !p.organizer.rejects.length && !p.audience.who && !p.audience.cares_about.length
      && !p.myths.length && !p.pitch_angles.length && !p.needs_from_speaker.length;
    return empty ? null : p;
  } catch { return null; }
}

// ----- prompt variables -----
// audience_avatar allows 20,000 characters across all variables (registry maxInputChars). The idea is sent as JSON, where
// a quote or a backslash takes two characters, so each idea field is also capped as encoded. The caps below then add up
// to under 20,000 whatever the saved material holds.
export const AVATAR_MAX_INPUT_CHARS = 20000;
const CAPS = { ideaField: 500, ideaFieldEncoded: 640, positioning: 3500, dossier: 6000, eventLine: 160, events: 2000, researchField: 150, researchRow: 600, research: 3000 } as const;
const IDEA_FIELDS = ["title_working", "throughline", "belief_challenged", "antagonist", "evidence_notes", "audience_action", "why_this_speaker", "talk_type"] as const;
// Control characters and halves of a cut character carry nothing and take six characters each once encoded.
const tidy = (v: unknown, max: number) => (typeof v === "string" ? v.replace(/[\s\p{Cc}\p{Cs}]+/gu, " ").trim().slice(0, max).replace(/\p{Cs}/gu, "").trim() : "");
const encodedLength = (s: string) => JSON.stringify(s).length - 2;
function ideaText(v: unknown): string {
  let t = tidy(v, CAPS.ideaField);
  // One character is at most two once encoded here, so cutting half the excess at a time never cuts too much.
  for (let over = encodedLength(t) - CAPS.ideaFieldEncoded; over > 0; over = encodedLength(t) - CAPS.ideaFieldEncoded) t = tidy(t, t.length - Math.ceil(over / 2));
  return t;
}

export interface AvatarEvent { name?: unknown; theme?: unknown; city?: unknown }
export interface AvatarResearch { event_name?: unknown; theme?: unknown; past_talks_notes?: unknown; audience_profile?: unknown; angle_fit?: unknown }

/** Every variable the prompt names, as strings. A variable with nothing behind it reads "none". */
export function avatarVars(i: { idea: Record<string, unknown> | null | undefined; positioning?: string | null; dossier?: string | null; events?: readonly AvatarEvent[] | null; research?: readonly AvatarResearch[] | null }): Record<string, string> {
  const idea: Record<string, string> = {};
  for (const k of IDEA_FIELDS) idea[k] = ideaText(obj(i.idea)[k]);
  const events = (Array.isArray(i.events) ? i.events : []).slice(0, 10)
    .map((e) => [tidy(e?.name, 100), tidy(e?.theme, 120), tidy(e?.city, 60)].filter(Boolean).join(" / ").slice(0, CAPS.eventLine)).filter(Boolean).join("\n").slice(0, CAPS.events);
  const research = (Array.isArray(i.research) ? i.research : []).slice(0, 5).map((r) => {
    const f = (label: string, v: unknown) => { const t = tidy(v, CAPS.researchField); return t ? `${label}: ${t}` : ""; };
    return [f("Event", r?.event_name), f("Theme", r?.theme), f("Past talks", r?.past_talks_notes), f("Audience", r?.audience_profile), f("Angle", r?.angle_fit)].filter(Boolean).join("; ").slice(0, CAPS.researchRow);
  }).filter(Boolean).join("\n").slice(0, CAPS.research);
  return {
    idea_json: JSON.stringify(idea),
    positioning: (typeof i.positioning === "string" ? i.positioning.trim().slice(0, CAPS.positioning) : "") || "none",
    dossier: (typeof i.dossier === "string" ? i.dossier.trim().slice(0, CAPS.dossier) : "") || "none",
    events: events || "none",
    research_notes: research || "none",
  };
}

// ----- stale and edited -----
/** True when the locked idea is not the one the profile was written for (another idea, or the same one revised). */
export function avatarStale(row: { idea_id?: string | null; idea_revision?: number | null } | null | undefined, lockedIdea: { id: string; revision?: number | null } | null | undefined): boolean {
  if (!row || !lockedIdea) return false;
  return (row.idea_id ?? null) !== lockedIdea.id || (row.idea_revision ?? null) !== (lockedIdea.revision ?? null);
}

const canon = (v: unknown): string => JSON.stringify(v, (_k, x) => (x && typeof x === "object" && !Array.isArray(x) ? Object.fromEntries(Object.entries(x).sort(([a], [b]) => (a < b ? -1 : 1))) : x));
/** True when the shown profile is no longer the one our system wrote (only then is "Put back" offered). */
export function avatarEdited(row: { profile?: unknown; system_profile?: unknown } | null | undefined): boolean {
  return !!row && canon(obj(row.profile)) !== canon(obj(row.system_profile));
}
