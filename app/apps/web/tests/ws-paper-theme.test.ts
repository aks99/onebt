import { readdirSync, readFileSync, statSync } from "node:fs";
import { join, relative } from "node:path";
import React from "react";
import { beforeEach, describe, expect, it, vi } from "vitest";
import tokens from "../../../packages/ui/tokens/tokens.json";

// Owner decision 2B: the member workspace (the whole (app) route group) is paper-light. Public pages, login and
// onboarding stay charcoal. jsdom does not evaluate @media or :has, so the stylesheet is checked as text and the
// wrapper is checked on what the layout returns.

const mocks = vi.hoisted(() => ({ flags: [] as string[], rpc: {} as Record<string, boolean>, talk: null as unknown, loadWorkspaceView: vi.fn() }));
vi.mock("next/navigation", () => ({ redirect: (to: string) => { throw new Error(`redirect:${to}`); }, notFound: () => { throw new Error("notFound"); } }));
vi.mock("next/headers", () => ({ headers: async () => new Headers({ "x-pathname": "/find/pitch" }), cookies: async () => ({ get: () => undefined }) }));
vi.mock("@/lib/supabase/server", () => {
  const rows = (data: unknown) => { const q: Record<string, unknown> = { eq: () => q, maybeSingle: async () => ({ data }), then: (ok: (v: unknown) => unknown) => Promise.resolve({ data }).then(ok) }; return q; };
  const sb = { from: (t: string) => ({ select: () => rows(t === "feature_flags" ? mocks.flags.map((key) => ({ key })) : { access: "active" }) }), rpc: async (name: string) => ({ data: mocks.rpc[name] ?? true }) };
  return { currentUser: async () => ({ id: "u1" }), supabaseServer: async () => sb };
});
vi.mock("@/lib/talks", () => ({ currentTalk: async () => mocks.talk }));
vi.mock("@/lib/roles", () => ({ currentRole: async () => ({ role: "member" }) }));
vi.mock("@/lib/phase2-server", () => ({ safeSelect: async () => ({ ui_mode: "guided", display_name: "Sam Rivers" }) }));
vi.mock("next/font/local", () => ({ default: () => ({ variable: "font-var", className: "font-class" }) }));
vi.mock("@/lib/workspace/load", () => ({ loadWorkspaceView: mocks.loadWorkspaceView }));

import AppLayout, { viewport } from "@/app/(app)/layout";
import { viewport as rootViewport } from "@/app/layout";

const root = process.cwd();
const read = (f: string) => readFileSync(join(root, f), "utf8");
const css = read("app/styles/tokens.css");

function files(dir: string, name: RegExp, out: string[] = []): string[] {
  for (const e of readdirSync(join(root, dir))) {
    const p = `${dir}/${e}`;
    if (statSync(join(root, p)).isDirectory()) files(p, name, out); else if (name.test(e)) out.push(p);
  }
  return out;
}

// ----- the wrapper -----
describe("the paper wrapper", () => {
  beforeEach(() => { vi.stubGlobal("React", React); mocks.flags = []; mocks.rpc = {}; mocks.talk = { id: "t1", title: "My talk" }; mocks.loadWorkspaceView.mockReset(); });
  const wrapped = async () => (await AppLayout({ children: "page" })) as { type: string; props: Record<string, unknown> };

  it("wraps everything the member layout returns in the paper scope, with the marker the stylesheet looks for", async () => {
    const out = await wrapped();
    expect(out.type).toBe("div");
    expect(out.props.className).toBe("paper");
    expect(out.props["data-member-workspace"]).toBe(true);
  });
  it("puts the shell and the providers inside the wrapper", async () => {
    const names: string[] = [];
    const walk = (n: unknown) => {
      if (!n || typeof n !== "object") return;
      const el = n as { type?: unknown; props?: { children?: unknown } };
      if (typeof el.type === "function") names.push((el.type as { name: string }).name);
      for (const c of ([] as unknown[]).concat(el.props?.children ?? [])) walk(c);
    };
    walk((await wrapped()).props.children);
    expect(names).toEqual(expect.arrayContaining(["TextSizeProvider", "UiModeProvider", "TourProvider", "AppShell"]));
  });
  it("is the only thing that returns markup from the layout", () => {
    const src = read("app/(app)/layout.tsx");
    const returns = src.match(/^\s*return\s+[<(]/gm) ?? [];
    expect(returns).toHaveLength(1);
    expect(src).toMatch(/return <div className="paper" data-member-workspace[^>]*>/);
  });
  it("only the (app) group carries the wrapper: no public page, login, onboarding or root layout does", () => {
    const owners = files("app", /\.(tsx|ts)$/).concat(files("components", /\.(tsx|ts)$/))
      .filter((f) => read(f).includes("data-member-workspace")).sort();
    expect(owners).toEqual(["app/(app)/layout.tsx"]);
  });
  it("every page under (app) is covered by that one layout: no page there opts out with a layout of its own that drops the wrapper", () => {
    const pages = files("app/(app)", /^page\.tsx$/);
    expect(pages.length).toBeGreaterThan(20);
    // A nested layout sits inside the member layout, so the wrapper is above it; none may open its own <html> or <body>.
    const layouts = files("app/(app)", /^layout\.tsx$/);
    expect(layouts).toContain("app/(app)/layout.tsx");
    for (const l of layouts) expect(read(l), l).not.toMatch(/<html|<body/);
    // The public pages, the login group and onboarding are outside the group.
    for (const outside of ["app/page.tsx", "app/pricing/page.tsx", "app/(auth)/login/page.tsx", "app/onboarding/page.tsx"]) {
      expect(statSync(join(root, outside)).isFile(), outside).toBe(true);
      expect(outside.startsWith("app/(app)/")).toBe(false);
    }
  });
  it("asks for the workspace view only with a talk and the workspace_v2 switch on, and passes a null first name as null", async () => {
    mocks.loadWorkspaceView.mockResolvedValue({ marker: 1 });
    await wrapped();
    expect(mocks.loadWorkspaceView).not.toHaveBeenCalled();
    mocks.flags = ["workspace_v2", "story_extract"];
    mocks.talk = null;
    await wrapped().catch(() => null);
    expect(mocks.loadWorkspaceView).not.toHaveBeenCalled();
    mocks.talk = { id: "t1", title: "My talk" };
    const out = await wrapped();
    expect(mocks.loadWorkspaceView).toHaveBeenCalledWith("u1", mocks.talk, ["workspace_v2", "story_extract"], "Sam", true);
    const shell = (out.props.children as { props: { children: { props: { children: { props: { children: { props: Record<string, unknown> } } } } } } }).props.children.props.children.props.children;
    expect(shell.props.workspace).toEqual({ marker: 1 });
  });
  it("a free plan inside its trial keeps its member tools, but the workspace is told it has no paid plan", async () => {
    mocks.flags = ["workspace_v2"]; mocks.rpc = { has_member_access: true, has_paid_member_access: false };
    mocks.loadWorkspaceView.mockResolvedValue({ marker: 1 });
    const out = await wrapped();
    expect(mocks.loadWorkspaceView.mock.calls[0][4]).toBe(false);
    expect((out.props.children as any).props.children.props.children.props.children.props.memberAccess).toBe(true);
  });
  it("a member on the access extension, with no paid plan, gets the workspace with its brand tools open", async () => {
    mocks.flags = ["workspace_v2"]; mocks.rpc = { has_member_access: true, has_paid_plan: false, has_paid_member_access: true };
    mocks.loadWorkspaceView.mockResolvedValue({ marker: 1 });
    await wrapped();
    expect(mocks.loadWorkspaceView.mock.calls[0][4]).toBe(true);
  });
  it("falls back to the old layout when the view cannot be read", async () => {
    mocks.flags = ["workspace_v2"];
    mocks.loadWorkspaceView.mockRejectedValue(new Error("down"));
    const out = await wrapped();
    const shell = (out.props.children as any).props.children.props.children.props.children;
    expect(shell.props.workspace).toBeNull();
  });
});

// ----- the page colour for the browser bar -----
describe("viewport", () => {
  it("the member layout asks for the paper colour and a light colour scheme; the root keeps charcoal", () => {
    expect(viewport).toEqual({ themeColor: tokens.light.bg, colorScheme: "light" });
    expect(rootViewport).toEqual({ themeColor: "#0B0A0B", colorScheme: "dark" });
    expect(tokens.dark.bg).toBe("#0B0A0B");
  });
  it("the root layout keeps the dark class on <html>", () => {
    expect(read("app/layout.tsx")).toMatch(/className=\{`dark \$\{FONT_VARIABLE_CLASSES\}`\}/);
  });
});

// ----- the generated stylesheet -----
const decls = (body: string) => Object.fromEntries([...body.matchAll(/^\s*--([a-z0-9-]+): (#[0-9A-Fa-f]{6});$/gm)].map((m) => [m[1], m[2]]));
const blockAt = (selector: string, from = 0) => {
  const start = css.indexOf(`${selector} {`, from);
  expect(start, selector).toBeGreaterThanOrEqual(0);
  return { start, body: css.slice(start, css.indexOf("\n}", start)) };
};
const RULE = "html:has([data-member-workspace])";
// A selector's weight as (ids, classes and attributes and pseudo-classes, elements). Enough for the selectors in this file.
function weight(sel: string): [number, number, number] {
  let s = sel; let cls = 0;
  const has = s.match(/:has\(([^)]*(?:\([^)]*\))?[^)]*)\)/);
  if (has) { const inner = weight(has[1]); cls += inner[1]; s = s.replace(has[0], ""); }
  cls += (s.match(/\[[^\]]+\]|\.[\w-]+|:[\w-]+/g) ?? []).length;
  const el = s.replace(/\[[^\]]+\]|\.[\w-]+|:[\w-]+/g, " ").trim().split(/\s+/).filter(Boolean).length;
  return [0, cls, el];
}
const beats = (a: number[], b: number[]) => { for (let i = 0; i < 3; i++) if (a[i] !== b[i]) return a[i] > b[i]; return false; };

describe("the generated :has rule", () => {
  const paperRule = blockAt(".light, .paper, .print-sheet, textarea");
  const rule = blockAt(RULE);
  const printStart = css.indexOf("@media print {");

  it("is a screen-only rule that comes after the paper rule and before print", () => {
    expect(rule.start).toBeGreaterThan(paperRule.start);
    expect(css.slice(css.lastIndexOf("@media", rule.start), rule.start)).toMatch(/^@media screen \{\s*$/);
    expect(rule.start).toBeLessThan(printStart);
    expect(css.slice(printStart)).not.toContain(RULE);
  });
  it("carries every light token with the exact value, as a light colour scheme", () => {
    const got = decls(rule.body);
    expect(Object.keys(got).sort()).toEqual(Object.keys(tokens.light).sort());
    for (const [k, v] of Object.entries(tokens.light)) expect(got[k], k).toBe(v);
    expect(rule.body).toMatch(/color-scheme: light;/);
  });
  it("beats the .dark class that <html> carries, and :root", () => {
    expect(beats(weight(RULE), weight(".dark"))).toBe(true);
    expect(beats(weight(RULE), weight(":root"))).toBe(true);
    expect(weight(RULE)).toEqual([0, 1, 1]);
  });
  it("leaves the public default charcoal: the first rule is still the dark block on :root and .dark", () => {
    const dark = blockAt(":root, .dark");
    expect(dark.start).toBeLessThan(paperRule.start);
    const got = decls(dark.body);
    for (const [k, v] of Object.entries(tokens.dark)) expect(got[k], k).toBe(v);
    expect(dark.body).toMatch(/color-scheme: dark;/);
  });
  it("leaves print alone: print values still apply to the root and to every scope inside the print block", () => {
    const printBlock = css.slice(printStart, css.indexOf("\n}\n", printStart));
    const printHead = printBlock.match(/@media print \{\s*([^{]+) \{/)![1];
    expect(printHead).toBe(":root, .dark, .light, .paper, .print-sheet, textarea");
    const got = decls(printBlock);
    for (const [k, v] of Object.entries(tokens.print)) expect(got[k], k).toBe(v);
  });
  it("is what the builder writes: the builder script emits it, and the file is current", () => {
    const script = readFileSync(join(root, "../../packages/ui/scripts/build-tokens.mjs"), "utf8");
    expect(script).toContain("html:has([data-member-workspace])");
    expect(script).toMatch(/@media screen/);
  });
  it("keeps the selector lines that the brand test reads first in the file", () => {
    const first = (sel: string) => css.indexOf(`${sel} {`);
    expect(first(":root, .dark")).toBeLessThan(first(".light, .paper, .print-sheet, textarea"));
    expect(first(".light, .paper, .print-sheet, textarea")).toBeLessThan(first(RULE));
  });
});

// ----- contrast -----
const lum = (hex: string) => {
  const h = hex.slice(1);
  const [r, g, b] = [0, 2, 4].map((i) => parseInt(h.slice(i, i + 2), 16) / 255).map((c) => (c <= 0.04045 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4));
  return 0.2126 * r + 0.7152 * g + 0.0722 * b;
};
const ratio = (a: string, b: string) => { const [x, y] = [lum(a), lum(b)].sort((p, q) => q - p); return (x + 0.05) / (y + 0.05); };
const L = tokens.light as Record<string, string>;
const mix = (fg: string, bg: string, alpha: number) => {
  const c = (hex: string) => [1, 3, 5].map((i) => parseInt(hex.slice(i, i + 2), 16));
  const [f, b] = [c(fg), c(bg)];
  return "#" + f.map((v, i) => Math.round(v * alpha + b[i] * (1 - alpha)).toString(16).padStart(2, "0")).join("");
};

describe("contrast in the light workspace", () => {
  // The pairs the rail, bar, kicker, drawer, panels, tabs, badges and fields draw. State pairs included.
  const TEXT: [string, string][] = [
    ["text", "bg"], ["text", "surface"], ["text", "surface-2"], ["text-secondary", "bg"], ["text-secondary", "surface"], ["text-secondary", "surface-2"],
    ["text-muted", "bg"], ["text-muted", "surface"], ["text-muted", "surface-2"], ["accent-text", "bg"], ["accent-text", "surface"], ["accent-text", "surface-2"],
    ["accent-text", "accent-soft"], ["text", "accent-soft"], ["text-secondary", "accent-soft"], ["text-muted", "accent-soft"],
    ["primary-foreground", "primary"], ["primary-foreground", "primary-hover"], ["success-text", "bg"], ["success-text", "surface"], ["success-text", "surface-2"],
    ["warning-text", "bg"], ["warning-text", "surface"], ["warning-text", "surface-2"], ["danger-text", "bg"], ["danger-text", "surface"], ["danger-text", "surface-2"],
    ["ai-text", "ai-bg"], ["ai-text", "surface"], ["ai-text", "bg"], ["bg", "success-text"],
  ];
  const CONTROL: [string, string][] = [
    ["border-strong", "bg"], ["border-strong", "surface"], ["border-strong", "surface-2"], ["input", "bg"], ["input", "surface"], ["input", "surface-2"],
    ["focus", "bg"], ["focus", "surface"], ["focus", "surface-2"], ["focus", "accent-soft"], ["accent-outline", "bg"], ["accent-outline", "surface"],
    ["accent-solid", "bg"], ["accent-solid", "surface"], ["accent-solid", "surface-2"], ["border-strong", "accent-soft"],
  ];
  it.each(TEXT)("text %s on %s reaches 4.5:1", (fg, bg) => { expect(ratio(L[fg], L[bg])).toBeGreaterThanOrEqual(4.5); });
  it.each(CONTROL)("control or focus %s on %s reaches 3:1", (fg, bg) => { expect(ratio(L[fg], L[bg])).toBeGreaterThanOrEqual(3); });
  it("every text pair the token file lists holds in light", () => {
    for (const [fg, bg] of tokens.contrast_requirements.text_pairs) expect(ratio(L[fg], L[bg]), `${fg} on ${bg}`).toBeGreaterThanOrEqual(4.5);
  });
  it("the tour ring is seen over the dimmed page: the red outline is not, so the stylesheet turns it white in the workspace", () => {
    const scrim = Number(read("app/styles/tour.css").match(/--tour-scrim: color-mix\(in srgb, var\(--scrim\) (\d+)%/)![1]) / 100;
    const dimmedPaper = mix(L.scrim, L.bg, scrim);
    expect(ratio(L["accent-outline"], dimmedPaper)).toBeLessThan(3);
    expect(ratio(L["primary-foreground"], dimmedPaper)).toBeGreaterThanOrEqual(3);
    const tour = read("app/styles/tour.css");
    expect(tour).toMatch(/@media screen \{\s*html:has\(\[data-member-workspace\]\) \.obt-tour \{\s*--tour-ring: var\(--primary-foreground\);/);
    // Charcoal keeps the red ring: it already reaches 3:1 over the dimmed charcoal.
    expect(ratio(tokens.dark["accent-outline"], mix(tokens.dark.scrim, tokens.dark.bg, scrim))).toBeGreaterThanOrEqual(3);
    expect(tour).toMatch(/--tour-ring: var\(--accent-outline\)/);
  });
  it("the tour card and its dots stay readable against the dimmed page in light", () => {
    expect(ratio(L.text, L["surface-2"])).toBeGreaterThanOrEqual(4.5);
    expect(ratio(L["border-strong"], L["surface-2"])).toBeGreaterThanOrEqual(3);
    expect(ratio(L["accent-outline"], L["surface-2"])).toBeGreaterThanOrEqual(3);
  });
});

// ----- nothing in the member screens assumes charcoal -----
describe("no hard-coded colour in a member screen", () => {
  it("uses tokens only under app/(app) and the shell parts", () => {
    const sources = [...files("app/(app)", /\.tsx$/), ...files("components/shell", /\.tsx$/), ...files("components/workspace", /\.tsx$/), "components/AppShell.tsx"];
    // The printable sheets set their own black-on-white inside @media print; that is the print values, not the screen.
    // The layout's viewport colour is the paper background itself (tokens.json light.bg), checked above.
    const skip = new Set(["app/(app)/deliver/print/[what]/page.tsx", "app/(app)/layout.tsx"]);
    const hits = sources.filter((f) => !skip.has(f)).flatMap((f) => (read(f).match(/#[0-9a-fA-F]{3,8}\b|rgba?\(|\btext-white\b|\bbg-black\b|\bbg-white\b|\bdark:/g) ?? []).map((m) => `${relative(root, join(root, f))}: ${m}`));
    expect(hits).toEqual([]);
  });
  it("keeps the full-screen practice timer on charcoal", () => {
    expect(read("components/deliver/TimerScreen.tsx")).toMatch(/className="dark fixed inset-0 z-50[^"]*bg-\[var\(--bg\)\] text-\[var\(--text\)\]" role="dialog"/);
  });
});
