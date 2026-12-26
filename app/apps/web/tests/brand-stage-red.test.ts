// @vitest-environment jsdom
import { readdirSync, readFileSync, statSync } from "node:fs";
import { join } from "node:path";
import React from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { cleanup, render, screen } from "@testing-library/react";
import { Button, Card, StatusBadge } from "@onebigtalk/ui";
import { Wordmark } from "@/components/brand/Wordmark";
import tokens from "../../../packages/ui/tokens/tokens.json";

// The stage red and charcoal brand (owner direction, 25 Dec 2026): the palette, the paper and print scopes, and the
// logo: the red circle from the favicon beside the wordmark with "Big Talk" in red.

const read = (f: string) => readFileSync(join(process.cwd(), f), "utf8");
const css = read("app/styles/tokens.css");
// The declarations of the first rule that opens with this selector.
const rule = (selector: string, from = 0) => {
  const start = css.indexOf(`${selector} {`, from);
  expect(start, selector).toBeGreaterThanOrEqual(0);
  return css.slice(start, css.indexOf("}", start));
};
const PAPER = ".light, .paper, .print-sheet, textarea";

const h = React.createElement;
beforeEach(() => { vi.stubGlobal("React", React); });
afterEach(() => { cleanup(); vi.unstubAllGlobals(); });

describe("the palette", () => {
  it("is stage red on charcoal, and never the published TEDx or TED red", () => {
    expect(tokens.name).toBe("Stage Red and Charcoal");
    expect(tokens.dark).toMatchObject({
      bg: "#0B0A0B", surface: "#161213", "surface-2": "#221C1E", text: "#F6F1EA",
      primary: "#D42A1C", "primary-foreground": "#FFFFFF", "primary-hover": "#C41E16", "accent-text": "#FF6A5E",
    });
    expect(tokens.light).toMatchObject({ bg: "#F7F1E5", text: "#1C1614", primary: "#D42A1C", "accent-text": "#C41E16" });
    for (const theme of [tokens.dark, tokens.light, tokens.print]) {
      for (const hex of Object.values(theme)) expect(["#E62B1E", "#EB0028"]).not.toContain(hex.toUpperCase());
    }
  });
  it("defines the same tokens in charcoal, paper and print", () => {
    expect(Object.keys(tokens.light)).toEqual(Object.keys(tokens.dark));
    expect(Object.keys(tokens.print)).toEqual(Object.keys(tokens.dark));
  });
  it("keeps errors, warnings and success apart from the brand red", () => {
    for (const theme of [tokens.dark, tokens.light, tokens.print]) {
      const brand = [theme.primary, theme["primary-hover"], theme["accent-solid"], theme["accent-text"], theme["accent-outline"]];
      for (const k of ["danger-text", "danger-solid", "warning-text", "success-text", "success-solid", "focus"] as const) expect(brand, k).not.toContain(theme[k]);
    }
  });
  it("leaves no navy or gold in the app chrome", () => {
    const old = /#(D9A21B|E6B54A|A6780A|121A2B|0B1220|1A2438)\b/i;
    const walk = (dir: string): string[] => readdirSync(dir).flatMap((f) => { const p = join(dir, f); return statSync(p).isDirectory() ? walk(p) : [p]; });
    const files = [...walk("app"), ...walk("components")].filter((f) => /\.(tsx?|css|svg)$/.test(f));
    expect(files.length).toBeGreaterThan(50);
    expect(files.filter((f) => old.test(readFileSync(f, "utf8")))).toEqual([]);
  });
});

describe("the generated tokens.css", () => {
  it("matches tokens.json in every scope, with charcoal as the default", () => {
    const scopes: [string, Record<string, string>][] = [
      [rule(":root, .dark"), tokens.dark],
      [rule(PAPER), tokens.light],
      [rule(`:root, .dark, ${PAPER}`, css.indexOf("@media print")), tokens.print],
    ];
    for (const [body, theme] of scopes) for (const [k, v] of Object.entries(theme)) expect(body).toContain(`  --${k}: ${v};`);
    expect(scopes.map(([body]) => /color-scheme: (\w+);/.exec(body)?.[1])).toEqual(["dark", "light", "light"]);
  });
  it("paints text areas and print sheets as paper", () => {
    expect(css).toContain(".paper, .print-sheet, textarea { background: var(--bg); color: var(--text); }");
  });
  it("is the default the root layout asks for", () => {
    const layout = read("app/layout.tsx");
    expect(layout).toContain("className={`dark ${FONT_VARIABLE_CLASSES}`}");   // the font variables ride on the same element (P1-L5)
    expect(layout).toContain('themeColor: "#0B0A0B"');
  });
  it("gives the Quick Tour a dark scrim that does not follow the button label colour", () => {
    const tour = read("app/styles/tour.css");
    expect(tour).toContain("--tour-scrim: color-mix(in srgb, var(--scrim) 74%, transparent);");
    expect(tour).not.toContain("--accent-foreground");
  });
});

describe("the wordmark", () => {
  const LOGO_PLACES = ["app/page.tsx", "app/pricing/page.tsx", "app/onboarding/page.tsx", "app/(auth)/login/page.tsx", "components/AppShell.tsx"];
  it("reads One Big Talk, with One in the text colour and Big Talk in red", () => {
    render(h("a", { href: "/" }, h(Wordmark)));
    const link = screen.getByRole("link", { name: "One Big Talk" });
    expect(link.textContent).toBe("One Big Talk");
    const parts = [...link.querySelectorAll("[data-wordmark] > span")];
    expect(parts.map((s) => [s.textContent, s.className])).toEqual([["One", "text-[var(--text)]"], ["Big Talk", "text-[var(--accent-text)]"]]);
  });
  it("starts with the red circle, coloured by the surface and hidden from assistive tech", () => {
    const { container } = render(h(Wordmark));
    const mark = container.querySelector("[data-wordmark]")!.firstElementChild!;
    expect(mark.tagName.toLowerCase()).toBe("svg");
    expect(mark.getAttribute("aria-hidden")).toBe("true");
    expect(mark.querySelector("title")).toBeNull();
    const [ring, dot] = [...mark.querySelectorAll("circle")];
    expect([ring.getAttribute("stroke"), ring.getAttribute("fill")]).toEqual(["var(--accent-solid)", "none"]);
    expect(dot.getAttribute("fill")).toBe("var(--text)");
    // On charcoal and on paper the ring is the exact red of the favicon.
    expect([tokens.dark["accent-solid"], tokens.light["accent-solid"]]).toEqual(["#D42A1C", "#D42A1C"]);
    // Sized in em, so it follows the text-size setting with the words.
    expect(mark.getAttribute("class")).toMatch(/(^| )h-\[1em\] w-\[1em\]( |$)/);
  });
  it("draws the same circle as the favicon", () => {
    const { container } = render(h(Wordmark));
    const shape = (root: ParentNode) => [...root.querySelectorAll("circle")].map((c) => ["cx", "cy", "r", "stroke-width"].map((k) => c.getAttribute(k)));
    const icon = new DOMParser().parseFromString(read("app/icon.svg"), "image/svg+xml");
    expect(shape(icon)).toEqual([["32", "32", "17", "5"], ["32", "32", "7", null]]);
    expect(shape(container)).toEqual(shape(icon));
  });
  it("keeps the favicon as the red circle on charcoal", () => {
    expect(read("app/icon.svg").match(/#[0-9A-F]{6}/gi)).toEqual(["#0B0A0B", "#D42A1C", "#F6F1EA"]);
  });
  it("sets its own typeface, so no page can show it in another one", () => {
    const { container } = render(h(Wordmark));
    expect(container.querySelector("[data-wordmark]")!.getAttribute("style")).toContain("var(--font-display)");
    for (const f of LOGO_PLACES) expect(read(f), f).not.toContain("--font-display");
  });
  it("is the logo in the marketing, pricing, onboarding and login headers, and twice in the app shell", () => {
    const uses = (f: string) => read(f).split("<Wordmark />").length - 1;
    expect(LOGO_PLACES.map(uses)).toEqual([1, 1, 1, 1, 2]);
  });
  it("keeps the login back link, with the arrow left out of its name", () => {
    expect(read("app/(auth)/login/page.tsx")).toMatch(/<Link href="\/"[^>]*><span aria-hidden="true">←<\/span><Wordmark \/><\/Link>/);
  });
});

describe("the shared pieces", () => {
  it("fill primary and milestone buttons with stage red, darken them on hover, and keep danger separate", () => {
    render(h("div", null, h(Button, null, "Go"), h(Button, { variant: "milestone" }, "Lock"), h(Button, { variant: "danger" }, "Delete")));
    const cls = (name: string) => screen.getByRole("button", { name }).className;
    expect(cls("Go")).toContain("bg-[var(--primary)]");
    expect(cls("Go")).toContain("hover:bg-[var(--primary-hover)]");
    expect(cls("Lock")).toContain("hover:bg-[var(--primary-hover)]");
    expect(cls("Delete")).toContain("bg-[var(--danger-solid)]");
    expect(cls("Delete")).not.toContain("--primary");
  });
  it("keep solid red for actions: status badges and milestone cards use the soft tint", () => {
    render(h("div", null, h(StatusBadge, { status: "applied" }), h(Card, { milestone: true, "data-testid": "card" } as React.ComponentProps<typeof Card>)));
    expect(screen.getByText("Applied").className).toContain("bg-[var(--accent-soft)]");
    // One background only: with two, the order of the generated CSS decides, and the plain surface wins.
    expect(screen.getByTestId("card").className.match(/(?<![\w:-])bg-\S+/g)).toEqual(["bg-[var(--accent-soft)]"]);
  });
});
