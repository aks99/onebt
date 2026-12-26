import { readdirSync, readFileSync } from "node:fs";
import { decodePDFRawStream, PDFDict, PDFDocument, PDFName, PDFRawStream } from "pdf-lib";
import { describe, expect, it } from "vitest";
import { icsCalendar } from "@/lib/catalogue/ics";
import { factcheckPdf, outlinePdf, pressKitPdf, recordPdf, scriptPdf } from "@/lib/write/exporters";
import type { ClaimRow, OutlineDoc, ScriptDoc } from "@/lib/write/rules";

const unicode = "“Today’s idea” \u2014 東京 中文 한글 🚀 👍🏽";
const footer = "One Big Talk · 東京 🚀";
const doc: ScriptDoc = {
  sections: [{
    id: "hook", kind: "hook", title: unicode, text: unicode,
    target_seconds: 40, ending_point: false, covered_point_ids: [], uncovered: [],
  }],
};
const outline: OutlineDoc = {
  sections: [{
    id: "hook", kind: "hook", purpose: unicode, target_seconds: 40, target_words: 80,
    ending_point: false, story_slot: false,
    talking_points: [{ id: "p1", kind: "example", text: unicode, source: "brief", consent: "not_a_story" }],
  }],
};
const claim: ClaimRow = {
  section_id: "hook", text: unicode, status: "needs_source", claim_type: null, risk: null, source_url: null,
  r5_flag: false, overclaim_flag: false, note: unicode,
};

describe("BUG-16: Unicode PDF exports", () => {
  it.each([
    ["script", () => scriptPdf(unicode, doc, { slotMinutes: 5, wpm: 150, version: 2, locked: false }, footer)],
    ["outline", () => outlinePdf(unicode, outline, footer)],
    ["fact-check", () => factcheckPdf(unicode, doc, [claim], footer)],
    ["application", () => recordPdf(unicode, [{ label: "Opening", text: unicode + " " + String.fromCodePoint(0x10ffff) }], footer)],
    ["press kit", () => pressKitPdf({ one_sentence_idea: unicode, bio: unicode, abstract: "", pull_quotes: [unicode], official_video_url: "", speaking_topics: [], prior_stages: [], contact_email: "a@example.com" })],
  ] as const)("%s embeds Unicode text in readable, loadable pages", async (_name, render) => {
    const pdf = await PDFDocument.load(await render());
    expect(pdf.getPageCount()).toBeGreaterThan(0);
    const mappings: string[] = [];
    for (const [, object] of pdf.context.enumerateIndirectObjects()) {
      if (!(object instanceof PDFDict)) continue;
      const cmap = object.lookup(PDFName.of("ToUnicode"));
      if (cmap instanceof PDFRawStream) mappings.push(Buffer.from(decodePDFRawStream(cmap).decode()).toString("ascii"));
    }
    const unicodeMap = mappings.join("\n");
    // Check output glyph mappings, so dropping unsupported text cannot make these assertions pass.
    for (const code of ["201C", "2019", "2014", "6771", "4E2D", "D55C", "D83DDE80", "D83DDC4D"])
      expect(unicodeMap).toMatch(new RegExp(`<\\w+> <[^>]*${code}[^>]*>`, "i"));
    if (_name === "application") expect(unicodeMap).toMatch(/<\w+> <FFFD>/i);
  });

  const scripts: Record<string, { text: string; font: string }> = {
    Devanagari: { text: "क्षत्रिय स्वास्थ्य हिन्दी में प्रस्तुति। श्री ज्ञान ॥ द्वारा क्‍ त‌र", font: "Devanagari" },
    Bengali: { text: "বাংলা ভাষায় বক্তৃতা ক্ষমতা। ৩০ জন", font: "Bengali" },
    Thai: { text: "ภาษาไทย การพูดในที่สาธารณะ น้ำ ผู้ใหญ่ 30 บาท", font: "Thai" },
    Tamil: { text: "தமிழ் மொழியில் உரை ஸ்ரீ", font: "Tamil" },
    Telugu: { text: "తెలుగు భాషలో ప్రసంగం క్ష", font: "Telugu" },
    Gujarati: { text: "ગુજરાતી ભાષામાં ભાષણ ક્ષ", font: "Gujarati" },
    Gurmukhi: { text: "ਪੰਜਾਬੀ ਵਿੱਚ ਭਾਸ਼ਣ", font: "Gurmukhi" },
    Kannada: { text: "ಕನ್ನಡ ಭಾಷಣ ಕ್ಷ ಪ್ರಸ್ತುತಿ", font: "Kannada" },
    Malayalam: { text: "മലയാളം പ്രസംഗം ക്ഷ ന്റെ", font: "Malayalam" },
    Oriya: { text: "ଓଡ଼ିଆ ଭାଷଣ କ୍ଷ", font: "Oriya" },
    Sinhala: { text: "සිංහල කථාව ක්‍ෂ ශ්‍රී", font: "Sinhala" },
    Khmer: { text: "ភាសាខ្មែរ ការនិយាយ ក្រុង", font: "Khmer" },
    Lao: { text: "ພາສາລາວ ການເວົ້າ", font: "Lao" },
    Myanmar: { text: "မြန်မာဘာသာ စကားပြော ကျွန်ုပ်", font: "Myanmar" },
    Ethiopic: { text: "አማርኛ ንግግር ግዕዝ", font: "Ethiopic" },
    Arabic: { text: "مرحبا بالعالم ١٢٣ كتاب", font: "Arabic" },
    Persian: { text: "فارسی می‌خواهم چای گچ ژ", font: "Arabic" },
    Urdu: { text: "اردو ٹھیک ہے بڑی ڑ ںھ ے ۓ", font: "Arabic" },
    Hebrew: { text: "שלום עולם בְּרֵאשִׁית", font: "" },
    Cyrillic: { text: "Привет мир Ёё", font: "" },
    Greek: { text: "Γειά σου κόσμε ΐ ὐ ᾳ", font: "" },
    Armenian: { text: "Բարեւ Հայաստան", font: "" },
    Georgian: { text: "გამარჯობა ქართული", font: "" },
  };
  const renderers = (text: string) => ({
    script: () => scriptPdf(text, { sections: [{ ...doc.sections[0], title: text, text }] }, { slotMinutes: 5, wpm: 150, version: 2, locked: false }, footer),
    outline: () => outlinePdf(text, { sections: [{ ...outline.sections[0], purpose: text, talking_points: [{ ...outline.sections[0].talking_points[0], text }] }] }, footer),
    "fact-check": () => factcheckPdf(text, { sections: [{ ...doc.sections[0], title: text, text }] }, [{ ...claim, text, note: text }], footer),
    application: () => recordPdf(text, [{ label: "Opening", text }], footer),
  });
  const scriptFontNames = (fonts: string[]) => [...new Set(fonts.flatMap((base) => /NotoSans(?!CJK)(\w+?)-Regular/.exec(base)?.[1] ?? []))];
  const inspect = async (bytes: Uint8Array) => {
    const pdf = await PDFDocument.load(bytes);
    const mappings: string[] = [];
    const fonts: string[] = [];
    for (const [, object] of pdf.context.enumerateIndirectObjects()) {
      if (!(object instanceof PDFDict)) continue;
      const cmap = object.lookup(PDFName.of("ToUnicode"));
      if (cmap instanceof PDFRawStream) mappings.push(Buffer.from(decodePDFRawStream(cmap).decode()).toString("ascii"));
      const base = object.lookup(PDFName.of("BaseFont"));
      if (base) fonts.push(String(base));
    }
    // Each CMap entry is <glyph> <UTF-16 code units>; a ligature or conjunct glyph lists several code points.
    const mapped = new Set<number>();
    let replacement = false;
    for (const [, hex] of mappings.join("\n").matchAll(/<[0-9A-F]+>\s+<([0-9A-F]+)>/gi)) {
      const units = hex.match(/.{4}/g)!.map((unit) => parseInt(unit, 16));
      for (const point of String.fromCharCode(...units)) {
        mapped.add(point.codePointAt(0)!);
        if (point === "\uFFFD") replacement = true;
      }
    }
    return { pdf, mapped, replacement, fonts };
  };

  describe.each(Object.entries(scripts))("%s", (name, { text, font }) => {
    // Noto Arabic draws these letters as a base glyph plus a dots glyph, and fontkit maps only the base in the CMap, so they are drawn but not mapped.
    const decomposed = "ژںۓ";
    it.each(["script", "outline", "fact-check", "application"] as const)("%s keeps every letter without replacement glyphs", async (exporter) => {
      const { pdf, mapped, replacement, fonts } = await inspect(await renderers(text)[exporter]());
      expect(pdf.getPageCount()).toBeGreaterThan(0);
      expect(replacement).toBe(false);
      for (const letter of new Set(text.match(/[\p{L}\p{N}]/gu))) if (!decomposed.includes(letter)) expect(mapped.has(letter.codePointAt(0)!), `${name} ${letter}`).toBe(true);
      // Only the script's own font joins the DejaVu primary pair.
      expect(scriptFontNames(fonts)).toEqual(font ? [font] : []);
    });
  });

  it("keeps danda, joiners and Persian half-spaces out of replacement glyphs", async () => {
    const { mapped, replacement } = await inspect(await recordPdf("x", [{ label: "Opening", text: "हिन्दी । ॥ ক্ষ । क्‍ष می‌خواهم ‌ " }], footer));
    expect(replacement).toBe(false);
    for (const point of [0x964, 0x965]) expect(mapped.has(point), point.toString(16)).toBe(true);
  });

  it("mixes scripts, Latin and numbers in one line without replacement glyphs", async () => {
    const text = "TED 2027: हिन्दी, ภาษาไทย, বাংলা & Привет 東京 🚀 العالم (42) שלום!";
    for (const render of Object.values(renderers(text))) {
      const { mapped, replacement } = await inspect(await render());
      expect(replacement).toBe(false);
      for (const letter of new Set(text.match(/[\p{L}\p{N}]/gu))) expect(mapped.has(letter.codePointAt(0)!), letter).toBe(true);
    }
  });

  it("still renders unsupported scripts as replacement glyphs next to supported text", async () => {
    const tibetan = "བོད་སྐད ܐܬܘܪܝܐ हिन्दी " + String.fromCodePoint(0x10ffff);
    for (const render of Object.values(renderers(tibetan))) {
      const { mapped, replacement, fonts } = await inspect(await render());
      expect(replacement).toBe(true);
      expect(mapped.has(0x939)).toBe(true);
      expect(mapped.has(0xf40)).toBe(false);
      expect(scriptFontNames(fonts)).toEqual(["Devanagari"]);
    }
  });

  it("embeds script fonts only for the scripts present", async () => {
    const { fonts } = await inspect(await recordPdf("Plain Latin title", [{ label: "Opening", text: "Plain text, Привет, Γειά, שלום" }], "One Big Talk"));
    expect(fonts.filter((base) => /Noto/.test(base))).toEqual([]);
    expect(scriptFontNames((await inspect(await recordPdf("x", [{ label: "Opening", text: "हिन्दी । ภาษาไทย" }], "One Big Talk"))).fonts)).toEqual(["Devanagari", "Thai"]);
    expect(scriptFontNames((await inspect(await recordPdf("x", [{ label: "Opening", text: "Plain । text" }], "One Big Talk"))).fonts)).toEqual(["Devanagari"]);
  });

  it("exports ten thousand characters of shaped text quickly without losing any", async () => {
    for (const [sample, length] of [["ภาษาไทยการพูดในที่สาธารณะ", 10000], ["क्षत्रिय स्वास्थ्य हिन्दी में प्रस्तुति ", 10000]] as const) {
      const started = Date.now();
      const { pdf, mapped, replacement } = await inspect(await recordPdf("x", [{ label: "Opening", text: sample.repeat(Math.ceil(length / sample.length)) }], footer));
      expect(Date.now() - started).toBeLessThan(20000);
      expect(pdf.getPageCount()).toBeGreaterThan(3);
      expect(replacement).toBe(false);
      for (const letter of new Set(sample.match(/\p{L}/gu))) expect(mapped.has(letter.codePointAt(0)!), letter).toBe(true);
    }
  }, 60000);

  // The PDF subsetter stores glyph offsets halved. In a font with odd offsets every subset glyph is cut in the wrong
  // place and draws nothing, while its character map (checked above) still looks right.
  it("bundles only fonts whose glyphs start on even offsets", () => {
    const folder = new URL("../lib/write/fonts/", import.meta.url);
    const files = readdirSync(folder).filter((file) => file.endsWith(".ttf"));
    expect(files.length).toBeGreaterThan(15);
    for (const file of files) {
      const font = readFileSync(new URL(file, folder));
      const table = (tag: string) => {
        for (let at = 12; at < 12 + font.readUInt16BE(4) * 16; at += 16)
          if (font.toString("latin1", at, at + 4) === tag) return { start: font.readUInt32BE(at + 8), length: font.readUInt32BE(at + 12) };
        throw new Error(`${file}: no ${tag} table`);
      };
      if (font.readInt16BE(table("head").start + 50) === 0) continue;   // short offsets are even by definition
      const { start, length } = table("loca");
      let odd = 0;
      for (let at = start; at < start + length; at += 4) odd += font.readUInt32BE(at) % 2;
      expect(odd, file).toBe(0);
    }
  });

  it("wraps a long CJK section across pages", async () => {
    const pdf = await PDFDocument.load(await recordPdf("東京", [{ label: "Opening", text: "東京".repeat(700) }], footer));
    expect(pdf.getPageCount()).toBeGreaterThan(1);
  });
});

it("BUG-30 folds Unicode at UTF-8 code point boundaries and counts the continuation space", () => {
  const summary = "a".repeat(66) + "🚀" + "東京한글".repeat(42) + "👩🏽‍💻";
  const description = "Tokyo, 東京; 🚀\n" + "é".repeat(100);
  const calendar = icsCalendar([{ uid: "unicode", date: "2027-01-01", summary, description }], "東京 🚀".repeat(24));
  const utf8 = Buffer.from(calendar, "utf8").toString("utf8");
  const lines = utf8.split("\r\n");
  expect(lines).toContain("SUMMARY:" + "a".repeat(66));
  expect(lines).toContainEqual(expect.stringMatching(/^ 🚀/));
  expect(lines.every((line) => Buffer.byteLength(line, "utf8") <= 75)).toBe(true);
  const unfolded = utf8.replace(/\r\n /g, "");
  expect(unfolded).toContain(`SUMMARY:${summary}\r\n`);
  expect(unfolded).toContain(`DESCRIPTION:Tokyo\\, 東京\\; 🚀\\n${"é".repeat(100)}\r\n`);
  expect(unfolded).toContain(`X-WR-CALNAME:${"東京 🚀".repeat(24)}\r\n`);
  expect(unfolded).not.toContain("�");
});
