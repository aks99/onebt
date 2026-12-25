// User-facing copy never says the product is AI. It says "our system" (owner decision, December 2026).
// This checks source lines with comments removed. Identifiers such as AI_PROHIBITED_BY_ORGANIZER, ai_originals,
// AIDraftBlock and aiNote do not match: the rule needs "AI" as a whole word.
const CASED = /\bAIs?\b|\bA\.I\.?(?![A-Za-z])|\bLLMs?\b|(?:\b|Chat)GPT|\bClaude\b|\bOpenAI\b/;
const ANY_CASE = /artificial intelligence|machine learning|machine[- ]written|language model|chatbot|\bai[- ](?:powered|written|generated|assisted|draft)/i;

// Nor does it name the company behind the model (owner decision, 25 December 2026). In any case, but code identifiers are
// left alone: the package "@anthropic-ai/sdk" and the setting ANTHROPIC_API_KEY do not match.
const VENDOR = /(?<![@\w])anthropic(?![\w-])/i;

/** Files where a match is not product copy: verbatim third-party legal text, and ISO country codes ("AI" is Anguilla). */
export const AI_RULE_SKIP = ["lib/legal/gbp-source.ts", "lib/onboarding/countries.ts"];
/** Server files that hold the vendor's client. The vendor rule is off there; every other rule stays on. */
export const VENDOR_RULE_SKIP = ["lib/ai/deps.ts"];
/** Test files describe internals ("an AI pass marks only the sections it changed") and are not shown to anyone. */
export const isTestFile = (p) => /(^|\/)(tests|__tests__)\//.test(p) || /\.test\.tsx?$/.test(p);

// Strings and comments, whichever starts first, so "/find/*" in a string never opens a comment and a quote in a
// comment never opens a string. A single quote after a letter or digit is an apostrophe. Group 1 is a string; group 2
// is the end of a block comment, missing when the comment runs on to the next line.
const STRING_OR_COMMENT = /("(?:\\.|[^"\\])*"|`(?:\\.|[^`\\])*`|(?<![A-Za-z0-9])'(?:\\.|[^'\\])*')|\{?\/\*.*?(?:(\*\/)\}?|$)|(?<![:"'`\\])\/\/.*$/g;

/** The line without its comments. `state.inBlock` carries an open block comment from one line to the next. */
export function visibleCode(line, state = { inBlock: false }) {
  let s = line;
  if (state.inBlock) { const end = s.indexOf("*/"); if (end === -1) return ""; s = s.slice(end + 2); state.inBlock = false; }
  return s.replace(STRING_OR_COMMENT, (m, string, blockEnd) => {
    if (string) return string;
    if (!blockEnd && !m.startsWith("//")) state.inBlock = true;
    return "";
  });
}

/** The offending term, or null. Pass a line that has been through visibleCode. */
export function aiProblem(code, { allowVendor = false } = {}) {
  const m = code.match(CASED) ?? code.match(ANY_CASE) ?? (allowVendor ? null : code.match(VENDOR));
  return m ? m[0] : null;
}
