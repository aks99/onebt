// Phase 2A client-safe types and pure helpers (no server imports, no I/O). Used by the Amplify and Write screens and unit tests.
import { GENERIC_ERROR } from "@/lib/ui/copy";

export const TEDX_COMPLIANCE_LINE = "An independently organized TEDx event. Clips stay at 60 seconds or less, tag @TEDx, and never carry the TED or TEDx logo.";
export const MAX_CLIP_SECONDS = 60;

// ---------------- Types (mirror the shared API contract) ----------------
export interface Clip { title: string; start_cue: string; end_cue: string; duration_seconds: number; hook: string; quotable_line: string; post_text: string }
export interface Quote { text: string; attribution?: string; context?: string }
export interface CarouselSlide { slide: number; heading: string; body: string }
export interface PressKitContent {
  one_sentence_idea: string; bio: string; abstract: string; pull_quotes: string[]; official_video_url: string; speaking_topics: string[]; prior_stages: string[];
  contact_email: string; contact_website?: string; speaker_name?: string; event_name?: string;
}
export interface PodcastPitch { show_angle: string; subject: string; email_body: string }
export interface StatRow { on_date: string; views?: number | null; likes?: number | null; comments?: number | null }
export type OutcomeKind = "inquiry" | "booking" | "fee_change" | "press" | "book_note";
export interface OutcomeRow { id: string; kind: OutcomeKind | string; note?: string | null; amount_cents?: number | null; consent_to_share?: boolean | null; occurred_at?: string | null }
export interface ChecklistItem { id: string; section: string; label: string; checked: boolean; note?: string }

// ---------------- Clips ----------------
export function clipProblems(c: Clip): string[] {
  const out: string[] = [];
  if (!Number.isFinite(c.duration_seconds) || c.duration_seconds <= 0) out.push("Add a duration in seconds.");
  else if (c.duration_seconds > MAX_CLIP_SECONDS) out.push(`Over the ${MAX_CLIP_SECONDS}-second cap (${c.duration_seconds}s). Trim it.`);
  if (!c.title.trim()) out.push("Add a title.");
  return out;
}
export const clipsValid = (clips: Clip[]) => clips.every((c) => clipProblems(c).length === 0);
export const emptyClip = (): Clip => ({ title: "", start_cue: "", end_cue: "", duration_seconds: 45, hook: "", quotable_line: "", post_text: "" });

// ---------------- Slides checklist (F2.13) ----------------
export const DEFAULT_SLIDES_CHECKLIST: ChecklistItem[] = [
  { id: "visual-clarity", section: "Clarity", label: "Each slide makes one point you can grasp in about three seconds", checked: false },
  { id: "no-walls-of-text", section: "Clarity", label: "No walls of text: a few words or one image per slide", checked: false },
  { id: "back-of-room", section: "Clarity", label: "Readable from the back of the room: large type, high contrast", checked: false },
  { id: "image-licensing", section: "Rights", label: "Every image, chart and font is yours or licensed for stage and video use", checked: false },
  { id: "no-ted-logos", section: "Rights", label: "No TED or TEDx logos or branding on any slide", checked: false },
  { id: "sources-credited", section: "Rights", label: "Data and quotes are credited where a claim depends on them", checked: false },
  { id: "beat-alignment", section: "Script", label: "Each slide change lines up with a cue in the script", checked: false },
  { id: "no-slide-reading", section: "Script", label: "You can deliver every beat without reading the slide aloud", checked: false },
  { id: "aspect-ratio", section: "Delivery", label: "Deck is 16:9", checked: false },
  { id: "backup-pdf", section: "Delivery", label: "Backup PDF and a copy on a USB stick or the organizer's laptop", checked: false },
];
export function mergeChecklist(saved: ChecklistItem[] | null | undefined): ChecklistItem[] {
  if (!saved || saved.length === 0) return DEFAULT_SLIDES_CHECKLIST.map((i) => ({ ...i }));
  return saved;
}
export function slidesReadiness(items: ChecklistItem[]) {
  const total = items.length; const done = items.filter((i) => i.checked).length;
  return { done, total, percent: total === 0 ? 0 : Math.round((done / total) * 100), ready: total > 0 && done === total };
}

// ---------------- Redaction (F2.16) ----------------
export interface RedactOptions { emails?: boolean; phones?: boolean; amounts?: boolean; custom?: string[] }
export const REDACTED = "[REDACTED]";
const escapeRe = (s: string) => s.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
export function redactText(input: string, opts: RedactOptions = {}): { text: string; count: number } {
  const o = { emails: true, phones: true, amounts: true, custom: [] as string[], ...opts };
  let text = input; let count = 0;
  const sub = (re: RegExp) => { text = text.replace(re, () => { count++; return REDACTED; }); };
  // Custom terms first so a name inside an email is still caught as one token; longest first so "Acme Corp" wins over "Acme".
  const terms = [...new Set(o.custom.map((t) => t.trim()).filter(Boolean))].sort((a, b) => b.length - a.length);
  for (const t of terms) sub(new RegExp(`(?<![\\p{L}\\p{N}])${escapeRe(t)}(?![\\p{L}\\p{N}])`, "giu"));
  if (o.emails) sub(/[A-Z0-9._%+-]+@[A-Z0-9.-]+\.[A-Z]{2,}/gi);
  if (o.amounts) sub(/(?:[$€£]\s?\d[\d,]*(?:\.\d+)?(?:\s?(?:k|m|bn|million|billion|thousand))?|\b\d[\d,]*(?:\.\d+)?\s?(?:dollars|USD|euros|EUR|pounds|GBP)\b)/gi);
  if (o.phones) sub(/(?<![\w.])(?:\+?\d{1,3}[\s.-]?)?(?:\(\d{2,4}\)[\s.-]?|\d{2,4}[\s.-])\d{3,4}[\s.-]?\d{3,4}(?!\w)/g);
  return { text, count };
}

// ---------------- Quote card SVG (F4.6) ----------------
export const xmlEscape = (s: string) => s.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;").replace(/'/g, "&#39;");
export function wrapLines(text: string, maxChars: number, maxLines: number): string[] {
  const words = text.trim().split(/\s+/).filter(Boolean); const lines: string[] = []; let cur = "";
  for (const w of words) {
    if (cur && (cur + " " + w).length > maxChars) { lines.push(cur); cur = w; } else cur = cur ? cur + " " + w : w;
  }
  if (cur) lines.push(cur);
  if (lines.length > maxLines) { const k = lines.slice(0, maxLines); k[maxLines - 1] = k[maxLines - 1].replace(/[\s.,;:!?-]*$/, "") + "…"; return k; }
  return lines;
}
// Decision 4B: three selectable quote-card themes.
export type QuoteThemeKey = "ink-ivory" | "ink-dark" | "warm-paper";
export interface QuoteTheme { key: QuoteThemeKey; label: string; bg: string; text: string; accent: string; muted: string }
export const QUOTE_THEMES: QuoteTheme[] = [
  { key: "ink-ivory", label: "Ink & Ivory Light", bg: "#FAF8F4", text: "#141413", accent: "#C92A2A", muted: "#5F5B53" },
  { key: "ink-dark", label: "Ink Dark", bg: "#141413", text: "#FAF8F4", accent: "#E8594A", muted: "#B9B2A3" },
  { key: "warm-paper", label: "Warm Paper", bg: "#F2ECE1", text: "#1E1B18", accent: "#9C4221", muted: "#5F5448" },
];
export const DEFAULT_QUOTE_THEME: QuoteThemeKey = "ink-ivory";
export const QUOTE_CARD_SIZE = { width: 1200, height: 630 } as const;
export function buildQuoteCardSvg(quote: { text: string; attribution?: string }, themeKey: QuoteThemeKey = DEFAULT_QUOTE_THEME): string {
  const th = QUOTE_THEMES.find((t) => t.key === themeKey) ?? QUOTE_THEMES[0];
  const lines = wrapLines(quote.text || "Your quote appears here", 34, 6);
  const size = lines.length > 4 ? 52 : 60; const lh = size * 1.3;
  const startY = 280 - ((lines.length - 1) * lh) / 2;
  const body = lines.map((l, i) => `<text x="100" y="${Math.round(startY + i * lh)}" font-family="Georgia, 'Times New Roman', serif" font-size="${size}" fill="${th.text}">${xmlEscape(l)}</text>`).join("");
  const who = quote.attribution ? `<text x="100" y="500" font-family="Helvetica, Arial, sans-serif" font-size="30" fill="${th.accent}">${xmlEscape("- " + quote.attribution)}</text>` : "";
  return `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 1200 630" width="1200" height="630" role="img" aria-label="${xmlEscape(quote.text.slice(0, 120))}">`
    + `<rect width="1200" height="630" fill="${th.bg}"/><rect x="40" y="40" width="1120" height="550" fill="none" stroke="${th.accent}" stroke-opacity="0.5" stroke-width="2"/>`
    + `<text x="100" y="170" font-family="Georgia, serif" font-size="140" fill="${th.accent}">“</text>${body}${who}`
    + `<text x="100" y="570" font-family="Helvetica, Arial, sans-serif" font-size="20" fill="${th.muted}">Shared from an independently organized TEDx event</text></svg>`;
}
export const svgDataUrl = (svg: string) => `data:image/svg+xml;charset=utf-8,${encodeURIComponent(svg)}`;
// Client only: draws the 1200x630 SVG onto a canvas and resolves with a PNG blob.
export function svgToPngBlob(svg: string): Promise<Blob> {
  return new Promise((resolve, reject) => {
    const img = new Image();
    // Object URL (not data:) so it works under stricter img-src blob: CSPs. Revoked in every exit path.
    const url = URL.createObjectURL(new Blob([svg], { type: "image/svg+xml;charset=utf-8" }));
    const done = () => URL.revokeObjectURL(url);
    img.onload = () => {
      try {
        const canvas = document.createElement("canvas");
        canvas.width = QUOTE_CARD_SIZE.width; canvas.height = QUOTE_CARD_SIZE.height;
        const ctx = canvas.getContext("2d");
        if (!ctx) return reject(new Error("Canvas is not available in this browser."));
        ctx.drawImage(img, 0, 0, QUOTE_CARD_SIZE.width, QUOTE_CARD_SIZE.height);
        canvas.toBlob((b) => (b ? resolve(b) : reject(new Error("Could not create the PNG."))), "image/png");
      } catch (e) { reject(e); } finally { done(); }
    };
    img.onerror = () => { done(); reject(new Error("Could not render the card.")); };
    img.src = url;
  });
}

// ---------------- Talk stats (F4.8) ----------------
export const STATS_FRAMING = "Typical first-year range for non-celebrity speakers: low thousands to low hundreds of thousands. A modest number is normal. The talk is a credibility asset, not a view-count game.";
export interface StatTrendRow extends StatRow { viewsDelta: number | null; likesDelta: number | null; commentsDelta: number | null }
const delta = (a?: number | null, b?: number | null) => (a == null || b == null ? null : a - b);
export function formatStatsTrend(rows: StatRow[]) {
  const sorted = [...rows].sort((a, b) => a.on_date.localeCompare(b.on_date));
  const trend: StatTrendRow[] = sorted.map((r, i) => {
    const prev = i > 0 ? sorted[i - 1] : null;
    return { ...r, viewsDelta: prev ? delta(r.views, prev.views) : null, likesDelta: prev ? delta(r.likes, prev.likes) : null, commentsDelta: prev ? delta(r.comments, prev.comments) : null };
  });
  const withViews = sorted.filter((r) => r.views != null);
  let summary = "No stats logged yet. Add a first reading once the official video is live.";
  if (withViews.length === 1) summary = `${(withViews[0].views ?? 0).toLocaleString("en-US")} views logged. Add another reading later to see growth.`;
  else if (withViews.length > 1) {
    const first = withViews[0]; const last = withViews[withViews.length - 1]; const firstViews = first.views ?? 0; const lastViews = last.views ?? 0; const gain = lastViews - firstViews;
    const pct = firstViews > 0 ? Math.round((gain / firstViews) * 100) : null;
    summary = `${gain >= 0 ? "+" : "-"}${Math.abs(gain).toLocaleString("en-US")} views between ${shortDate(first.on_date)} and ${shortDate(last.on_date)}${pct != null ? ` (${gain >= 0 ? "+" : ""}${pct}%)` : ""}.`;
  }
  const max = Math.max(0, ...sorted.map((r) => r.views ?? 0));
  const bars = sorted.map((r) => ({ on_date: r.on_date, views: r.views ?? 0, pct: max > 0 ? Math.round(((r.views ?? 0) / max) * 100) : 0 }));
  return { rows: trend, summary, bars, framing: STATS_FRAMING };
}

// ---------------- Outcomes (F4.13) ----------------
export const OUTCOME_KINDS: { key: OutcomeKind; label: string }[] = [
  { key: "inquiry", label: "Inquiry" }, { key: "booking", label: "Booking" }, { key: "fee_change", label: "Fee change" }, { key: "press", label: "Press" }, { key: "book_note", label: "Book note" },
];
export const formatDollars = (cents: number) => `$${(cents / 100).toLocaleString("en-US", { minimumFractionDigits: cents % 100 === 0 ? 0 : 2, maximumFractionDigits: 2 })}`;
export function outcomeTotals(rows: OutcomeRow[]) {
  const byKind: Record<string, number> = { inquiry: 0, booking: 0, fee_change: 0, press: 0, book_note: 0 };
  let revenueCents = 0;
  for (const r of rows) {
    byKind[r.kind] = (byKind[r.kind] ?? 0) + 1;
    if ((r.kind === "booking" || r.kind === "fee_change") && typeof r.amount_cents === "number" && r.amount_cents > 0) revenueCents += r.amount_cents;
  }
  return { total: rows.length, byKind, revenueCents, revenueLabel: formatDollars(revenueCents) };
}
export const dollarsToCents = (s: string): number | null => { const n = Number(s.replace(/[$,\s]/g, "")); return s.trim() && Number.isFinite(n) && n >= 0 ? Math.round(n * 100) : null; };

// A calendar day ("2026-12-23") as "Dec 23, 2026", never shifted by the reader's time zone.
export function shortDate(iso: string): string {
  const d = /^\d{4}-\d{2}-\d{2}$/.test(iso) ? new Date(iso + "T00:00:00Z") : null;
  return d && !Number.isNaN(d.getTime()) ? d.toLocaleDateString("en-US", { month: "short", day: "numeric", year: "numeric", timeZone: "UTC" }) : iso;
}

// ---------------- Shared fetch helper ----------------
// Server codes that have a plain sentence of their own. Anything else falls back to the general line.
const AMPLIFY_CODE_TEXT: Record<string, string> = {
  MEMBERSHIP_REQUIRED: "This is a member tool. Choose a plan on the My account page to save and draft here.",
  // P1-M1: a paused plan is still a plan. No plan to choose, a way to resume.
  PLAN_PAUSED: "Your plan is paused. Resume it on the My account page to save and draft here.",
  FEATURE_OFF: "This tool is not switched on yet.",
  CLIP_PLAN_CHANGED: "This clip plan was changed in another tab. Reload the page to see the latest plan, then make your change again.",
  KIT_CHANGED: "This was saved from another tab or device since you opened it, so nothing was overwritten. Your text is still on this screen. Copy anything you want to keep, then reload the page to see the latest version.",
  NOT_FOUND: "That record is no longer there, possibly removed in another tab. Reload the page to see what is saved.",
  GATE_CHECK_FAILED: "We could not check your plan just now. Nothing was lost; try again in a moment.",
};
const failText = (j: any) => j.message ?? AMPLIFY_CODE_TEXT[String(j.error ?? j.code ?? "")] ?? GENERIC_ERROR;
export async function postAmplify(resource: string, talkId: string, payload: unknown): Promise<{ ok: boolean; code?: string; message?: string; data?: any }> {
  try {
    const r = await fetch("/api/phase2/amplify", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ resource, talkId, payload }) });
    const j = await r.json().catch(() => ({}));
    if (!r.ok) return { ok: false, code: j.error ?? j.code ?? "ERROR", message: failText(j) };
    return { ok: true, data: j };
  } catch { return { ok: false, code: "NETWORK", message: "Network problem. Try again." }; }
}
// Saves of one whole document (quote kit, press kit, article pitches, slides checklist) go one after another, each
// carrying the updated_at that the save before it returned, so a member never conflicts with their own autosave. `seen`
// is the stamp the page loaded: null when it loaded no row, undefined when unknown (the server then keeps the old way).
// The stamp is kept as the exact text the database gave, never turned into a Date.
export function createSaveQueue(initial: string | null | undefined, post: (resource: string, talkId: string, payload: Record<string, unknown>) => ReturnType<typeof postAmplify> = postAmplify) {
  let seen = initial;
  let tail: Promise<unknown> = Promise.resolve();
  return {
    save(resource: string, talkId: string, payload: Record<string, unknown>) {
      const run = tail.then(async () => {
        const r = await post(resource, talkId, seen === undefined ? payload : { ...payload, seen });
        if (r.ok && typeof r.data?.updated_at === "string") seen = r.data.updated_at;
        return r;
      });
      tail = run.catch(() => undefined);
      return run;
    },
  };
}
// `replaces` is the id of the draft on screen (see savedMark for one that was loaded); `generation` is the id of the
// draft that came back. Without `replaces`, the same request gets the same saved draft for two days.
export async function postAi(action: string, talkId: string, vars: Record<string, string> = {}, replaces?: string | null): Promise<{ ok: boolean; code?: string; message?: string; output?: any; generation?: string; linterRan?: boolean; flags?: Array<{ rule: string; quote: string; why: string; fix: string }> }> {
  try {
    const r = await fetch(`/api/ai/${action}`, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ talkId, vars, ...(replaces ? { replaces } : {}) }) });
    const j = await r.json().catch(() => ({}));
    const id = typeof j.generation === "string" ? { generation: j.generation as string } : {};
    if (!r.ok) return { ok: false, code: j.error ?? j.code ?? "ERROR", message: failText(j), ...id };
    const meta: { linterRan?: boolean; flags?: Array<{ rule: string; quote: string; why: string; fix: string }> } = {};
    if (typeof j.linterRan === "boolean") meta.linterRan = j.linterRan;
    if (Array.isArray(j.flags)) meta.flags = j.flags;
    return { ok: true, output: j.output ?? j, ...id, ...meta };
  } catch { return { ok: false, code: "NETWORK", message: "Network problem. Try again." }; }
}
