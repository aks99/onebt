import { existsSync, readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";
import { TEXT_SIZE_COOKIE, TEXT_SIZE_INIT_SCRIPT, TEXT_SIZE_OPTIONS, TEXT_SIZES, parseTextSize, textSizeCookie } from "@/lib/ui/textSize";

// B1, the text size setting: the rules, the script that applies it before the first paint, and the rem type scale it
// needs. Standard has to stay exactly what it was in px.

const read = (f: string) => readFileSync(join(process.cwd(), f), "utf8");
afterEach(() => { vi.unstubAllGlobals(); });

describe("the text size value", () => {
  it("reads the three sizes and treats anything else as Standard", () => {
    expect(TEXT_SIZES.map((s) => parseTextSize(s))).toEqual(["standard", "large", "xl"]);
    for (const bad of [undefined, null, "", "XL", "huge", "large; x"]) expect(parseTextSize(bad)).toBe("standard");
    expect(TEXT_SIZE_OPTIONS.map((o) => [o.value, o.label])).toEqual([["standard", "Standard"], ["large", "Large"], ["xl", "Extra large"]]);
  });
  it("is kept for a year, for the whole site, and is Secure on https only", () => {
    expect(textSizeCookie("large", false)).toBe("obt_text_size=large; Path=/; Max-Age=31536000; SameSite=Lax");
    expect(textSizeCookie("xl", true)).toBe("obt_text_size=xl; Path=/; Max-Age=31536000; SameSite=Lax; Secure");
    expect(TEXT_SIZE_COOKIE).toBe("obt_text_size");
  });
});

describe("the script that runs before the first paint", () => {
  const run = (cookie: string, stored: string | null | "blocked" = null) => {
    const set = vi.fn();
    const storage = { getItem: () => { if (stored === "blocked") throw new Error("blocked"); return stored; } };
    new Function("document", "localStorage", TEXT_SIZE_INIT_SCRIPT)({ cookie, documentElement: { setAttribute: set } }, storage);
    return set.mock.calls;
  };
  it("sets the attribute for Large and Extra large only", () => {
    expect(run("a=1; obt_text_size=large")).toEqual([["data-text-size", "large"]]);
    expect(run("obt_text_size=xl; b=2")).toEqual([["data-text-size", "xl"]]);
    expect(run("obt_text_size=standard", "xl")).toEqual([]);
    expect(run("")).toEqual([]);
  });
  it("falls back to localStorage without a cookie, ignores other values, and survives blocked storage", () => {
    expect(run("", "large")).toEqual([["data-text-size", "large"]]);
    expect(run("", "enormous")).toEqual([]);
    expect(run("not_obt_text_size=xl")).toEqual([]);
    expect(run("", "blocked")).toEqual([]);
  });
});

describe("the type scale is rem, and Standard is what it was", () => {
  const REM: Record<string, [string, string]> = {
    display: ["2.5rem", "2.75rem"], "page-title": ["1.75rem", "2.25rem"], title: ["1.375rem", "1.75rem"], section: ["1.125rem", "1.625rem"],
    lede: ["1.125rem", "1.75rem"], body: ["1rem", "1.5rem"], "editor-body": ["1.1875rem", "1.875rem"], compact: ["0.875rem", "1.25rem"],
    label: ["0.8125rem", "1.125rem"], metadata: ["0.75rem", "1rem"], timer: ["4rem", "4.5rem"],
  };
  const css = read("app/styles/tokens.css");
  it("tokens.css matches the table and has no px font size or line height", () => {
    for (const [name, [size, line]] of Object.entries(REM)) {
      expect(css, name).toMatch(new RegExp(`\\.t-${name} \\{[^}]*font-size: ${size.replace(".", "\\.")}; line-height: ${line.replace(".", "\\.")};`));
    }
    expect(css).toMatch(/body \{[^}]*font-size: 1rem; line-height: 1\.5rem; \}/);
    expect(css).not.toMatch(/(font-size|line-height):[^;]*px/);
  });
  it("the design sizes are untouched (default sizes were deliberately not changed)", () => {
    const { type_scale: scale } = JSON.parse(read("../../packages/ui/tokens/tokens.json")) as { type_scale: Record<string, { size: number; line: number }> };
    const names = Object.keys(REM);
    expect(names.map((n) => scale[n].size)).toEqual([40, 28, 22, 18, 18, 16, 19, 14, 13, 12, 64]);
    expect(names.map((n) => scale[n].line)).toEqual([44, 36, 28, 26, 28, 24, 30, 20, 18, 16, 72]);
    for (const n of names) expect([`${scale[n].size / 16}rem`, `${scale[n].line / 16}rem`]).toEqual(REM[n]);
  });
  it("the shared components carry no px text size", () => {
    for (const f of ["primitives.tsx", "patterns.tsx", "button.tsx", "deliver.tsx"]) expect(read(`../../packages/ui/src/${f}`), f).not.toMatch(/text-\[\d+px\]|leading-\[\d+px\]/);
  });
  it("globals.css scales the root and never lets a typed field under 16px", () => {
    const globals = read("app/styles/globals.css");
    for (const rule of ["html { font-size: 100%; }", 'html[data-text-size="large"] { font-size: 112.5%; }', 'html[data-text-size="xl"] { font-size: 125%; }', "font-size: max(1rem, 16px)"]) expect(globals).toContain(rule);
  });
});

describe("where the setting is read", () => {
  it("the root layout applies it with the script and does not read the request, so public pages stay static", () => {
    const root = read("app/layout.tsx");
    expect(root).toContain("TEXT_SIZE_INIT_SCRIPT"); expect(root).toContain("suppressHydrationWarning");
    expect(root).not.toMatch(/next\/headers|cookies\(\)/);
    expect(root.indexOf("TEXT_SIZE_INIT_SCRIPT }}")).toBeLessThan(root.indexOf("<PreviewBanner />"));
  });
  it("the member layout hands the cookie to the control", () => {
    expect(read("app/(app)/layout.tsx")).toContain("parseTextSize((await cookies()).get(TEXT_SIZE_COOKIE)?.value)");
    expect(read("app/(app)/me/plan/page.tsx")).toContain("<TextSizeControl />");
  });
  it("needs no database change: no migration after 0037 mentions the setting", () => {
    const dir = "../../packages/db/supabase/migrations";
    expect(existsSync(dir)).toBe(true);
    for (const f of readdirSync(dir).filter((f) => f.endsWith(".sql") && f > "0037")) expect(read(`${dir}/${f}`)).not.toMatch(/text_?size/i);
  });
});
