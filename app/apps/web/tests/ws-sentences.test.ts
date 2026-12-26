import { describe, expect, it } from "vitest";
import { SENTENCE_KEYS, TEMPLATES, compose, estimateSeconds, isComplete, validateParts, wordCount } from "@/lib/workspace/sentences";
import { POSITIONING_HEADING, positioningText } from "@/lib/workspace/positioning";
import type { SentenceKey } from "@/lib/workspace/types";

const FULL: Record<SentenceKey, Record<string, string>> = {
  promise: { who: "first-time founders", verb: "see", what: "why customers leave", result: "can keep them" },
  divergent: { usual: "work harder", instead: "why rest wins" },
  party: {},
  thesis: { belief: "talent decides", claim: "habits decide", reason: "habits compound" },
  hook: { assumed: "burnout", claim: "a planning problem" },
  bio: { name: "Maya Chen", role: "nurse", work: "rebuilt night shifts", proof: "Her plan cut errors by a third", pronoun: "She", place: "Leeds" },
};

describe("templates", () => {
  it("has all six keys with the plan's word limits and labels", () => {
    expect(SENTENCE_KEYS.sort()).toEqual(["bio", "divergent", "hook", "party", "promise", "thesis"]);
    expect(Object.fromEntries(SENTENCE_KEYS.map((k) => [k, TEMPLATES[k].maxWords]))).toEqual({ promise: 40, divergent: 40, party: 35, thesis: 45, hook: 15, bio: 60 });
    expect(TEMPLATES.party.label).toBe("Say it at a party in 10 seconds");
    expect(TEMPLATES.party.freeformOnly).toBe(true);
    expect(TEMPLATES.party.slots).toEqual([]);
  });
});

describe("compose", () => {
  it("writes natural sentences for every builder key", () => {
    expect(compose("promise", FULL.promise)).toBe("I help first-time founders see why customers leave so they can keep them.");
    expect(compose("divergent", FULL.divergent)).toBe("Unlike most speakers who say work harder, I show why rest wins.");
    expect(compose("thesis", FULL.thesis)).toBe("Most people believe talent decides. I will show that habits decide, because habits compound.");
    expect(compose("hook", FULL.hook)).toBe("What if burnout is really a planning problem?");
    expect(compose("bio", FULL.bio)).toBe("Maya Chen is a nurse who rebuilt night shifts. Her plan cut errors by a third. She lives in Leeds.");
  });
  it("shows empty blanks as placeholders in brackets, so a half-written sentence never reads as finished", () => {
    expect(compose("promise", { who: "founders" })).toBe("I help founders [see or get] [what] so they [result].");
    expect(compose("hook", {})).toBe("What if [the thing everyone assumes] is really [your surprising claim]?");
    expect(compose("hook", { assumed: "x" }, { blanks: "hide" })).toBe("What if x?");
  });
  it("makes the verb agree with the pronoun", () => {
    expect(compose("bio", { ...FULL.bio, pronoun: "They" })).toContain("They live in Leeds.");
    expect(compose("bio", { ...FULL.bio, pronoun: "He" })).toContain("He lives in Leeds.");
    expect(compose("bio", { name: "Sam" })).toContain("[He, She or They] lives in [place].");
  });
  it("picks a or an for the role", () => {
    expect(compose("bio", { ...FULL.bio, role: "engineer" })).toContain("is an engineer");
    expect(compose("bio", { ...FULL.bio, role: "university lecturer" })).toContain("is a university lecturer");
  });
  it("does not double a final full stop, question mark or comma the member typed", () => {
    expect(compose("promise", { ...FULL.promise, result: "can keep them." })).toBe("I help first-time founders see why customers leave so they can keep them.");
    expect(compose("hook", { ...FULL.hook, claim: "a planning problem?" })).toBe("What if burnout is really a planning problem?");
    expect(compose("thesis", { ...FULL.thesis, belief: "talent decides.", claim: "habits decide," })).toBe("Most people believe talent decides. I will show that habits decide, because habits compound.");
    expect(compose("bio", { ...FULL.bio, proof: "Her plan cut errors by a third." })).toContain("who rebuilt night shifts. Her plan cut errors by a third. She lives");
  });
  it("fixes capitals: a sentence start is capitalized, a common word in the middle is lowered, a name is left alone", () => {
    expect(compose("bio", { ...FULL.bio, name: "maya chen", proof: "her plan cut errors" })).toContain("Maya chen is a");
    expect(compose("bio", { ...FULL.bio, proof: "her plan cut errors" })).toContain(". Her plan cut errors.");
    expect(compose("hook", { assumed: "The Burnout", claim: "Python" })).toBe("What if the Burnout is really Python?");
    expect(compose("divergent", { usual: "Maria said so", instead: "NASA data" })).toBe("Unlike most speakers who say Maria said so, I show NASA data.");
  });
  it("collapses stray spaces and line breaks", () => {
    expect(compose("hook", { assumed: "  a \n b  ", claim: "c" })).toBe("What if a b is really c?");
  });
  it("has nothing to compose for the party version", () => {
    expect(compose("party", { text: "anything" })).toBe("");
  });
});

describe("validateParts", () => {
  it("drops unknown ids and prototype keys, trims, and caps each blank", () => {
    const parts = JSON.parse('{"assumed":"  burnout ","claim":"' + "x".repeat(200) + '","extra":"no","__proto__":{"a":1},"constructor":"c"}');
    const out = validateParts("hook", parts);
    expect(Object.keys(out).sort()).toEqual(["assumed", "claim"]);
    expect(out.assumed).toBe("burnout");
    expect(out.claim).toHaveLength(70);
    expect(Object.getPrototypeOf(out)).toBe(Object.prototype);
  });
  it("accepts only the listed options, ignoring case", () => {
    expect(validateParts("bio", { pronoun: "they" }).pronoun).toBe("They");
    expect(validateParts("bio", { pronoun: "Xe" })).toEqual({});
    expect(validateParts("promise", { verb: "GET" }).verb).toBe("get");
  });
  it("returns nothing for text that is not an object", () => {
    for (const bad of [null, undefined, "x", 5, ["a"]]) expect(validateParts("hook", bad)).toEqual({});
    expect(validateParts("nope" as SentenceKey, { a: "b" })).toEqual({});
    expect(validateParts("hook", { assumed: 5, claim: { a: 1 } })).toEqual({});
  });
  it("never leaves half of an emoji at the cut", () => {
    expect(validateParts("hook", { assumed: "a".repeat(69) + "😀" }).assumed).toBe("a".repeat(69));
  });
});

describe("isComplete", () => {
  it("builder: complete only when every blank is filled and the sentence is within its limit", () => {
    for (const k of ["promise", "divergent", "thesis", "hook", "bio"] as const) {
      expect(isComplete(k, FULL[k], "builder", "")).toBe(true);
      const some = { ...FULL[k] }; delete some[TEMPLATES[k].slots[0].id];
      expect(isComplete(k, some, "builder", "")).toBe(false);
    }
    expect(isComplete("promise", { ...FULL.promise, what: "a ".repeat(60) }, "builder", "")).toBe(false);
  });
  it("freeform: at least 20 characters and within the limit", () => {
    expect(isComplete("promise", {}, "freeform", "Short one.")).toBe(false);
    expect(isComplete("promise", {}, "freeform", "I help founders keep their customers.")).toBe(true);
    expect(isComplete("promise", {}, "freeform", "word ".repeat(41))).toBe(false);
    expect(isComplete("promise", {}, "freeform", "word ".repeat(40))).toBe(true);
  });
  it("party is always judged as freeform and limited to 35 words", () => {
    expect(isComplete("party", {}, "builder", "I help busy people sleep better at night.")).toBe(true);
    expect(isComplete("party", {}, "builder", "")).toBe(false);
    expect(isComplete("party", {}, "freeform", "word ".repeat(36))).toBe(false);
  });
  it("the hook is never complete above 15 words, in either mode", () => {
    const long = "What if " + "very ".repeat(8) + "tired is really a problem of planning?";
    expect(wordCount(long)).toBeGreaterThan(15);
    expect(isComplete("hook", {}, "freeform", long)).toBe(false);
    expect(isComplete("hook", { assumed: "very ".repeat(8).trim(), claim: "a problem of planning" }, "builder", "")).toBe(false);
    expect(isComplete("hook", {}, "freeform", "What if burnout is really a planning problem in disguise?")).toBe(true);
    expect(isComplete("hook", {}, "freeform", "one two three four five six seven eight nine ten eleven twelve thirteen fourteen fifteen")).toBe(true);
    expect(isComplete("hook", {}, "freeform", "one two three four five six seven eight nine ten eleven twelve thirteen fourteen fifteen sixteen")).toBe(false);
  });
  it("an unknown key is never complete", () => {
    expect(isComplete("nope" as SentenceKey, {}, "freeform", "x".repeat(50))).toBe(false);
  });
  it("a complete composed sentence fits the 1200 characters the table allows", () => {
    for (const k of ["promise", "divergent", "thesis", "hook", "bio"] as const) {
      const max = Object.fromEntries(TEMPLATES[k].slots.map((s) => [s.id, s.options ? s.options[0] : "a".repeat(s.maxChars)]));
      expect(compose(k, max).length).toBeLessThan(1200);
    }
  });
});

describe("wordCount and seconds", () => {
  it("counts words, not punctuation", () => {
    expect(wordCount("  A well-known idea, really.  ")).toBe(4);
    expect(wordCount("listening - not talking")).toBe(4);   // the dash counts, as it does in the database
    expect(wordCount("")).toBe(0);
  });
  it("estimates seconds from the talk's pace, with a safe default", () => {
    expect(estimateSeconds(25, 150)).toBe(10);
    expect(estimateSeconds(35, 140)).toBe(15);
    expect(estimateSeconds(25, null)).toBe(10);
    expect(estimateSeconds(25, 0)).toBe(10);
    expect(estimateSeconds(0, 150)).toBe(0);
  });
});

describe("positioningText", () => {
  const row = (key: SentenceKey, sentence: string, complete = true) => ({ key, sentence, complete });
  it("is empty when nothing usable is saved", () => {
    expect(positioningText([])).toBe("");
    expect(positioningText(null)).toBe("");
    expect(positioningText([row("promise", "I help founders [what] so they [result].", false), row("bio", "   ")])).toBe("");
    expect(positioningText([row("hook", "What if a is really b?"), row("thesis", "Most people believe x.")])).toBe("");
  });
  it("lists complete sentences under the heading, in a fixed order", () => {
    const text = positioningText([row("bio", "Maya is a nurse."), row("promise", "I help founders keep customers."), row("party", "I fix night shifts."), row("divergent", "Unlike most, I show rest.")]);
    expect(text.split("\n")).toEqual([
      POSITIONING_HEADING,
      "Speaker Promise: I help founders keep customers.",
      "What sets this talk apart: Unlike most, I show rest.",
      "In everyday words: I fix night shifts.",
      "Short bio in the speaker's words: Maya is a nurse.",
    ]);
  });
  it("skips an incomplete sentence even when others are complete", () => {
    const text = positioningText([row("promise", "I help [who] see [what].", false), row("bio", "Maya is a nurse.")]);
    expect(text).not.toContain("[who]");
    expect(text).toContain("Short bio");
  });
  it("skips legacy complete rows that still contain a template blank", () => {
    expect(positioningText([row("promise", "I work with teachers so they [result].")])).toBe("");
    expect(positioningText([row("promise", "I lead teachers [at night] who work with new students.")])).toContain("[at night]");
  });
  it("adds at most three saved core stories", () => {
    const stories = [1, 2, 3, 4].map((n) => ({ title: `Story ${n}`, takeaway: `Lesson ${n}` }));
    const text = positioningText([], stories);
    expect(text).toContain("Stories the speaker has saved:");
    expect(text).toContain("- Story 3: Lesson 3");
    expect(text).not.toContain("Story 4");
    expect(positioningText([], [{ title: "", takeaway: null }])).toBe("");
  });
});
