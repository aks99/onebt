import { describe, expect, it } from "vitest";
import { authorship, authorshipNote } from "@/lib/pipeline/rules";
import { countFor, overLimit, prefill, sourceFor, trimToLimit, type FormField, type PitchFields, type Source } from "@/lib/pipeline/formMapper";

// Astra Phase 2, Priority 3: the form-mapping collection. Ambiguous custom questions, speaking history, personal
// summaries, links, video requirements, biographies and word and character limits. Each row is a question an organizer
// really asks, under a key the app does not know (so the label decides), and the pack field that should feed it.

const f = (label: string, extra: Partial<FormField> = {}): FormField => ({ key: "q1", label, ...extra });
const words = (n: number) => Array.from({ length: n }, (_, i) => `w${i + 1}`).join(" ");

describe("speaking history is never mistaken for the talk idea", () => {
  it.each([
    "Speaking history", "Speaking experience", "Previous speaking engagements", "List your previous talks", "Past talks or presentations",
    "Have you spoken at a TEDx event before?", "Have you given a TED or TEDx talk before?", "Have you delivered this talk before?", "Where have you presented before?",
    "Tell us about your public speaking background", "Prior speaking", "Describe your experience as a speaker",
  ])("%s", (label) => { expect(sourceFor(f(label))).toBe("experience_summary"); });
});

describe("personal summaries and biographies feed the bio, not the idea", () => {
  it.each([
    "Personal summary", "Professional summary", "Tell us about yourself", "A short personal statement", "Biography", "Speaker biography", "Your bio", "Short professional bio",
  ])("%s", (label) => { expect(["bio_150", "bio_250"]).toContain(sourceFor(f(label))); });
  it("the short bio is used when the limit is short and the long one otherwise, by words or by characters", () => {
    const at = (limit_type: "words" | "chars" | null, limit: number | null) => sourceFor(f("Speaker bio", { limit_type, limit }));
    expect(at("words", 50)).toBe("bio_150");
    expect(at("words", 150)).toBe("bio_150");
    expect(at("words", 160)).toBe("bio_150");
    expect(at("words", 161)).toBe("bio_250");
    expect(at("words", 400)).toBe("bio_250");
    expect(at("chars", 500)).toBe("bio_150");
    expect(at("chars", 1000)).toBe("bio_150");
    expect(at("chars", 1001)).toBe("bio_250");
    expect(at(null, null)).toBe("bio_250");
  });
  it("the question about the person for this talk is Why you, even when it mentions a bio", () => {
    expect(sourceFor(f("Why are you the right person for this talk?"))).toBe("why_you");
    expect(sourceFor(f("What qualifies you to speak on this?"))).toBe("why_you");
  });
});

describe("links and videos", () => {
  it.each([
    ["Website", "links"], ["Your website or blog", "links"], ["LinkedIn profile", "links"], ["Social media handles", "links"], ["Links to your work", "links"], ["Link to a previous talk", "links"],
    ["Pitch video link", "video_link"], ["Video (max 90 seconds)", "video_link"], ["Upload a two minute video", "video_link"], ["YouTube link to your pitch", "video_link"], ["Please send a short video introducing your idea", "video_link"],
  ] as [string, Source][])("%s", (label, source) => { expect(sourceFor(f(label))).toBe(source); });
  it("a video field is never filled from the pack: the member makes and links the video themselves", () => {
    const r = prefill([f("Pitch video (max 90 seconds)", { key: "video" })], { idea_statement: "Text.", links: "https://example.org" } as PitchFields);
    expect(r.answers.video).toBe("");
    expect(r.sources.video).toBe("empty");
  });
  it("the key wins over the label: a field keyed links stays links when its label mentions a video", () => {
    expect(sourceFor({ key: "links", label: "Links (website, LinkedIn, a video if you have one)" })).toBe("links");
    expect(sourceFor({ key: "pitch_video", label: "Links" })).toBe("video_link");
  });
});

describe("ambiguous custom questions", () => {
  it.each([
    ["Tell us about your idea", "idea_statement"], ["Abstract", "idea_statement"], ["Talk proposal", "idea_statement"], ["Your idea in one sentence", "one_sentence"], ["Tagline for your talk", "one_sentence"],
    ["Why does this matter to our audience?", "why_now"], ["How does your idea connect to our theme?", "why_now"], ["Why now?", "why_now"],
    ["Proudest accomplishment", "accomplishment"], ["Working title", "titles"], ["Talk title", "titles"],
    ["Dietary requirements", "member"], ["T-shirt size", "member"], ["Phone number", "member"], ["Do you need accessibility support?", "member"],
  ] as [string, Source][])("%s", (label, source) => { expect(sourceFor(f(label))).toBe(source); });
});

describe("word and character limits", () => {
  it("trims by words at exactly the limit, and leaves shorter text alone", () => {
    const fw = f("Idea", { limit_type: "words", limit: 5 });
    expect(trimToLimit(words(9), fw)).toBe(words(5));
    expect(trimToLimit(words(5), fw)).toBe(words(5));
    expect(trimToLimit(`  ${words(3)}  `, fw)).toBe(words(3));
    expect(trimToLimit(words(9), f("Idea"))).toBe(words(9));
  });
  it("trims by characters without cutting a word in half, and keeps a whole word that ends exactly at the limit", () => {
    const fc = (limit: number) => f("Idea", { limit_type: "chars", limit });
    expect(trimToLimit("aaa bbb ccc", fc(7))).toBe("aaa bbb");
    expect(trimToLimit("aaa bbb ccc", fc(8))).toBe("aaa bbb");
    expect(trimToLimit("aaa bbb ccc", fc(6))).toBe("aaa");
    expect(trimToLimit("aaa bbb ccc", fc(11))).toBe("aaa bbb ccc");
    expect(trimToLimit("hello wide world", fc(8))).toBe("hello");
    expect(trimToLimit("unbroken", fc(4))).toBe("unbr");
    for (let n = 1; n <= 40; n++) expect(trimToLimit("the quick brown fox jumps over the lazy dog again", fc(n)).length).toBeLessThanOrEqual(n);
  });
  it("counts and flags a limit the way the form counts it", () => {
    const fw = f("Bio", { limit_type: "words", limit: 3 });
    expect(countFor("one  two\nthree", fw)).toBe(3);
    expect(overLimit("one two three", fw)).toBe(false);
    expect(overLimit("one two three four", fw)).toBe(true);
    const fc = f("Bio", { limit_type: "chars", limit: 10 });
    expect(countFor("abcdefghij", fc)).toBe(10);
    expect(overLimit("abcdefghij", fc)).toBe(false);
    expect(overLimit("abcdefghijk", fc)).toBe(true);
    expect(overLimit("anything", f("No limit"))).toBe(false);
  });
  it("prefill trims each answer to its own field's limit, and the saved AI original to the same limit", () => {
    const pack = { one_sentence: words(30), bio_150: words(120), idea_statement: words(400) } as PitchFields;
    const fields = [f("Your idea in one sentence", { key: "a", limit_type: "words", limit: 15 }), f("Short bio", { key: "b", limit_type: "words", limit: 100 }), f("Describe your talk idea", { key: "c", limit_type: "chars", limit: 300 })];
    const r = prefill(fields, pack, null, pack);
    expect(countFor(r.answers.a, fields[0])).toBe(15);
    expect(countFor(r.answers.b, fields[1])).toBe(100);
    expect(r.answers.c.length).toBeLessThanOrEqual(300);
    for (const k of ["a", "b", "c"]) expect(r.originals[k]).toBe(r.answers[k]);
  });
});

// Text the member accepted from OneBigTalk after the first draft: a polish, a version put back, a sentence from a builder.
// It is stored as ours while the pack still holds the first draft, which may share few words with it.
describe("the authorship note counts everything from OneBigTalk, not only the first draft", () => {
  const field: FormField[] = [{ key: "why_you", label: "Why you", limit_type: "words", limit: 150 }];
  const FIRST = "Fifteen years of nursing taught me how families choose.", POLISHED = "I have sat with four hundred households at their hardest hour.";
  const split = (sources: Record<string, string>, text = POLISHED) => {
    const p = prefill(field, { why_you: text }, sources, { why_you: FIRST });
    return { p, note: authorshipNote(authorship(p.answers, p.sources, p.originals)), pct: authorship(p.answers, p.sources, p.originals).your_words_pct };
  };
  it("a polished Pitch Pack field is all From OneBigTalk", () => {
    const { p, pct, note } = split({ why_you: "llm" });
    expect(p.sources.why_you).toBe("llm");
    expect(p.originals.why_you).toBe(POLISHED);
    expect(pct).toBe(0);
    expect(note).toContain('100% are marked "From OneBigTalk"');
  });
  it("so is one in a pack with no recorded source, and one cut to the form's limit", () => {
    expect(split({}).pct).toBe(0);
    const cut = prefill([{ ...field[0], limit: 4 }], { why_you: POLISHED }, { why_you: "llm" }, { why_you: FIRST });
    expect(cut.originals.why_you).toBe(cut.answers.why_you);
  });
  it("the member's own words are still theirs", () => {
    const { p, pct } = split({ why_you: "user" });
    expect(p.originals.why_you).toBeUndefined();
    expect(pct).toBe(100);
  });
  it("words the member adds to the polished answer afterwards count as typed", () => {
    const { p } = split({ why_you: "llm" });
    const a = authorship({ why_you: `${POLISHED} Then I started asking what they wished they had known.` }, p.sources, p.originals);
    expect(a.your_words_pct).toBeGreaterThan(30);
    expect(a.your_words_pct).toBeLessThan(60);
  });
});
