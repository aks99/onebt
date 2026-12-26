// Speaker Visibility Score (plan 5.5, owner decision 5A). Pure: the screen and the server read this one file, so the
// score a member sees and the score that is saved cannot disagree. Our system reads ONLY the addresses the speaker
// pastes: their own website (up to 3 more pages of it) and one talk link, 5 requests at most in one check. Everything
// else (search results, LinkedIn, the speaker's photo) is the guided self-audit, answered by the member.

import { onSite, siteOf } from "@/lib/security/sameSite";
import type { PillarKey } from "./types";

export type { PillarKey };
export const PILLAR_KEYS: readonly PillarKey[] = ["search", "positioning", "proof", "footprint"];
export const PILLAR_LABELS: Record<PillarKey, string> = { search: "Search presence", positioning: "Speaker positioning", proof: "Proof and credentials", footprint: "Talk footprint" };
export const PILLAR_POINTS = 25;

export interface Links { website: string; pages: string[]; talk: string }
export const EMPTY_LINKS: Links = { website: "", pages: [], talk: "" };
export const MAX_EXTRA_PAGES = 3;
export const LINK_MAX_CHARS = 500;
export const HISTORY_MAX = 24;
const FIELD_CAP = 300;

// ---------- the checks, exactly as plan 5.5 (points included) ----------

export type CheckSource = "website" | "pages" | "talk" | "workspace";
export interface CheckDef { id: string; pillar: PillarKey; points: number; source: CheckSource; label: string }
export const AUTOMATED: readonly CheckDef[] = [
  { id: "site_https_title", pillar: "search", points: 5, source: "website", label: "Your website opens over https and has a title" },
  { id: "site_name_in_title", pillar: "search", points: 5, source: "pages", label: "A title or description carries your name" },
  { id: "pos_keywords", pillar: "positioning", points: 5, source: "pages", label: "A title or description uses at least two key words of your idea sentence" },
  { id: "pos_name_same", pillar: "positioning", points: 5, source: "pages", label: "Your name is spelled the same on every page checked" },
  { id: "proof_section", pillar: "proof", points: 5, source: "pages", label: "Your site has a speaking, talks, press, research or book section" },
  { id: "proof_contact", pillar: "proof", points: 5, source: "pages", label: "Your site shows a way to contact you" },
  { id: "proof_prior_stage", pillar: "proof", points: 5, source: "workspace", label: "One earlier stage is logged in your workspace" },
  { id: "proof_bio", pillar: "proof", points: 5, source: "workspace", label: "A bio is saved in your workspace" },
  { id: "talk_resolves", pillar: "footprint", points: 10, source: "talk", label: "Your talk link opens on a known video site and has a title" },
  { id: "talk_name", pillar: "footprint", points: 5, source: "talk", label: "The talk title or channel carries your name" },
];

export type Answer = "yes" | "partly" | "no";
export const ANSWERS: readonly Answer[] = ["yes", "partly", "no"];
export const ANSWER_POINTS: Record<Answer, number> = { yes: 5, partly: 2, no: 0 };
export const ANSWER_LABELS: Record<Answer, string> = { yes: "Yes", partly: "Partly", no: "No" };
export interface SelfDef { id: string; pillar: PillarKey; points: number; question: string }
export const SELF_AUDIT: readonly SelfDef[] = [
  { id: "self_search_first_page", pillar: "search", points: 5, question: "When you search your name, do you show up on the first page?" },
  { id: "self_first_result_yours", pillar: "search", points: 5, question: "Is the first result a page you control?" },
  { id: "self_nothing_outdated", pillar: "search", points: 5, question: "Is there nothing outdated or off topic in the first results?" },
  { id: "self_linkedin_headline", pillar: "positioning", points: 5, question: "Does your LinkedIn headline match your Speaker Promise?" },
  { id: "self_same_photo", pillar: "positioning", points: 5, question: "Are the photo and the one-line description the same everywhere?" },
  { id: "self_bio_leads_idea", pillar: "positioning", points: 5, question: "Does your bio lead with the idea, not with job titles?" },
  { id: "self_third_party", pillar: "proof", points: 5, question: "Does a named third party vouch for your work somewhere public?" },
  { id: "self_find_speaking", pillar: "footprint", points: 5, question: "Can a curator find you speaking in under a minute?" },
  { id: "self_topics_listed", pillar: "footprint", points: 5, question: "Are your talk topics listed somewhere public?" },
];

const AUTO_BY_ID = new Map(AUTOMATED.map((c) => [c.id, c]));
const SELF_BY_ID = new Map(SELF_AUDIT.map((q) => [q.id, q]));
export const pillarMax = (p: PillarKey) => AUTOMATED.filter((c) => c.pillar === p).reduce((n, c) => n + c.points, 0) + SELF_AUDIT.filter((q) => q.pillar === p).reduce((n, q) => n + q.points, 0);
export const NO_LINK_TEXT = "Add a link to check this";
export const NO_NAME_TEXT = "Add your name in My account to check this";
export const NO_IDEA_TEXT = "Lock your idea in one sentence first to check this";

// ---------- stored shapes ----------

export interface StoredCheck { id: string; points: number; ok: boolean; text: string }
export type StoredPage = { which: string; host: string; title: string; description: string } | { which: string; reason: string; text: string };
export type StoredTalk = { host: string; title: string; author: string } | { reason: string; text: string };
export interface Automated { checks: StoredCheck[]; pages: StoredPage[]; talk: StoredTalk | null; matches: { section: string[]; contact: string[] } }
export type Answers = Record<string, Answer>;
export interface PillarScore { system: number; self: number; total: number }
export type Pillars = Record<PillarKey, PillarScore>;
export interface Scored { pillars: Pillars; score: number }
export interface HistoryEntry { at: string; score: number }

const isObj = (v: unknown): v is Record<string, unknown> => typeof v === "object" && v !== null && !Array.isArray(v);
const str = (v: unknown, max = FIELD_CAP) => (typeof v === "string" ? v.slice(0, max) : "");

/** Whatever is stored, as a clean Automated or null when no check has completed. Unknown ids and odd values are dropped. */
export function readAutomated(raw: unknown): Automated | null {
  if (!isObj(raw) || !Array.isArray(raw.checks)) return null;
  const seen = new Set<string>(), checks: StoredCheck[] = [];
  for (const c of raw.checks) {
    if (!isObj(c) || typeof c.id !== "string" || seen.has(c.id)) continue;
    const def = AUTO_BY_ID.get(c.id);
    if (!def) continue;
    seen.add(c.id);
    const ok = c.ok === true;
    checks.push({ id: c.id, points: ok ? def.points : 0, ok, text: str(c.text) });
  }
  if (!checks.length) return null;
  const pages: StoredPage[] = (Array.isArray(raw.pages) ? raw.pages : []).filter(isObj).slice(0, 5).map((p) =>
    typeof p.reason === "string" ? { which: str(p.which, 40), reason: str(p.reason, 40), text: str(p.text) } : { which: str(p.which, 40), host: str(p.host, 253), title: str(p.title), description: str(p.description) });
  const t = raw.talk;
  const talk: StoredTalk | null = isObj(t) ? (typeof t.reason === "string" ? { reason: str(t.reason, 40), text: str(t.text) } : { host: str(t.host, 253), title: str(t.title), author: str(t.author) }) : null;
  const m = isObj(raw.matches) ? raw.matches : {};
  const list = (v: unknown) => (Array.isArray(v) ? v.filter((x): x is string => typeof x === "string").slice(0, 3).map((x) => x.slice(0, 60)) : []);
  return { checks, pages, talk, matches: { section: list(m.section), contact: list(m.contact) } };
}

/** Only known ids with a known value survive. */
export function readAnswers(raw: unknown): Answers {
  const out: Answers = {};
  if (!isObj(raw)) return out;
  for (const [id, v] of Object.entries(raw)) if (SELF_BY_ID.has(id) && typeof v === "string" && (ANSWERS as readonly string[]).includes(v)) out[id] = v as Answer;
  return out;
}

const zero = (): Pillars => ({ search: { system: 0, self: 0, total: 0 }, positioning: { system: 0, self: 0, total: 0 }, proof: { system: 0, self: 0, total: 0 }, footprint: { system: 0, self: 0, total: 0 } });

/** Pillars and score from what is stored. Server and screen call this; nothing else sets a score. */
export function scoreVisibility(automatedRaw: unknown, selfRaw: unknown): Scored {
  const automated = readAutomated(automatedRaw), answers = readAnswers(selfRaw), pillars = zero();
  for (const c of automated?.checks ?? []) pillars[AUTO_BY_ID.get(c.id)!.pillar].system += c.points;
  for (const [id, a] of Object.entries(answers)) pillars[SELF_BY_ID.get(id)!.pillar].self += ANSWER_POINTS[a];
  let score = 0;
  for (const k of PILLAR_KEYS) { pillars[k].total = Math.min(PILLAR_POINTS, pillars[k].system + pillars[k].self); score += pillars[k].total; }
  return { pillars, score };
}

/** A score exists only once the member has answered a question or a check has completed. Saving links alone is not that. */
export const hasEvidence = (automatedRaw: unknown, selfRaw: unknown) => readAutomated(automatedRaw) !== null || Object.keys(readAnswers(selfRaw)).length > 0;

export function readPillars(raw: unknown): Pillars | null {
  if (!isObj(raw)) return null;
  const out = zero();
  for (const k of PILLAR_KEYS) {
    const p = raw[k];
    if (!isObj(p)) return null;
    const n = (v: unknown) => (typeof v === "number" && Number.isFinite(v) ? Math.max(0, Math.min(PILLAR_POINTS, Math.round(v))) : null);
    const system = n(p.system), self = n(p.self), total = n(p.total);
    if (system === null || self === null || total === null) return null;
    out[k] = { system, self, total };
  }
  return out;
}

export function readHistory(raw: unknown): HistoryEntry[] {
  if (!Array.isArray(raw)) return [];
  return raw.filter((h): h is Record<string, unknown> => isObj(h) && typeof h.at === "string" && typeof h.score === "number" && Number.isFinite(h.score))
    .map((h) => ({ at: String(h.at).slice(0, 40), score: Math.max(0, Math.min(100, Math.round(h.score as number))) })).slice(-HISTORY_MAX);
}
/** Oldest first, newest 24 kept. */
export const appendHistory = (raw: unknown, at: string, score: number): HistoryEntry[] => [...readHistory(raw), { at, score }].slice(-HISTORY_MAX);

// ---------- links ----------

export type LinksResult = { ok: true; links: Links } | { ok: false; message: string };
const BOX = { website: "Your website", pages: "More pages on your website", talk: "A talk or speaking clip" } as const;
const LINKEDIN_MESSAGE = (box: string) => `${box}: LinkedIn is checked by you, in the questions below. Our system never opens LinkedIn.`;

const isLinkedIn = (host: string) => host === "linkedin.com" || host.endsWith(".linkedin.com") || host === "lnkd.in";

type One = { ok: true; url: URL } | { ok: false; message: string };
function parseOne(raw: string, box: string): One {
  const text = raw.trim();
  if (text.length > LINK_MAX_CHARS) return { ok: false, message: `${box}: that address is longer than ${LINK_MAX_CHARS} characters.` };
  const scheme = /^([a-z][a-z0-9+.-]*):\/\//i.exec(text);
  if (scheme && scheme[1].toLowerCase() === "http") return { ok: false, message: `${box}: use the https address. Change http:// to https:// and try again.` };
  if (scheme && scheme[1].toLowerCase() !== "https") return { ok: false, message: `${box}: only https addresses can be read.` };
  let url: URL;
  try { url = new URL(scheme ? text : `https://${text}`); } catch { return { ok: false, message: `${box}: that does not look like a web address.` }; }
  if (url.protocol !== "https:") return { ok: false, message: `${box}: only https addresses can be read.` };
  if (url.username || url.password) return { ok: false, message: `${box}: remove the user name and password from the address.` };
  if (isLinkedIn(url.hostname.toLowerCase())) return { ok: false, message: LINKEDIN_MESSAGE(box) };
  if (url.port !== "" && url.port !== "443") return { ok: false, message: `${box}: remove the port number from the address.` };
  const host = url.hostname;
  if (!host.includes(".") || /^[0-9.]+$/.test(host) || host.includes(":") || /\.(local|internal|localhost)$/i.test(host)) return { ok: false, message: `${box}: that does not look like a public web address.` };
  url.hash = "";
  return { ok: true, url };
}

/** The boxes as a member typed them, or a plain message naming the box. Pure and cheap, and run again before every fetch. */
export function validateLinks(input: unknown): LinksResult {
  if (!isObj(input)) return { ok: false, message: "Those links did not look right. Reload the page and try again." };
  const { website, pages, talk } = input;
  if (typeof website !== "string" || typeof talk !== "string" || (pages !== undefined && !Array.isArray(pages)) || (Array.isArray(pages) && pages.some((p) => typeof p !== "string")))
    return { ok: false, message: "Those links did not look right. Reload the page and try again." };
  const extra = ((pages ?? []) as string[]).map((p) => p.trim()).filter(Boolean);
  if (extra.length > MAX_EXTRA_PAGES) return { ok: false, message: `${BOX.pages}: add up to ${MAX_EXTRA_PAGES} pages. A check reads 5 addresses at most.` };

  const out: Links = { website: "", pages: [], talk: "" };
  let site = "";
  if (website.trim()) {
    const r = parseOne(website, BOX.website);
    if (!r.ok) return r;
    out.website = r.url.toString(); site = siteOf(r.url.hostname);
  }
  if (extra.length && !out.website) return { ok: false, message: `${BOX.pages}: add your website first. These pages must be on it.` };
  const seen = new Set<string>(out.website ? [out.website] : []);
  for (const p of extra) {
    const r = parseOne(p, BOX.pages);
    if (!r.ok) return r;
    if (!onSite(r.url.hostname, site)) return { ok: false, message: `${BOX.pages}: ${r.url.hostname} is not part of your website (${site}). Add pages from your own site only.` };
    const href = r.url.toString();
    if (!seen.has(href)) { seen.add(href); out.pages.push(href); }
  }
  if (talk.trim()) {
    const r = parseOne(talk, BOX.talk);
    if (!r.ok) return r;
    out.talk = r.url.toString();
  }
  return { ok: true, links: out };
}

export const linksEqual = (a: Links, b: Links) => a.website === b.website && a.talk === b.talk && a.pages.length === b.pages.length && a.pages.every((p, i) => p === b.pages[i]);
export function readLinks(raw: unknown): Links {
  if (!isObj(raw)) return { ...EMPTY_LINKS, pages: [] };
  const s = (v: unknown) => (typeof v === "string" ? v.slice(0, LINK_MAX_CHARS) : "");
  return { website: s(raw.website), pages: Array.isArray(raw.pages) ? raw.pages.filter((p): p is string => typeof p === "string").slice(0, MAX_EXTRA_PAGES).map((p) => p.slice(0, LINK_MAX_CHARS)) : [], talk: s(raw.talk) };
}
export const hasLinks = (l: Links) => !!(l.website || l.pages.length || l.talk);

const VIDEO_HOSTS = new Set(["youtube.com", "www.youtube.com", "m.youtube.com", "youtu.be", "vimeo.com", "www.vimeo.com", "player.vimeo.com", "ted.com", "www.ted.com"]);
/** Suggestions for the form from the one-sheet's website and the Pitch Pack's links text. Nothing is saved from here. */
export function suggestLinks(contactWebsite: unknown, packLinks: unknown): Links | null {
  const found = typeof packLinks === "string" ? (packLinks.match(/(?:https?:\/\/|www\.)[^\s,;<>"')]+/gi) ?? []) : [];
  const hostOf = (u: string) => { try { return new URL(/^https?:\/\//i.test(u) ? u : `https://${u}`).hostname.toLowerCase(); } catch { return ""; } };
  const candidates = [typeof contactWebsite === "string" ? contactWebsite : "", ...found].map((u) => u.trim()).filter(Boolean);
  const site = candidates.find((u) => { const h = hostOf(u); return h && !isLinkedIn(h) && !VIDEO_HOSTS.has(h); }) ?? "";
  const talk = candidates.find((u) => VIDEO_HOSTS.has(hostOf(u))) ?? "";
  const clean = (u: string) => { if (!u) return ""; const r = validateLinks({ website: u, pages: [], talk: "" }); return r.ok ? r.links.website : ""; };
  const website = clean(site);
  const talkOk = talk ? (() => { const r = validateLinks({ website: "", pages: [], talk }); return r.ok ? r.links.talk : ""; })() : "";
  return website || talkOk ? { website, pages: [], talk: talkOk } : null;
}

// ---------- reading a page (matching rules) ----------

/** Lower case, accents removed, anything that is not a letter or digit becomes one space. */
export function norm(s: unknown): string {
  return String(s ?? "").normalize("NFD").replace(/[\u0300-\u036f]/g, "").toLowerCase().replace(/[^\p{L}\p{N}]+/gu, " ").trim();
}
const hasWords = (haystack: string, needle: string) => !!needle && ` ${haystack} `.includes(` ${needle} `);

/** Every part of the name as a whole word. One-letter parts (initials) are not counted. */
export function mentionsName(text: string, name: string): boolean {
  const t = norm(text), parts = norm(name).split(" ").filter((p) => p.length >= 2);
  if (!parts.length) return false;
  return hasWords(t, parts.join(" ")) || parts.every((p) => hasWords(t, p));
}

const COMMON = new Set(("that this with from your have what when they them then than will would could should about into over more most some such only also just like make made help every each other their there these those where which while being been were because through between before after again under until again very much many even ever here why how who whom whose our out for and the are was has had not but can all any one two its own get got let may might must shall").split(" "));
/** Key words of the idea sentence: 4 letters or more, not a common word, each once. */
export function keyWords(sentence: string): string[] {
  const out: string[] = [];
  for (const w of norm(sentence).split(" ")) if (w.length >= 4 && !COMMON.has(w) && !out.includes(w)) out.push(w);
  return out;
}

const SECTION_WORDS = ["speaking", "speaker", "speak", "talk", "talks", "keynote", "keynotes", "press", "media", "research", "book", "books", "publications"];
const CONTACT_PHRASES = ["contact", "get in touch", "reach me", "reach out", "email me", "email", "e mail", "enquiries", "inquiries", "booking", "work with me", "say hello"];
const sectionLink = (t: string) => { const n = norm(t); return SECTION_WORDS.some((w) => hasWords(n, w)); };
const contactLink = (t: string) => { const n = norm(t); return CONTACT_PHRASES.some((w) => hasWords(n, w)); };

// ---------- what a page that could not be read says ----------

const REASON_TEXT: Record<string, string> = {
  bad_url: "We could not read this address.", not_https: "This address does not start with https, so we did not open it.", bad_port: "This address uses a port number we do not open.",
  credentials: "This address has a user name or password in it, so we did not open it.", bad_host: "This does not look like a public web address.", ip_literal: "This is a number address, not a site name, so we did not open it.",
  blocked_host: "This site does not allow automated reads, so we did not open it.", dns_failed: "We could not find this site just now.", private_address: "This site could not be reached from our system.",
  address_mismatch: "This site could not be reached from our system.", too_many_redirects: "This address sent us around too many times.", bad_redirect: "This address sent us somewhere we could not follow.", left_site: "This address sends visitors to a different site, so we did not follow it. Use the address it ends on.",
  http_status: "The site answered with an error instead of the page.", not_html: "This address is not a web page.", not_json: "The video site did not give us details for this link.",
  bad_encoding: "The site sent the page in a form we cannot read.", too_large: "This page is too large for us to read.", timeout: "The site took too long to answer.", network: "We could not reach this site just now.",
  too_many_pages: "This page was left out because a check makes 5 requests at most, and each redirect counts as one. Use the address each page ends on.", unknown_host: "We read talk links from YouTube, Vimeo and TED only, so this one is not read. Answer the questions below instead.",
};
export const reasonText = (reason: string) => REASON_TEXT[Object.hasOwn(REASON_TEXT, reason) ? reason : "network"];

// ---------- evaluating a run ----------

export type PageFetch = { ok: true; finalUrl: string; title: string; description: string; ogTitle: string; ogDescription: string; h1: string; linkTexts: string[] } | { ok: false; reason: string };
export type TalkFetch = { ok: true; host: string; title: string; author: string } | { ok: false; reason: string };
export interface EvaluateInput {
  name: string | null; ideaSentence: string | null;
  pages: readonly PageFetch[];        // the website first, then the more pages; empty when no website was given
  talk: TalkFetch | null;             // null when no talk link was given
  workspace: { priorStage: boolean; bioSaved: boolean };
}

const hostOfUrl = (u: string) => { try { return new URL(u).hostname.toLowerCase(); } catch { return ""; } };
const cut = (s: string) => String(s ?? "").slice(0, FIELD_CAP);

export function evaluatePages(input: EvaluateInput): Automated {
  const name = (input.name ?? "").trim(), idea = (input.ideaSentence ?? "").trim();
  const pages = input.pages.slice(0, 5), readable = pages.filter((p): p is Extract<PageFetch, { ok: true }> => p.ok);
  const titleOf = (p: Extract<PageFetch, { ok: true }>) => p.title || p.ogTitle, descOf = (p: Extract<PageFetch, { ok: true }>) => p.description || p.ogDescription;
  const text = (p: Extract<PageFetch, { ok: true }>) => `${titleOf(p)} ${descOf(p)}`;
  const failedText = pages.length && !readable.length ? "No page could be read, so this was not checked." : null;
  const checks: StoredCheck[] = [];
  const add = (id: string, ok: boolean, t: string) => { checks.push({ id, ok, points: ok ? AUTO_BY_ID.get(id)!.points : 0, text: cut(t) }); };
  const noPage = !pages.length;

  // website opens and has a title
  const site = pages[0];
  if (noPage) add("site_https_title", false, NO_LINK_TEXT);
  else if (!site.ok) add("site_https_title", false, reasonText(site.reason));
  else if (titleOf(site)) add("site_https_title", true, `Your website opened over https. Its title is "${titleOf(site)}".`.slice(0, FIELD_CAP));
  else add("site_https_title", false, "Your website opened but has no title set.");

  // name in a title or description
  if (noPage) add("site_name_in_title", false, NO_LINK_TEXT);
  else if (!name) add("site_name_in_title", false, NO_NAME_TEXT);
  else if (failedText) add("site_name_in_title", false, failedText);
  else if (readable.some((p) => mentionsName(text(p), name))) add("site_name_in_title", true, "Your name is in a page title or description.");
  else add("site_name_in_title", false, "Your name is not in the title or description of the pages we read.");

  // key words of the idea sentence
  const words = keyWords(idea);
  if (noPage) add("pos_keywords", false, NO_LINK_TEXT);
  else if (!idea) add("pos_keywords", false, NO_IDEA_TEXT);
  else if (failedText) add("pos_keywords", false, failedText);
  else {
    const best = readable.map((p) => words.filter((w) => hasWords(norm(text(p)), w)));
    const top = best.reduce((a, b) => (b.length > a.length ? b : a), [] as string[]);
    if (top.length >= 2) add("pos_keywords", true, `A page uses key words of your idea: ${top.slice(0, 4).join(", ")}.`);
    else add("pos_keywords", false, top.length === 1 ? `Only one key word of your idea appears (${top[0]}). Two are needed.` : "No key word of your idea appears in a title or description.");
  }

  // the same name on every page checked
  if (noPage) add("pos_name_same", false, NO_LINK_TEXT);
  else if (!name) add("pos_name_same", false, NO_NAME_TEXT);
  else if (readable.length < 2) add("pos_name_same", false, readable.length === 1 || pages.length === 1 ? "This needs two readable pages. Add one more page of your website." : "This needs two readable pages, and fewer than two could be read.");
  else if (readable.every((p) => mentionsName(text(p), name))) add("pos_name_same", true, `Your name appears on all ${readable.length} pages we read.`);
  else add("pos_name_same", false, "Your name is missing from the title or description of at least one page. Use it the same way on each.");

  // section and contact, by link text; only the link texts that matched are kept
  const section = [...new Set(readable.flatMap((p) => p.linkTexts.filter(sectionLink)))].slice(0, 3).map((t) => t.slice(0, 60));
  const contact = [...new Set(readable.flatMap((p) => p.linkTexts.filter(contactLink)))].slice(0, 3).map((t) => t.slice(0, 60));
  if (noPage) { add("proof_section", false, NO_LINK_TEXT); add("proof_contact", false, NO_LINK_TEXT); }
  else if (failedText) { add("proof_section", false, failedText); add("proof_contact", false, failedText); }
  else {
    add("proof_section", section.length > 0, section.length ? `Found a link called "${section[0]}".` : "No link to a speaking, talks, press, research or book section was found on the pages we read.");
    add("proof_contact", contact.length > 0, contact.length ? `Found a link called "${contact[0]}".` : "No contact link was found on the pages we read.");
  }

  // from the saved workspace, not from a page
  add("proof_prior_stage", input.workspace.priorStage, input.workspace.priorStage ? "An earlier stage is logged in your workspace." : "No earlier stage is logged yet. Add one under Prior Stages.");
  add("proof_bio", input.workspace.bioSaved, input.workspace.bioSaved ? "A bio is saved in your workspace." : "No bio is saved yet.");

  // the talk link
  const talk = input.talk;
  if (!talk) { add("talk_resolves", false, NO_LINK_TEXT); add("talk_name", false, NO_LINK_TEXT); }
  else if (!talk.ok) { add("talk_resolves", false, reasonText(talk.reason)); add("talk_name", false, reasonText(talk.reason)); }
  else {
    add("talk_resolves", !!talk.title, talk.title ? `The link opened on ${talk.host}. Its title is "${talk.title}".` : `The link opened on ${talk.host} but has no title.`);
    if (!name) add("talk_name", false, NO_NAME_TEXT);
    else if (mentionsName(`${talk.title} ${talk.author}`, name)) add("talk_name", true, "Your name is in the title or the channel name.");
    else add("talk_name", false, "Your name is not in the title or the channel name.");
  }

  const storedPages: StoredPage[] = pages.map((p, i) => {
    const which = i === 0 ? "Your website" : `Page ${i + 1}`;
    return p.ok ? { which, host: cut(hostOfUrl(p.finalUrl)), title: cut(titleOf(p)), description: cut(descOf(p)) } : { which, reason: p.reason, text: reasonText(p.reason) };
  });
  const storedTalk: StoredTalk | null = !talk ? null : talk.ok ? { host: cut(talk.host), title: cut(talk.title), author: cut(talk.author) } : { reason: talk.reason, text: reasonText(talk.reason) };
  return { checks, pages: storedPages, talk: storedTalk, matches: { section, contact } };
}

// ---------- what the screen shows, from the same stored data ----------

export type CheckState = "yes" | "no" | "unchecked";
export interface CheckLine { id: string; label: string; max: number; points: number; state: CheckState; text: string }
/** Every system check of one pillar, in order. Before a check has run, a linked check says so and an unlinked one asks for the link. */
export function systemLines(pillar: PillarKey, automatedRaw: unknown, links: Links, ctx: { hasName: boolean; hasIdea: boolean }): CheckLine[] {
  const stored = readAutomated(automatedRaw);
  return AUTOMATED.filter((c) => c.pillar === pillar).map((c) => {
    const s = stored?.checks.find((x) => x.id === c.id);
    if (s) return { id: c.id, label: c.label, max: c.points, points: s.points, state: s.ok ? "yes" : "no", text: s.text };
    const linked = c.source === "website" || c.source === "pages" ? !!links.website : c.source === "talk" ? !!links.talk : true;
    const nameNeeded = (c.id === "site_name_in_title" || c.id === "pos_name_same" || c.id === "talk_name") && !ctx.hasName;
    const text = !linked ? NO_LINK_TEXT : nameNeeded ? NO_NAME_TEXT : c.id === "pos_keywords" && !ctx.hasIdea ? NO_IDEA_TEXT : "Not checked yet. Press Check my pages.";
    return { id: c.id, label: c.label, max: c.points, points: 0, state: "unchecked" as const, text };
  });
}

export function formatWhen(iso: string | null | undefined): string {
  const d = iso ? new Date(iso) : null;
  if (!d || Number.isNaN(d.getTime())) return "";
  const M = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"];
  const p = (n: number) => String(n).padStart(2, "0");
  return `${M[d.getUTCMonth()]} ${d.getUTCDate()}, ${d.getUTCFullYear()}, ${p(d.getUTCHours())}:${p(d.getUTCMinutes())} UTC`;
}

// ---------- the review (what a curator would see) ----------

export const REVIEW_MIN_ANSWERS = 6;
export const canReview = (automatedRaw: unknown, selfRaw: unknown) => readAutomated(automatedRaw) !== null || Object.keys(readAnswers(selfRaw)).length >= REVIEW_MIN_ANSWERS;

/** A short mark of what a review was based on: the same checks and answers give the same mark. */
export function basisMark(checkedAt: string | null, selfRaw: unknown): string {
  const a = readAnswers(selfRaw);
  const text = `${checkedAt ?? ""}|${Object.keys(a).sort().map((k) => `${k}=${a[k]}`).join(",")}`;
  let h = 2166136261;
  for (let i = 0; i < text.length; i++) { h ^= text.charCodeAt(i); h = Math.imul(h, 16777619) >>> 0; }
  return h.toString(16);
}

const plain = (s: unknown, max: number) => String(s ?? "").replace(/[\u0000-\u001f\u007f-\u009f\u200b-\u200f\u202a-\u202e\u2066-\u2069]/g, " ").replace(/\s+/g, " ").trim().slice(0, max);
/** What the review prompt reads: extracted fields and the member's answers, as data, each capped. Never raw page text. */
export function reviewFindings(automatedRaw: unknown, selfRaw: unknown, scored: Scored) {
  const automated = readAutomated(automatedRaw), answers = readAnswers(selfRaw);
  return {
    score: scored.score,
    pillars: PILLAR_KEYS.map((k) => ({ key: k, system: scored.pillars[k].system, self: scored.pillars[k].self, of: PILLAR_POINTS })),
    checks: (automated?.checks ?? []).map((c) => ({ id: c.id, ok: c.ok, result: plain(c.text, 200) })),
    pages: (automated?.pages ?? []).map((p) => ("reason" in p ? { which: p.which, unreadable: plain(p.text, 120) } : { which: p.which, host: plain(p.host, 120), title: plain(p.title, 200), description: plain(p.description, 200) })),
    talk: !automated?.talk ? null : "reason" in automated.talk ? { unreadable: plain(automated.talk.text, 120) } : { host: plain(automated.talk.host, 120), title: plain(automated.talk.title, 200), channel: plain(automated.talk.author, 120) },
    answers: SELF_AUDIT.filter((q) => answers[q.id]).map((q) => ({ question: q.question, answer: answers[q.id] })),
  };
}

export interface Review { headline: string; pillars: { key: PillarKey; finding: string }[]; fixes: { pillar: PillarKey; text: string }[]; at: string; basedOn: { mark: string; checkedAt: string | null; answered: number } }
/** The stored review, or null when it is not in the shape the screen can show. */
export function readReview(raw: unknown): Review | null {
  if (!isObj(raw) || typeof raw.headline !== "string" || !Array.isArray(raw.pillars) || !Array.isArray(raw.fixes)) return null;
  const key = (k: unknown): k is PillarKey => typeof k === "string" && (PILLAR_KEYS as readonly string[]).includes(k);
  const b = isObj(raw.based_on) ? raw.based_on : {};
  return {
    headline: str(raw.headline, 400),
    pillars: raw.pillars.filter(isObj).filter((p) => key(p.key) && typeof p.finding === "string").slice(0, 4).map((p) => ({ key: p.key as PillarKey, finding: str(p.finding, 500) })),
    fixes: raw.fixes.filter(isObj).filter((f) => key(f.pillar) && typeof f.text === "string").slice(0, 3).map((f) => ({ pillar: f.pillar as PillarKey, text: str(f.text, 500) })),
    at: str(raw.at, 40),
    basedOn: { mark: str(b.mark, 20), checkedAt: typeof b.checked_at === "string" ? b.checked_at.slice(0, 40) : null, answered: typeof b.answered === "number" ? b.answered : 0 },
  };
}

// ---------- one shape for the screen ----------

export interface Snapshot { links: Links; automated: Automated | null; selfAudit: Answers; pillars: Pillars; score: number | null; review: Review | null; checkedAt: string | null; history: HistoryEntry[]; updatedAt: string | null }
export interface RowLike { links?: unknown; automated?: unknown; self_audit?: unknown; pillars?: unknown; score?: unknown; review?: unknown; checked_at?: unknown; history?: unknown; updated_at?: unknown }
export function toSnapshot(row: RowLike | null): Snapshot {
  const automated = readAutomated(row?.automated), selfAudit = readAnswers(row?.self_audit);
  const evidence = automated !== null || Object.keys(selfAudit).length > 0;
  const scored = scoreVisibility(automated, selfAudit);
  // Pillars and score are shown from the stored checks and answers, so a screen never shows a number the rows do not support.
  return {
    links: readLinks(row?.links), automated, selfAudit, pillars: scored.pillars,
    score: evidence ? scored.score : null,
    review: readReview(row?.review), checkedAt: typeof row?.checked_at === "string" ? row.checked_at : null,
    history: readHistory(row?.history), updatedAt: typeof row?.updated_at === "string" ? row.updated_at : null,
  };
}
