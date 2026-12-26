import localFont from "next/font/local";

// The brand fonts, self-hosted (P1-L5). The files live in app/fonts and are bundled at build time, so a build needs no
// network and visitors' browsers never call a font service. All four are SIL Open Font Licence 1.1 (the licence
// text sits beside each file). Latin only, one variable file per face: weights are a range, so 400, 500 and 600 all come
// from the same file. No italic files: the only italic text is the press kit pull quotes, where the
// browser slants the upright face, and a preloaded italic would cost every page 50 KB. Fraunces is the weight axis only (headings use weight 600); its optical size stays at the font default.
//
// Each face is bound to a CSS variable on <html> (see app/layout.tsx), and the font tokens in styles/tokens.css read
// those variables, with system fonts behind them. Inter and Fraunces are above the fold on the first screen, so they are
// preloaded; the others load when first used. display: "swap" shows text at once in the fallback.
export const inter = localFont({
  src: [{ path: "./fonts/inter-latin-wght-normal.woff2", weight: "100 900", style: "normal" }],
  variable: "--font-face-inter",
  display: "swap",
  preload: true,
  adjustFontFallback: "Arial",
});

export const fraunces = localFont({
  src: [{ path: "./fonts/fraunces-latin-wght-normal.woff2", weight: "100 900", style: "normal" }],
  variable: "--font-face-fraunces",
  display: "swap",
  preload: true,
  adjustFontFallback: "Times New Roman",
});

export const newsreader = localFont({
  src: [{ path: "./fonts/newsreader-latin-wght-normal.woff2", weight: "200 800", style: "normal" }],
  variable: "--font-face-newsreader",
  display: "swap",
  preload: false,
  adjustFontFallback: "Times New Roman",
});

export const geistMono = localFont({
  src: [{ path: "./fonts/geist-mono-latin-wght-normal.woff2", weight: "100 900", style: "normal" }],
  variable: "--font-face-geist-mono",
  display: "swap",
  preload: false,
  adjustFontFallback: false,
});

/** The class names that put all four font variables on <html>. */
export const FONT_VARIABLE_CLASSES = [inter.variable, fraunces.variable, newsreader.variable, geistMono.variable].join(" ");
