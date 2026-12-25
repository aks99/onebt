// AMPLIFY basics (Section 9, F4.1 to F4.4, F4.11, F4.12). Compliance is the feature: every text the member will
// send is checked against the TEDx rules (official link only, no re-upload, no logo, no TED endorsement, the phrase
// "independently organized TEDx event"). Text in, text out; the app never edits video.

export type PublicationState = "not_delivered" | "delivered" | "awaiting_upload" | "in_review" | "published" | "not_approved" | "limited";

// Realistic status copy (F4.1 v1.4). TED asks organizers to upload within a month; review takes 3 to 5 business
// days; flagged talks can take months. The launch plan counts from the confirmed link, never from a guess.
export const PUBLICATION: { key: PublicationState; label: string; copy: string }[] = [
  { key: "not_delivered", label: "Not delivered yet", copy: "The talk has not happened. Nothing to track." },
  { key: "delivered", label: "Delivered", copy: "You gave the talk. Ask the organizer when they expect to upload, and log the window here." },
  { key: "awaiting_upload", label: "Awaiting the organizer's upload", copy: "TED asks organizers to upload within a month of the event; many take longer. Nothing you do speeds this up, and asking twice does not help." },
  { key: "in_review", label: "In TED's review", copy: "Review usually takes 3 to 5 business days. A flagged talk can take months. The organizer hears first." },
  { key: "published", label: "Published", copy: "The official link is live. The launch plan counts from today." },
  { key: "not_approved", label: "Not approved for publication", copy: "Some talks are not published. The idea, the script and the rehearsal still happened; the Pitch Pack and the bio carry the talk." },
  { key: "limited", label: "Limited distribution", copy: "The talk is up but TED is not promoting it. The launch plan works the same way; your network is the audience." },
];
// The talk has been given once the state is anything after "not delivered yet". Journey step 6 ("Give the talk") counts
// from this as well as from the event date, so a talk the member has recorded as delivered or published is never unfinished.
export const DELIVERED_OR_LATER: ReadonlySet<string> = new Set<PublicationState>(["delivered", "awaiting_upload", "in_review", "published", "not_approved", "limited"]);
export const isDeliveredOrLater = (publication: string | null | undefined) => !!publication && DELIVERED_OR_LATER.has(publication);
export const publicationLabel = (k: string) => PUBLICATION.find((p) => p.key === k)?.label ?? k;

// The same rule as is_official_talk_url in the database (migration 0037). m.youtube.com is what a phone copies.
export const OFFICIAL_URL = /^https:\/\/((www\.|m\.)?youtube\.com\/(watch\?v=|shorts\/)[A-Za-z0-9_-]{6,}|(www\.)?youtu\.be\/[A-Za-z0-9_-]{6,}|(www\.)?ted\.com\/talks\/[A-Za-z0-9_-]+)/i;
export const isOfficialUrl = (u: string | null | undefined) => !!u && OFFICIAL_URL.test(u.trim());
/** The link as it is stored: no spaces around it, and a phone link turned into the one that opens well everywhere. */
export const normalizeOfficialUrl = (u: string) => u.trim().replace(/^https:\/\/m\.youtube\.com\//i, "https://www.youtube.com/");
export const OFFICIAL_LINK_HINT = "Accepted links start with https:// and go to youtube.com/watch, youtube.com/shorts, youtu.be or ted.com/talks.";
export const OFFICIAL_LINK_ERROR = `That link cannot be used. ${OFFICIAL_LINK_HINT}`;

// The one source for "the official video": a talk recorded as published, with a link that passes the official check.
// Anything else in published_url (an old stats address, a link logged before release) is not shown as the video.
export const officialVideoUrl = (talk: { publication?: string | null; published_url?: string | null } | null | undefined): string | null =>
  talk?.publication === "published" && isOfficialUrl(talk.published_url) ? talk.published_url!.trim() : null;

// --- Compliance (9.1 principle 1) ---------------------------------------------------------------
export interface ComplianceFlag { rule: string; quote: string; why: string; fix: string; blocking: boolean }
// P2-L3: "mirror" blocks only when it is about copying the video, and "upload" only when the speaker is the one
// uploading the talk ("I will upload my talk to my channel"), so "look in the mirror" and "TEDxBoston will upload the
// talk" pass. "re-upload" and "download the talk" always block.
const VIDEO_WORD = "(?:full |whole |official |entire )?(?:talk|video|recording)";
const SELF = "(?:I|we)(?:'ll|'d|'ve|'m| will| would| am| are| may| can| could| might| have| plan to| want to| am going to| are going to| intend to)?(?: also| then| just| even| still| soon)? (?:going to |plan to |want to |to )?";
const NO_REUPLOAD = new RegExp([
  "\\bre-?upload(?:s|ed|ing)?\\b",
  `\\b${SELF}upload(?:ed|ing)? (?:the|my|our|this|that|a copy of the|a copy of my) ${VIDEO_WORD}`,
  `(?:^|[.!?:]\\s+|\\n)upload (?:the|my|your|our|this) ${VIDEO_WORD}`,
  `\\bdownload (?:the|my) ${VIDEO_WORD}`,
  "\\bpost the (?:full )?video (?:to|on) my",
  `\\bmirror(?:s|ed|ing)? (?:the|my|our|this|that|a copy of the) ${VIDEO_WORD}`,
  `\\b(?:video|talk) mirror\\b`,
  "\\bmirror(?:s|ed|ing)? (?:site|copy|copies)\\b",
].join("|"), "i");

const RULES: { rule: string; re: RegExp; why: string; fix: string; blocking: boolean }[] = [
  // The banned phrase is written as a pattern so this file passes the same lint it enforces.
  { rule: "say TEDx, not TED", re: /\bmy TED\s+talk\b|\bTED\s+talk\b(?! *s? *(?:I|we) (?:watched|saw))/i, why: "A TEDx talk is a TEDx talk; calling it the other thing breaks TED's rules and misleads search.", fix: "Say \"my TEDx talk\" or \"my talk at <event>, an independently organized TEDx event\".", blocking: true },
  { rule: "no TED speaker", re: /\bTED speaker\b|\bspoke at TED\b(?!x)/i, why: "Implies a TED main-stage talk.", fix: "\"TEDx speaker\" or \"spoke at <event>, an independently organized TEDx event\".", blocking: true },
  { rule: "no endorsement", re: /\bTED[- ]?(approved|endorsed|official|certified|selected)\b|\bofficial TED\b|\bendorsed by TED\b/i, why: "TED does not endorse speakers or ideas; implying it is prohibited.", fix: "Remove the endorsement words.", blocking: true },
  { rule: "no logo", re: /\b(TED|TEDx) logo\b|\blogo of TED\b/i, why: "The TED and generic TEDx logos may not be used by speakers.", fix: "Use the official link and the event's name in text.", blocking: true },
  { rule: "no re-upload", re: NO_REUPLOAD, why: "Only the official upload may exist; re-uploads are removed and can cost the talk its place.", fix: "Share the official link; a clip of up to 60 seconds tagged to the TEDx account is the most you may cut.", blocking: true },
  { rule: "clip length", re: /\b(6[1-9]|[7-9]\d|[1-9]\d{2,})[- ]second clip\b|\b([2-9]|\d{2,}|two|three|four|five|six|seven|eight|nine|ten)[- ]minute clip\b/i, why: "Clips for non-commercial social use are capped at 60 seconds.", fix: "Keep every clip under 60 seconds.", blocking: false },
  { rule: "no guarantee", re: new RegExp(["\\bguarante\\w*", "\\bget\\s+selected\\b", "\\bgo viral\\b", "\\bmillions of views\\b"].join("|"), "i"), why: "Honest numbers over hype.", fix: "Name what the reader will get from watching, not a view count.", blocking: false },
];
export function complianceFlags(text: string, opts: { requirePhrase?: boolean } = {}): ComplianceFlag[] {
  const out: ComplianceFlag[] = [];
  for (const r of RULES) { const m = text.match(r.re); if (m) out.push({ rule: r.rule, quote: m[0], why: r.why, fix: r.fix, blocking: r.blocking }); }
  if (opts.requirePhrase && /\bTEDx/i.test(text) && !/independently organi[sz]ed TEDx event/i.test(text)) out.push({ rule: "say how it was organized", quote: "", why: "Every public mention of the event names it as independently organized.", fix: "Add \"an independently organized TEDx event\" the first time the event is named.", blocking: false });
  return out;
}

// --- Launch plan (F4.3) ---------------------------------------------------------------------------
export type Phase = "pre" | "launch" | "first_48h" | "weeks_1_8" | "ongoing";
// id: given by the database when the plan is saved (save_launch_plan). The checklist marks an item done and saves its
// wording by id, never by position, so the two cannot overwrite each other (ASTRA-35).
export interface PlanItem { id?: string; when: string; text: string; phase: Phase; done?: boolean }
export const PHASE_LABEL: Record<Phase, string> = { pre: "Before the link", launch: "Launch day", first_48h: "First 48 hours", weeks_1_8: "Weeks 1 to 8", ongoing: "Ongoing" };

// The standard plan from TED's own playbook (9.1 principle 3): relative until the link is confirmed. No credits.
export const STANDARD_PLAN: PlanItem[] = [
  { when: "launch day - 14", text: "Write the launch team list: 20 to 50 people who will watch, like and comment on day one. Ask each one personally.", phase: "pre" },
  { when: "launch day - 10", text: "Build the lists: email list, LinkedIn connections who care about the idea, partners, local press, communities on the topic.", phase: "pre" },
  { when: "launch day - 7", text: "Send the upload pack (titles, description, bio, tags) to the organizer if you have not already.", phase: "pre" },
  { when: "launch day - 3", text: "Draft the personal email, the LinkedIn post and the newsletter block from the copy kit; add the link the moment it exists.", phase: "pre" },
  { when: "launch day", text: "Launch on a Monday or Tuesday: post on LinkedIn by 09:00 your time with the idea first and the link in the post, then email the launch team.", phase: "launch" },
  { when: "launch day", text: "Send the personal email to your network with three asks: watch, like or comment, forward to one person who needs it.", phase: "launch" },
  { when: "launch day + 1", text: "Reply to every comment, in your own words. Add the signature line to your email.", phase: "first_48h" },
  { when: "launch day + 2", text: "Post the second angle (angle 1 from the ten) and send the newsletter block.", phase: "first_48h" },
  { when: "launch day + 7", text: "Week 1: post angle 2; send the three outreach notes to topic writers or communities.", phase: "weeks_1_8" },
  { when: "launch day + 14", text: "Week 2: post angle 3; pitch an article on the idea (new writing, not the transcript) to one publication.", phase: "weeks_1_8" },
  { when: "launch day + 21", text: "Week 3: post angle 4; pitch two podcasts that link to the talk.", phase: "weeks_1_8" },
  { when: "launch day + 28", text: "Week 4: post angle 5; share in two communities where the idea is debated, as a member, not an advertiser.", phase: "weeks_1_8" },
  { when: "launch day + 42", text: "Week 6: post angle 6 and angle 7; a 60-second clip at most, tagged to the event's TEDx account.", phase: "weeks_1_8" },
  { when: "launch day + 56", text: "Week 8: post angle 8; update your website bio and LinkedIn About with the bio updater lines.", phase: "weeks_1_8" },
  { when: "launch day + 90", text: "Every month after: one new angle (9, then 10, then your own), and log any inquiry or booking the talk brought.", phase: "ongoing" },
];

export function nextMondayOrTuesday(from: Date): string {
  const d = new Date(Date.UTC(from.getUTCFullYear(), from.getUTCMonth(), from.getUTCDate()));
  while (d.getUTCDay() !== 1 && d.getUTCDay() !== 2) d.setUTCDate(d.getUTCDate() + 1);
  return d.toISOString().slice(0, 10);
}
const REL = /^launch day\s*(?:([+-])\s*(\d+))?$/i;
export function isRelative(when: string) { return REL.test(when.trim()); }
// A plan item's "when" is a calendar day ("2027-03-01"), a relative day ("launch day + 2"), or, when the model
// writes something else ("the week before"), plain words. Only a calendar day is formatted or counted as due.
const ISO_DAY = /^\d{4}-\d{2}-\d{2}$/;
export function isDatedWhen(when: string) { const w = String(when ?? "").trim(); return ISO_DAY.test(w) && !Number.isNaN(Date.parse(`${w}T00:00:00Z`)); }
/** The model's "when" in one of the two forms the plan understands, or its own words (40 characters at most). */
export function normalizeWhen(when: string): string {
  const w = String(when ?? "").trim();
  const iso = w.match(/\d{4}-\d{2}-\d{2}/);
  if (iso && isDatedWhen(iso[0])) return iso[0];
  const rel = w.match(/^(?:launch(?:\s*day)?|l|t)\s*(?:(\+|plus|-|\u2212|\u2013|minus)\s*(\d+))?(?:\s*days?)?$/i);
  if (rel) return rel[2] ? `launch day ${/^(\+|plus)$/i.test(rel[1]) ? "+" : "-"} ${rel[2]}` : "launch day";
  const around = w.match(/^(\d+)\s*days?\s*(before|after)\s*(?:the\s*)?launch(?:\s*day)?$/i);
  if (around) return `launch day ${around[2].toLowerCase() === "before" ? "-" : "+"} ${around[1]}`;
  return w.slice(0, 40);
}
/** How a plan item's day is shown: "Mon, Mar 1" for a calendar day, otherwise the words as they are. */
export function whenLabel(when: string): string {
  return isDatedWhen(when) ? new Date(`${when.trim()}T00:00:00Z`).toLocaleDateString("en-US", { weekday: "short", month: "short", day: "numeric", timeZone: "UTC" }) : String(when ?? "").trim();
}
export function datePlan(items: PlanItem[], launchIso: string): PlanItem[] {
  const base = new Date(launchIso + "T00:00:00Z");
  return items.map((it) => {
    const m = it.when.trim().match(REL);
    if (!m) return it;
    const d = new Date(base); if (m[1]) d.setUTCDate(d.getUTCDate() + (m[1] === "-" ? -1 : 1) * Number(m[2]));
    return { ...it, when: d.toISOString().slice(0, 10) };
  }).sort((a, b) => a.when.localeCompare(b.when));
}
// Dating a stored plan (Codex audit, finding 17): only the day of each item that still has a relative day, by item
// id, with the day it had when this was worked out. The database applies these to the plan as it is stored at that
// moment, so wording and ticks saved in another tab since the plan was read are not sent back and cannot be undone.
export interface PlanDateEdit { id: string; from: string; when: string }
export function planDateEdits(items: PlanItem[], launchIso: string): PlanDateEdit[] {
  return items.flatMap((it) => {
    const id = it.id;
    if (typeof id !== "string" || !id) return [];
    const [dated] = datePlan([it], launchIso);
    return dated.when === it.when ? [] : [{ id, from: it.when, when: dated.when }];
  });
}
export function planProgress(items: PlanItem[]) { const done = items.filter((i) => i.done).length; return { done, total: items.length, percent: items.length ? Math.round((done / items.length) * 100) : 0 }; }
export function dueNow(items: PlanItem[], todayIso: string) { return items.filter((i) => !i.done && isDatedWhen(i.when) && i.when.trim() <= todayIso); }

// --- Copy kit (F4.4) and upload pack (F4.2) --------------------------------------------------------
// applied_url: the official link that insertLink last put into the copy. A corrected link replaces exactly this one.
export interface CopyKit { applied_url?: string; personal_email?: string; linkedin_post?: string; newsletter_block?: string; email_signature_line?: string; ten_second_angles?: string[]; blogger_outreach?: string[]; bio_line?: string; bio_updates?: { linkedin_about?: string; website_bio?: string; signature_line?: string } }
export const KIT_BLOCKS: { key: keyof CopyKit; label: string; hint: string }[] = [
  { key: "personal_email", label: "Personal email to your network", hint: "120 to 180 words, three asks: watch, like or comment, forward to one person." },
  { key: "linkedin_post", label: "LinkedIn post", hint: "Idea first, one story line, the link in the post. No hashtag stuffing." },
  { key: "newsletter_block", label: "Newsletter block", hint: "About 80 words." },
  { key: "email_signature_line", label: "Email signature line", hint: "One line with the official link." },
  { key: "ten_second_angles", label: "Ten second-angle posts", hint: "One line each, for the next eight weeks." },
  { key: "blogger_outreach", label: "Outreach notes", hint: "Three short notes to topic writers or communities." },
  { key: "bio_line", label: "Bio line", hint: "\"spoke at <event>, an independently organized TEDx event\"." },
];
/** True when the kit holds any written block (the bio updater's lines and the applied link do not count). */
export function hasKitCopy(kit: CopyKit | null | undefined): boolean {
  return !!kit && KIT_BLOCKS.some((b) => { const v = kit[b.key]; return Array.isArray(v) ? v.length > 0 : typeof v === "string" && v.trim() !== ""; });
}
const escapeRe = (s: string) => s.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
// Puts the official link into the copy. When the link is corrected (ASTRA-34), the link put in before (kept in
// applied_url, or given as `previous` for a kit saved before applied_url existed) is replaced everywhere it stands,
// so the old and the new link never sit side by side. Any other link the member wrote is left alone. Running it
// again with the same link changes nothing.
export function insertLink(kit: CopyKit, url: string, previous?: string | null): CopyKit {
  const link = url.trim();
  const olds = Array.from(new Set([kit.applied_url, previous].map((u) => (u ?? "").trim()).filter((u) => u && u !== link)));
  // An old link is matched whole: ".../abc" is not touched inside ".../abcdef".
  const swap = (t: string) => {
    let out = t;
    for (const old of olds) out = out.replace(new RegExp(`${escapeRe(old)}(?![A-Za-z0-9_-])`, "g"), link);
    // Where both links stood next to each other, one is left.
    return olds.length ? out.replace(new RegExp(`${escapeRe(link)}(?:\\s+${escapeRe(link)})+`, "g"), link) : out;
  };
  const swapAny = <T,>(v: T): T => (typeof v === "string" ? swap(v) : Array.isArray(v) ? v.map((x) => (typeof x === "string" ? swap(x) : x)) : v) as T;
  const k: CopyKit = { ...kit };
  for (const b of KIT_BLOCKS) if (k[b.key] !== undefined) (k as Record<string, unknown>)[b.key] = swapAny(k[b.key]);
  if (k.bio_updates) k.bio_updates = Object.fromEntries(Object.entries(k.bio_updates).map(([key, v]) => [key, swapAny(v)]));
  const put = (t?: string) => (t === undefined ? t : /\[link\]|\{\{\s*link\s*\}\}|<link>/i.test(t) ? t.replace(/\[link\]|\{\{\s*link\s*\}\}|<link>/gi, link) : t.includes(link) ? t : `${t.trimEnd()}\n${link}`);
  return { ...k, applied_url: link, personal_email: put(k.personal_email), linkedin_post: put(k.linkedin_post), newsletter_block: put(k.newsletter_block), email_signature_line: k.email_signature_line ? (k.email_signature_line.includes(link) ? k.email_signature_line : `${k.email_signature_line.replace(/\s*(\[link\]|\{\{\s*link\s*\}\}|<link>)\s*/gi, " ").trim()} ${link}`) : k.email_signature_line };
}
export function kitText(kit: CopyKit) {
  return KIT_BLOCKS.map((b) => { const v = kit[b.key]; const text = Array.isArray(v) ? v.map((x, i) => `${i + 1}. ${x}`).join("\n") : typeof v === "string" ? v : ""; return text ? `${b.label.toUpperCase()}\n${text}` : ""; }).filter(Boolean).join("\n\n");
}
export const bioLine = (eventName: string, year: number | string) => `Spoke at ${eventName} ${year}, an independently organized TEDx event.`;

export interface UploadPack { titles?: string[]; description?: string; bio?: string; tags?: string[] }
export const sentences = (t: string) => (t.match(/[^.!?]+[.!?]+/g) ?? (t.trim() ? [t] : [])).length;
export function uploadPackChecks(p: UploadPack, speakerName: string, eventName: string): string[] {
  const out: string[] = [];
  const titles = p.titles ?? [];
  if (titles.length !== 3) out.push(`${titles.length} title option${titles.length === 1 ? "" : "s"}; the organizer gets three to choose from.`);
  titles.forEach((t, i) => { if (t.length > 100) out.push(`Title ${i + 1} is ${t.length} characters; YouTube cuts at 100.`); if (speakerName && !t.toLowerCase().includes(speakerName.toLowerCase().split(" ")[0])) out.push(`Title ${i + 1} does not carry your name.`); if (eventName && !t.toLowerCase().includes(eventName.toLowerCase())) out.push(`Title ${i + 1} does not carry "${eventName}".`); });
  const ds = sentences(p.description ?? ""); if (ds < 2 || ds > 3) out.push(`Description has ${ds} sentence${ds === 1 ? "" : "s"}; two or three with a hook.`);
  const bs = sentences(p.bio ?? ""); if (bs < 4 || bs > 7) out.push(`Bio has ${bs} sentence${bs === 1 ? "" : "s"}; four to seven.`);
  if ((p.tags ?? []).length !== 5) out.push(`${(p.tags ?? []).length} tags; five.`);
  return out;
}
// A39 A2-M23: every text of a pack that the member may copy and send, in one list. The compliance check, the save and
// the generated-pack check all read this one list, so a text cannot be left out of one of them.
export function packTexts(p: UploadPack): string[] {
  return [...(p.titles ?? []), p.description ?? "", p.bio ?? "", ...(p.tags ?? [])].map((t) => String(t ?? ""));
}
/** The tags field is kept as typed; this is how it is read: split at commas, trimmed, empty entries dropped. */
export const parseTags = (raw: string): string[] => raw.split(",").map((t) => t.trim()).filter(Boolean);
/** The first blocking flag of a pack, with the tag it stands in when it is in one (a tag is checked on its own first). */
export function packBlock(p: UploadPack): { flag: ComplianceFlag; tag: string | null } | null {
  for (const tag of p.tags ?? []) { const f = complianceFlags(String(tag ?? "")).find((x) => x.blocking); if (f) return { flag: f, tag: String(tag) }; }
  const f = complianceFlags(packTexts(p).join("\n")).find((x) => x.blocking);
  return f ? { flag: f, tag: null } : null;
}
export function packBlockMessage(b: { flag: ComplianceFlag; tag: string | null }): string {
  return `${b.flag.rule}: "${b.flag.quote}"${b.tag ? ` in the tag "${b.tag}"` : ""}. ${b.flag.fix}`;
}
export function uploadPackText(p: UploadPack) {
  return [`TITLE OPTIONS\n${(p.titles ?? []).map((t, i) => `${i + 1}. ${t}`).join("\n")}`, `DESCRIPTION\n${p.description ?? ""}`, `BIO\n${p.bio ?? ""}`, `TAGS\n${(p.tags ?? []).join(", ")}`].join("\n\n");
}

// F4.12 Second-talk guard: TED discourages serial applicants and does not publish duplicate talks.
export const SECOND_TALK_GUARD = {
  title: "Thinking about a second talk?",
  body: "TED's guidance to organizers discourages speakers who collect stages, and a talk that repeats an idea already on the TEDx channel is not published. A second talk needs a second idea, one that is new, specific and yours. If you have one, the Idea Lab starts it from scratch; the first talk stays in your record and your bio.",
  cta: "Start a new idea",
};
