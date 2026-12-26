// Copy lint (blueprint 11.9): fails if UI copy, emails or docs under apps/ or the shared UI package contain an em
// dash, an exclamation mark, or a banned phrase, or if user-facing copy says "AI" or names the model vendor instead
// of saying "our system" (see ai-rule.mjs). Run: node tools/copy-lint/check.mjs
import { readdirSync, readFileSync, statSync } from "node:fs";
import { join, extname } from "node:path";
import { AI_RULE_SKIP, VENDOR_RULE_SKIP, aiProblem, isTestFile, visibleCode } from "./ai-rule.mjs";
const banned = ["get selected", "guaranteed", "TED-approved", "TED talk", "unleash", "elevate", "seamless", "game changer", "next level", "dive in", "secret weapon"];
const exts = new Set([".tsx", ".ts", ".md", ".mdx", ".json", ".html"]);
let problems = 0;
function walk(dir) {
  for (const name of readdirSync(dir)) {
    const p = join(dir, name);
    if (name === "node_modules" || name === ".next") continue;
    if (statSync(p).isDirectory()) { walk(p); continue; }
    if (!exts.has(extname(p))) continue;
    // The legal files are exempt from the style rules. Our own legal pages still have to pass the "our system" rule.
    const legacySkip = ["lib/legal/content.ts", "lib/legal/gbp-source.ts", "tests/legal.test.ts"].some((suffix) => p.endsWith(suffix));
    const aiCheck = !isTestFile(p) && !AI_RULE_SKIP.some((suffix) => p.endsWith(suffix));
    const allowVendor = VENDOR_RULE_SKIP.some((suffix) => p.endsWith(suffix));
    if (legacySkip && !aiCheck) continue;
    const text = readFileSync(p, "utf8");
    const state = { inBlock: false };
    text.split("\n").forEach((line, i) => {
      if (aiCheck) {
        const term = aiProblem(visibleCode(line, state), { allowVendor });
        if (term) { console.log(`${p}:${i + 1}: user-facing "${term}" (say "our system")`); problems++; }
      }
      if (legacySkip) return;
      if (line.includes("—")) { console.log(`${p}:${i + 1}: em dash`); problems++; }
      // An exclamation mark in prose: after a letter and before a quote, a space or the line end.
      // TypeScript's non-null "!" before ")" "," ";" "." is not prose and is not flagged.
      if (/[A-Za-z0-9]!(?=["'\s]|$)/.test(line) && !/!==|!=|!\[/.test(line)) { console.log(`${p}:${i + 1}: exclamation mark`); problems++; }
      for (const b of banned) if (line.toLowerCase().includes(b.toLowerCase()) && !(b === "guaranteed" && line.includes("No TEDx acceptance is guaranteed."))) { console.log(`${p}:${i + 1}: banned phrase "${b}"`); problems++; }
      // "unlock" is fine for the Idea Lock (F1.1.9); it is banned as a buzzword ("unlock your potential").
      if (/\bunlock(s|ing|ed)?\s+(your|the\s+(power|potential|secret)|new|growth|success|full)/i.test(line)) { console.log(`${p}:${i + 1}: buzzword "unlock ..."`); problems++; }
    });
  }
}
walk(new URL("../../apps", import.meta.url).pathname);
walk(new URL("../../packages/ui/src", import.meta.url).pathname);
if (problems) { console.error(`${problems} copy problems`); process.exit(1); }
console.log("copy lint: clean");
