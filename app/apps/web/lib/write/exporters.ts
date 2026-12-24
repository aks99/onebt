import { readFile } from "node:fs/promises";
import { join } from "node:path";
import fontkit from "@pdf-lib/fontkit";
import { PDFDocument, rgb, type PDFFont, type PDFPage, type RGB } from "pdf-lib";
import { Document, HeadingLevel, Packer, Paragraph, TextRun } from "docx";
import type { PressKit } from "@/lib/amplify/phase2";
import type { ScriptDoc, OutlineDoc, ClaimRow } from "./rules";
import { CLAIM_STATUS_LABEL, formatClock, wordsIn } from "./rules";

// Exports (F2.11, F1.3.12): speaker script PDF in large type with section headers and cue marks, DOCX,
// plain text, the annotated fact-check PDF, the outline PDF, the press kit PDF, and the application record PDF and DOCX.
// Text only; nothing here embeds media.

// @pdf-lib/fontkit's Indic and Myanmar/Khmer shapers call a global regeneratorRuntime that Node does not provide, so shaping throws without it.
// This covers the one generator shape fontkit uses (yield by return, finish with stop) and never replaces a real runtime.
const runtime = globalThis as { regeneratorRuntime?: unknown };
runtime.regeneratorRuntime ??= {
  mark: <T,>(generator: T) => generator,
  wrap: (step: (context: { prev: number; next: number; done: boolean; stop(): void }) => unknown) => {
    const context = { prev: 0, next: 0, done: false, stop() { this.done = true; } };
    return { next: () => { const value = context.done ? undefined : step(context); return context.done ? { value: undefined, done: true } : { value, done: false }; } };
  },
};

// fontkit throws on a null mark anchor in some GPOS tables (Telugu and Gurmukhi) and on some partial Indic clusters.
// Retry without mark positioning, then glyph by glyph, rather than failing the export.
const positioning = [{ abvm: false }, { abvm: false, blwm: false, mark: false, mkmk: false, dist: false, kern: false, curs: false }];
const safeFontkit = {
  ...fontkit,
  create: (...args: Parameters<typeof fontkit.create>) => {
    const font = fontkit.create(...args);
    const layout = font.layout.bind(font);
    const attempt = (text: string, features: object | undefined, off: object) =>
      layout(text, (Array.isArray(features) ? { ...Object.fromEntries(features.map((tag) => [tag, true])), ...off } : { ...features, ...off }) as never);
    font.layout = ((text: string, features?: object) => {
      try { return layout(text, features as never); } catch (error) {
        for (const off of positioning) try { return attempt(text, features, off); } catch { /* try the next fallback */ }
        const parts = Array.from(text, (char) => { try { return layout(char); } catch { return attempt(char, features, positioning[1]); } });
        return { glyphs: parts.flatMap((part) => part.glyphs), positions: parts.flatMap((part) => part.positions) };
      }
    }) as typeof font.layout;
    return font;
  },
} as typeof fontkit;

const PAGE = { w: 595.28, h: 841.89, margin: 56 };   // A4 points
const FONT_FILES = {
  body: "DejaVuSans.ttf",
  bold: "DejaVuSans-Bold.ttf",
  // TrueType outlines allow fontkit to embed a portable subset of the CJK font.
  cjk: "NotoSansCJKjp-Regular.ttf",
  emoji: "NotoEmoji-Regular.ttf",
  arabic: "NotoSansArabic-Regular.ttf",
  bengali: "NotoSansBengali-Regular.ttf",
  devanagari: "NotoSansDevanagari-Regular.ttf",
  ethiopic: "NotoSansEthiopic-Regular.ttf",
  gujarati: "NotoSansGujarati-Regular.ttf",
  gurmukhi: "NotoSansGurmukhi-Regular.ttf",
  kannada: "NotoSansKannada-Regular.ttf",
  khmer: "NotoSansKhmer-Regular.ttf",
  lao: "NotoSansLao-Regular.ttf",
  malayalam: "NotoSansMalayalam-Regular.ttf",
  myanmar: "NotoSansMyanmar-Regular.ttf",
  oriya: "NotoSansOriya-Regular.ttf",
  sinhala: "NotoSansSinhala-Regular.ttf",
  tamil: "NotoSansTamil-Regular.ttf",
  telugu: "NotoSansTelugu-Regular.ttf",
  thai: "NotoSansThai-Regular.ttf",
} as const;
type FontName = keyof typeof FONT_FILES;
const fontBytes = new Map<FontName, Promise<Buffer>>();
const graphemes = new Intl.Segmenter(undefined, { granularity: "grapheme" });
const cjkText = /[\p{Script=Han}\p{Script=Hiragana}\p{Script=Katakana}\p{Script=Hangul}\p{Script=Bopomofo}\u3000-\u303F\uFF00-\uFFEF]/u;
// Script fonts are embedded only when the export contains their script. DejaVu covers Latin, Greek, Cyrillic, Armenian, Georgian and Hebrew.
// Arabic uses its own font for every Arabic-script grapheme so joined letters stay in one shaped run (DejaVu lacks Urdu heh goal and yeh barree).
const scriptFonts = ([
  ["devanagari", /\p{Script=Devanagari}/u], ["arabic", /\p{scx=Arabic}/u], ["bengali", /\p{Script=Bengali}/u], ["ethiopic", /\p{Script=Ethiopic}/u],
  ["gujarati", /\p{Script=Gujarati}/u], ["gurmukhi", /\p{Script=Gurmukhi}/u], ["kannada", /\p{Script=Kannada}/u], ["khmer", /\p{Script=Khmer}/u],
  ["lao", /\p{Script=Lao}/u], ["malayalam", /\p{Script=Malayalam}/u], ["myanmar", /\p{Script=Myanmar}/u], ["oriya", /\p{Script=Oriya}/u],
  ["sinhala", /\p{Script=Sinhala}/u], ["tamil", /\p{Script=Tamil}/u], ["telugu", /\p{Script=Telugu}/u], ["thai", /\p{Script=Thai}/u],
] as const satisfies readonly (readonly [FontName, RegExp])[]);
// Danda and Vedic marks belong to every Indic script at once. They take the font of the surrounding text, or Devanagari when alone.
const sharedIndic = /[\u0951\u0952\u0964\u0965]/u;
const indicFonts: readonly FontName[] = ["devanagari", "bengali", "gujarati", "gurmukhi", "kannada", "malayalam", "oriya", "tamil", "telugu"];
const rtlText = /[\p{scx=Arabic}\p{scx=Hebrew}]/u;
const emojiText = /[\p{Emoji_Presentation}\uFE0F\u20E3]/u;

function readFont(name: FontName) {
  let bytes = fontBytes.get(name);
  if (!bytes) {
    const file = FONT_FILES[name];
    bytes = readFile(join(process.cwd(), "lib/write/fonts", file)).catch((error) => {
      if (error.code !== "ENOENT") throw error;
      return readFile(join(process.cwd(), "apps/web/lib/write/fonts", file));
    });
    fontBytes.set(name, bytes);
  }
  return bytes;
}

type FontRun = { font: PDFFont; text: string; rtl?: boolean };
type FontGlyph = { run: FontRun; space: boolean };

function lineRuns(glyphs: FontGlyph[]) {
  const runs: FontRun[] = [];
  for (const { run } of glyphs) {
    const last = runs.at(-1);
    if (last?.font === run.font && last.rtl === run.rtl) last.text += run.text;
    else runs.push({ ...run });
  }
  return runs;
}

function wrapGlyphs(glyphs: FontGlyph[], size: number, maxWidth: number) {
  const lines: FontRun[][] = [];
  const fits = (start: number, end: number) =>
    lineRuns(glyphs.slice(start, end + 1)).reduce((width, run) => width + run.font.widthOfTextAtSize(run.text, size), 0) <= maxWidth;
  let start = 0;
  while (start < glyphs.length) {
    // Gallop then bisect for the last glyph that fits, so long sections are not re-measured glyph by glyph.
    let good = start;
    let bad = glyphs.length;
    for (let step = 8; good + step < glyphs.length; step *= 2) {
      if (fits(start, good + step)) good += step;
      else { bad = good + step; break; }
    }
    while (bad - good > 1) {
      const mid = (good + bad) >> 1;
      if (fits(start, mid)) good = mid; else bad = mid;
    }
    let end = good + 1;
    let runs: FontRun[];
    let lastSpace = -1;
    if (end < glyphs.length) for (let i = end; i > start; i--) if (glyphs[i].space) { lastSpace = i; break; }
    if (lastSpace > start) {
      runs = lineRuns(glyphs.slice(start, lastSpace));
      end = lastSpace + 1;
    } else runs = lineRuns(glyphs.slice(start, end));
    lines.push(runs);
    start = end;
  }
  return lines.length ? lines : [[]];
}

// Right-to-left paragraphs draw their runs in reverse order and flush right. fontkit already reverses the glyphs inside each right-to-left run.
function drawRuns(page: PDFPage, runs: FontRun[], y: number, size: number, color: RGB, rtl = false) {
  const width = runs.reduce((sum, run) => sum + run.font.widthOfTextAtSize(run.text, size), 0);
  let x = rtl ? PAGE.w - PAGE.margin - width : PAGE.margin;
  for (const { font, text, rtl: reversed } of rtl ? [...runs].reverse() : runs) {
    // fontkit reverses any Arabic-script run, so pre-reverse left-to-right ones (Arabic-Indic digits) to keep their order.
    page.drawText(!reversed && rtlText.test(text) ? Array.from(text).reverse().join("") : text, { x, y, size, font, color });
    x += font.widthOfTextAtSize(text, size);
  }
}

async function pdfFrom(blocks: { kind: "title" | "h" | "p" | "text" | "cue" | "small"; text: string }[], footer: string) {
  return (await renderPdf(blocks, footer)).bytes;
}
// scale: every type size and gap is multiplied by it (1 is the normal layout).
async function renderPdf(blocks: { kind: "title" | "h" | "p" | "text" | "cue" | "small"; text: string }[], footer: string, scale = 1) {
  const pdf = await PDFDocument.create();
  pdf.registerFontkit(safeFontkit);
  const fonts = new Map<FontName, { font: PDFFont; characters: Set<number> }>();
  const exportText = [footer, ...blocks.map((block) => block.text)];
  const needed: FontName[] = ["body", "bold"];
  if (exportText.some((text) => cjkText.test(text))) needed.push("cjk");
  if (exportText.some((text) => emojiText.test(text))) needed.push("emoji");
  for (const [name, test] of scriptFonts) if (exportText.some((text) => test.test(text))) needed.push(name);
  if (!needed.some((name) => indicFonts.includes(name)) && exportText.some((text) => sharedIndic.test(text))) needed.push("devanagari");
  await Promise.all(needed.map(async (name) => {
    const font = await pdf.embedFont(await readFont(name), { subset: true });
    fonts.set(name, { font, characters: new Set(font.getCharacterSet()) });
  }));
  // Simplified bidi: Arabic and Hebrew graphemes are right-to-left, digits and other letters left-to-right, and neutrals follow
  // their neighbours when both agree, else the paragraph. Mixed-direction lines beyond that are not fully reordered.
  const glyphsFor = (text: string, primary: "body" | "bold"): { glyphs: FontGlyph[]; rtl: boolean } => {
    const glyphs: FontGlyph[] = [];
    const kinds: ("R" | "L" | "D" | "N")[] = [];
    let lastScript: FontName | undefined;
    // A trailing joiner means the conjunct continues in the next grapheme (Sinhala, Indic), so keep them together.
    const segments = Array.from(graphemes.segment(text.replace(/[\t\p{Zs}]+/gu, " ").replace(/[\p{Cc}]/gu, "").trim()), ({ segment }) => segment)
      .reduce<string[]>((all, segment) => (all.length && /\u200D$/.test(all[all.length - 1]) && !emojiText.test(all[all.length - 1]) ? (all[all.length - 1] += segment, all) : (all.push(segment), all)), []);
    for (const segment of segments) {
      const emoji = emojiText.test(segment);
      // Keep emoji sequences intact for shaping. Ignore joiners and presentation selectors when checking coverage.
      const codePoints = Array.from(segment.replace(/[\u200C\u200D\uFE0E\uFE0F]/g, ""), (char) => char.codePointAt(0)!);
      const scripts = sharedIndic.test(segment) && !scriptFonts.some(([, test]) => test.test(segment))
        ? (lastScript ? [lastScript] : [])
        : scriptFonts.filter(([name, test]) => fonts.has(name) && test.test(segment)).map(([name]) => name as FontName);
      if (scripts.length && !sharedIndic.test(segment)) lastScript = scripts[0];
      const candidates: FontName[] = emoji ? ["emoji", primary, "cjk"] : [...scripts, primary, "cjk", "emoji", ...scriptFonts.map(([name]) => name)];
      const match = candidates.map((name) => fonts.get(name)).find((face) => face && codePoints.every((point) => face.characters.has(point)));
      const run = match
        ? { font: match.font, text: segment }
        : { font: fonts.get(primary)!.font, text: "�" };
      glyphs.push({ run, space: segment === " " });
      kinds.push(/^\p{Nd}/u.test(segment) ? "D" : rtlText.test(segment) ? "R" : /\p{L}/u.test(segment) && !emoji ? "L" : "N");
    }
    const rtl = (kinds.find((kind) => kind === "R" || kind === "L") ?? "L") === "R";
    const strong = (index: number, step: number) => { for (let i = index + step; i >= 0 && i < kinds.length; i += step) if (kinds[i] !== "N") return i; };
    const side = (index?: number) => index === undefined ? undefined : kinds[index] === "R";
    glyphs.forEach((glyph, index) => {
      const before = strong(index, -1);
      const after = strong(index, 1);
      const agree = side(before) !== undefined && side(before) === side(after);
      glyph.run = { ...glyph.run, rtl: kinds[index] === "N" ? (agree ? side(before) : rtl) : kinds[index] === "R" };
      // A space between two words in the same font joins them into one shaped run, which also keeps right-to-left word order.
      if (glyph.space && agree && glyphs[before!].run.font === glyphs[after!].run.font && glyphs[before!].run.rtl === glyph.run.rtl) {
        const face = [...fonts.values()].find((entry) => entry.font === glyphs[before!].run.font);
        if (face?.characters.has(32)) glyph.run.font = face.font;
      }
    });
    return { glyphs, rtl };
  };
  let page = pdf.addPage([PAGE.w, PAGE.h]); let y = PAGE.h - PAGE.margin;
  const maxW = PAGE.w - PAGE.margin * 2;
  const newPage = () => { page = pdf.addPage([PAGE.w, PAGE.h]); y = PAGE.h - PAGE.margin; };
  for (const b of blocks) {
    const size = (b.kind === "title" ? 22 : b.kind === "h" ? 15 : b.kind === "small" ? 9 : b.kind === "text" ? 11 : b.kind === "cue" ? 12 : 16) * scale;   // large type for the speaker script
    const primary = b.kind === "title" || b.kind === "h" ? "bold" : "body";
    const lead = size * 1.45;
    const color = b.kind === "cue" || b.kind === "small" ? rgb(0.42, 0.4, 0.38) : rgb(0.1, 0.1, 0.12);
    if (b.kind === "h") y -= 10 * scale;
    for (const paragraph of b.text.split(/\r\n?|\n|[\u2028\u2029]/)) {
      const { glyphs, rtl } = glyphsFor(paragraph, primary);
      for (const line of wrapGlyphs(glyphs, size, maxW)) {
        if (y < PAGE.margin + lead) newPage();
        drawRuns(page, line, y, size, color, rtl);
        y -= lead;
      }
    }
    y -= size * 0.5;
  }
  const footerGlyphs = glyphsFor(footer, "body");
  const footerRuns = lineRuns(footerGlyphs.glyphs);
  for (const p of pdf.getPages()) drawRuns(p, footerRuns, 28, 8, rgb(0.5, 0.5, 0.5), footerGlyphs.rtl);
  return { bytes: Buffer.from(await pdf.save()), pages: pdf.getPageCount() };
}

type Block = Parameters<typeof pdfFrom>[0][number];

// The script PDF as blocks. meta.wpm is the pace Script Studio shows (effectiveWpm: measured, else target), so the
// word count line and every cue time match the editor.
export function scriptPdfBlocks(title: string, doc: ScriptDoc, meta: { slotMinutes: number; wpm: number; version: number; locked: boolean }): Block[] {
  const seconds = (text: string) => Math.round((wordsIn(text) / meta.wpm) * 60);
  const blocks: Block[] = [{ kind: "title", text: title }, { kind: "small", text: `Version ${meta.version}${meta.locked ? ", locked" : ""} · ${meta.slotMinutes}-minute slot · ${wordsIn(doc.sections.map((s) => s.text).join(" "))} words at ${meta.wpm} wpm` }];
  let t = 0;
  for (const s of doc.sections) {
    blocks.push({ kind: "h", text: `${s.title}` }, { kind: "cue", text: `cue ${formatClock(t)} · ${wordsIn(s.text)} words · about ${formatClock(seconds(s.text))}` });
    t += seconds(s.text);
    blocks.push({ kind: "p", text: s.text.trim() });
    if (s.ending_point) blocks.push({ kind: "cue", text: "ENDING POINT: you can stop here if you are running long." });
  }
  return blocks;
}
export async function scriptPdf(title: string, doc: ScriptDoc, meta: { slotMinutes: number; wpm: number; version: number; locked: boolean }, footer: string) {
  return pdfFrom(scriptPdfBlocks(title, doc, meta), footer);
}

export async function outlinePdf(title: string, outline: OutlineDoc, footer: string) {
  const blocks: Parameters<typeof pdfFrom>[0] = [{ kind: "title", text: `${title}: outline` }];
  for (const s of outline.sections) {
    blocks.push({ kind: "h", text: `${s.kind.toUpperCase()} · ${s.purpose}` }, { kind: "cue", text: `${formatClock(s.target_seconds)} · about ${s.target_words} words${s.ending_point ? " · ending point" : ""}` });
    for (const p of s.talking_points) blocks.push({ kind: "p", text: `${p.kind === "to_find" ? "[to find] " : p.kind === "story" ? `[story, ${p.consent.replace(/_/g, " ")}] ` : ""}${p.text}` });
  }
  return pdfFrom(blocks, footer);
}

// The fact-check sheet as blocks: every claim the count names is in the document. A claim whose section is not in
// this version (or that has none) is listed under "Other", as in the text export.
export function factcheckBlocks(title: string, doc: ScriptDoc, claims: ClaimRow[]): Block[] {
  const blocks: Block[] = [{ kind: "title", text: `${title}: fact-check sheet` }, { kind: "small", text: `${claims.length} checkable claims. Fact-checking takes 2 to 12 hours; start early. "Cure" and "heal" must become "reduce the risk of".` }];
  const list = (heading: string, mine: ClaimRow[]) => {
    if (!mine.length) return;
    blocks.push({ kind: "h", text: heading });
    for (const c of mine) blocks.push({ kind: "p", text: `${c.text}` }, { kind: "cue", text: `${CLAIM_STATUS_LABEL[c.status] ?? c.status}${c.risk ? ` · ${c.risk} risk` : ""}${c.r5_flag ? " · R5 health wording" : ""}${c.overclaim_flag ? " · overclaim word" : ""}${c.source_url ? ` · ${c.source_url}` : ""}${c.note ? ` · ${c.note}` : ""}` });
  };
  // Each claim is listed once, under the first section that carries its id.
  const placed = new Set<ClaimRow>();
  for (const s of doc.sections) {
    const mine = claims.filter((c) => c.section_id === s.id && !placed.has(c));
    mine.forEach((c) => placed.add(c));
    list(s.title, mine);
  }
  list("Other", claims.filter((c) => !placed.has(c)));
  return blocks;
}
export async function factcheckPdf(title: string, doc: ScriptDoc, claims: ClaimRow[], footer: string) {
  return pdfFrom(factcheckBlocks(title, doc, claims), footer);
}

export async function scriptDocx(title: string, doc: ScriptDoc, meta: { version: number; locked: boolean }) {
  const children: Paragraph[] = [new Paragraph({ text: title, heading: HeadingLevel.TITLE }), new Paragraph({ children: [new TextRun({ text: `Version ${meta.version}${meta.locked ? ", locked" : ""}`, color: "6B6560", size: 20 })] })];
  for (const s of doc.sections) {
    children.push(new Paragraph({ text: s.title, heading: HeadingLevel.HEADING_1 }));
    for (const para of s.text.trim().split(/\n{2,}/)) children.push(new Paragraph({ children: [new TextRun({ text: para.trim(), size: 28 })], spacing: { after: 240 } }));
    if (s.ending_point) children.push(new Paragraph({ children: [new TextRun({ text: "ENDING POINT: you can stop here if you are running long.", italics: true, color: "6B6560" })] }));
  }
  return Buffer.from(await Packer.toBuffer(new Document({ sections: [{ children }] })));
}

// compact: for a record meant to be one page (the Speaker One-Sheet). The body is set at reading size (11 pt) instead
// of the large speaker type. When that runs a little over one page, the type steps down, no further than about 8 pt,
// until the record fits. A record too long to fit that way keeps the reading size and runs on to more pages.
const COMPACT_SCALES = [0.92, 0.84, 0.76];
export async function recordPdf(title: string, lines: { label: string; text: string }[], footer: string, opts: { compact?: boolean } = {}) {
  const blocks: Parameters<typeof pdfFrom>[0] = [{ kind: "title", text: title }];
  for (const l of lines) blocks.push({ kind: "h", text: l.label }, { kind: opts.compact ? "text" : "p", text: l.text });
  const normal = await renderPdf(blocks, footer);
  // The smallest size holds about 1.7 times as much as the normal one: only a two-page record can come down to one.
  if (!opts.compact || normal.pages !== 2) return normal.bytes;
  for (const scale of COMPACT_SCALES) {
    const smaller = await renderPdf(blocks, footer, scale);
    if (smaller.pages === 1) return smaller.bytes;
  }
  return normal.bytes;
}
export async function pressKitPdf(c: PressKit) {
  const parts: [string, string | undefined][] = [["One sentence idea", c.one_sentence_idea], ["Bio", c.bio], ["Abstract", c.abstract], ["Pull quotes", c.pull_quotes.join("\n")],
    ["Official video", c.official_video_url], ["Speaking topics", c.speaking_topics.join(", ")], ["Prior stages", c.prior_stages.join(", ")], ["Contact", c.contact_email],
    ["Event", `${c.event_name ? `${c.event_name} - ` : ""}independently organized TEDx event`]];
  const blocks: Parameters<typeof pdfFrom>[0] = [{ kind: "title", text: "Press Kit" }, { kind: "text", text: c.speaker_name ?? "" }];
  for (const [label, text] of parts) blocks.push({ kind: "h", text: label }, { kind: "text", text: text ?? "" });
  return pdfFrom(blocks, "");
}
export async function recordDocx(title: string, lines: { label: string; text: string }[]) {
  const children: Paragraph[] = [new Paragraph({ text: title, heading: HeadingLevel.TITLE })];
  for (const l of lines) { children.push(new Paragraph({ text: l.label, heading: HeadingLevel.HEADING_2 })); for (const para of l.text.split(/\n{2,}/)) children.push(new Paragraph({ children: [new TextRun({ text: para.trim(), size: 24 })], spacing: { after: 200 } })); }
  return Buffer.from(await Packer.toBuffer(new Document({ sections: [{ children }] })));
}
