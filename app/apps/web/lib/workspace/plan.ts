import { DIMENSIONS, DIMENSION_TIE_ORDER, type DimensionKey, type DimensionRuleResult, type PlanWeek, type ScorecardRow } from "./types";

// Pure rules of the 30-day plan: which areas to work on first, reading a saved plan safely, ticking, and merging the
// text our system wrote back into the plan without touching anything the member did.

export const ACTION_TEXT_MAX = 300;
const isDimension = (v: unknown): v is DimensionKey => typeof v === "string" && (DIMENSIONS as readonly string[]).includes(v);
const rank = (k: DimensionKey) => DIMENSION_TIE_ORDER.indexOf(k);

export interface Anchor { anchor: DimensionKey; second: DimensionKey; source: "scorecard" | "workspace" | "member" }

/** Order by lowest score first, equal scores in the fixed tie order. */
function byScore(scores: Partial<Record<DimensionKey, number>>): DimensionKey[] {
  return [...DIMENSION_TIE_ORDER].sort((a, b) => (scores[a] ?? 101) - (scores[b] ?? 101) || rank(a) - rank(b));
}
function scoresOf(s: ScorecardRow | null): Partial<Record<DimensionKey, number>> | null {
  if (!s || !Array.isArray(s.dimensions)) return null;
  const out: Partial<Record<DimensionKey, number>> = {};
  for (const d of s.dimensions) if (d && isDimension(d.key) && typeof d.score === "number" && Number.isFinite(d.score)) out[d.key] = d.score;
  return Object.keys(out).length ? out : null;
}

export function pickAnchor(input: { scorecard: ScorecardRow | null; rules: DimensionRuleResult[] | null; chosen?: DimensionKey }): Anchor {
  const { scorecard, rules, chosen } = input;
  const scores = scoresOf(scorecard);
  const useScorecard = !!scorecard && isDimension(scorecard.lowest_dimension);
  // The order the member's work is ranked in: scorecard scores, else unfinished checks, else the fixed order.
  let order: DimensionKey[];
  if (useScorecard) {
    const lowest = scorecard!.lowest_dimension;
    order = [lowest, ...byScore(scores ?? {}).filter((k) => k !== lowest)];
  } else if (Array.isArray(rules)) {
    const open = new Set(rules.filter((r) => r && isDimension(r.key) && Array.isArray(r.checks) && !r.checks.every((c) => c?.ok)).map((r) => r.key));
    order = [...DIMENSION_TIE_ORDER.filter((k) => open.has(k)), ...DIMENSION_TIE_ORDER.filter((k) => !open.has(k))];
  } else order = [...DIMENSION_TIE_ORDER];
  const source = useScorecard ? "scorecard" : "workspace";
  if (isDimension(chosen)) return { anchor: chosen, second: order.find((k) => k !== chosen) as DimensionKey, source: "member" };
  return { anchor: order[0], second: order[1], source };
}

const isoLike = (v: unknown) => (typeof v === "string" && v.length <= 40 ? v : null);
const safeHref = (v: unknown) => (typeof v === "string" && /^\/(?!\/)[^\s]{0,200}$/.test(v) ? v : null);

/** A saved plan, read without trusting its shape: anything unusable is left out, nothing throws. */
export function parseWeeks(raw: unknown): PlanWeek[] {
  if (!Array.isArray(raw)) return [];
  const out: PlanWeek[] = [];
  raw.slice(0, 4).forEach((w, i) => {
    if (!w || typeof w !== "object") return;
    const o = w as Record<string, unknown>;
    const n = o.week === 1 || o.week === 2 || o.week === 3 || o.week === 4 ? o.week : ((i + 1) as 1 | 2 | 3 | 4);
    const actions: PlanWeek["actions"] = [];
    for (const a of Array.isArray(o.actions) ? o.actions.slice(0, 10) : []) {
      if (!a || typeof a !== "object") continue;
      const x = a as Record<string, unknown>;
      if (typeof x.id !== "string" || !x.id || x.id.length > 60) continue;
      const done = x.done === true;
      actions.push({ id: x.id, text: typeof x.text === "string" ? x.text.slice(0, ACTION_TEXT_MAX) : "", href: x.id === "hook_clarity.1" && x.href === "/find/promise" ? "/find/idea-lab" : safeHref(x.href), done, done_at: done ? isoLike(x.done_at) : null });
    }
    out.push({ week: n, focus: typeof o.focus === "string" ? o.focus.slice(0, 80) : "", actions });
  });
  return out;
}

export const countDone = (weeks: PlanWeek[]): number => weeks.reduce((n, w) => n + w.actions.filter((a) => a.done).length, 0);
export const countTotal = (weeks: PlanWeek[]): number => weeks.reduce((n, w) => n + w.actions.length, 0);

/** One tick. `found` is false for an id the plan does not hold; `changed` is false when it was already in that state. */
export function applyTick(weeks: PlanWeek[], actionId: string, done: boolean, nowIso: string): { weeks: PlanWeek[]; found: boolean; changed: boolean } {
  let found = false, changed = false;
  const next = weeks.map((w) => ({
    ...w,
    actions: w.actions.map((a) => {
      if (a.id !== actionId) return a;
      found = true;
      if (a.done === done) return a;
      changed = true;
      return { ...a, done, done_at: done ? nowIso : null };
    }),
  }));
  return { weeks: changed ? next : weeks, found, changed };
}

/** Puts the text our system wrote into the plan, by week and id only. Links, ticks and dates are never touched. */
export function mergeTailored(weeks: PlanWeek[], output: unknown): PlanWeek[] {
  const given = (output && typeof output === "object" && Array.isArray((output as { weeks?: unknown }).weeks)) ? (output as { weeks: unknown[] }).weeks : [];
  const text = new Map<string, string>();   // "week:id" -> text
  for (const w of given) {
    if (!w || typeof w !== "object") continue;
    const wk = (w as { week?: unknown }).week;
    const actions = (w as { actions?: unknown }).actions;
    if (typeof wk !== "number" || !Array.isArray(actions)) continue;
    for (const a of actions) {
      const id = (a as { id?: unknown } | null)?.id, t = (a as { text?: unknown } | null)?.text;
      if (typeof id !== "string" || typeof t !== "string") continue;
      const clean = t.trim().slice(0, ACTION_TEXT_MAX).trim();
      if (clean) text.set(`${wk}:${id}`, clean);
    }
  }
  return weeks.map((w) => ({ ...w, actions: w.actions.map((a) => { const t = text.get(`${w.week}:${a.id}`); return t ? { ...a, text: t } : a; }) }));
}

export const BEFORE_PITCH_ITEMS: readonly { id: string; text: string }[] = [
  { id: "idea_sentence", text: "My idea sentence is 15 words or fewer and I can say it without reading." },
  { id: "theme_read", text: "I read the organizer's theme and one past talk." },
  { id: "names_audience", text: "My pitch names this event's audience." },
  { id: "bio_opens_idea", text: "My bio opens with the idea, not my titles." },
  { id: "one_story", text: "One true story is in the pitch." },
  { id: "nothing_sold", text: "Nothing in it sells a product, a book or a service." },
  { id: "claims_sourced", text: "Every claim has a source or is marked as my own experience." },
  { id: "read_aloud", text: "I read it out loud once and timed it." },
];
export const isPitchItem = (id: unknown): id is string => typeof id === "string" && BEFORE_PITCH_ITEMS.some((i) => i.id === id);
/** Saved ticks cleaned to known items and booleans. */
export function parseTicks(raw: unknown): Record<string, boolean> {
  const out: Record<string, boolean> = {};
  if (raw && typeof raw === "object" && !Array.isArray(raw)) for (const i of BEFORE_PITCH_ITEMS) if ((raw as Record<string, unknown>)[i.id] === true) out[i.id] = true;
  return out;
}

/** The first and last day of plan week `n`, as plain dates. No time zone is involved: "2026-12-25" stays December 25. */
export function weekDates(startsOn: unknown, n: number): { from: string; to: string } | null {
  const m = typeof startsOn === "string" ? /^(\d{4})-(\d{2})-(\d{2})/.exec(startsOn) : null;
  if (!m || !Number.isInteger(n) || n < 1 || n > 4) return null;
  const base = Date.UTC(+m[1], +m[2] - 1, +m[3]);
  if (Number.isNaN(base)) return null;
  const iso = (ms: number) => new Date(ms).toISOString().slice(0, 10);
  return { from: iso(base + (n - 1) * 7 * 86400000), to: iso(base + ((n - 1) * 7 + 6) * 86400000) };
}
