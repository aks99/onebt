import Link from "next/link";
import { PageViews } from "@/components/analytics/PageViews";
import type { Metadata, Viewport } from "next";
import { DISCLAIMER, PRODUCT_NAME } from "@/lib/product";
import { LEGAL_LINKS } from "@/lib/legal/content";
import { PreviewBanner } from "@/components/preview/PreviewBanner";
import { TEXT_SIZE_INIT_SCRIPT } from "@/lib/ui/textSize";
import { FONT_VARIABLE_CLASSES } from "./fonts";
import "./styles/globals.css";

export const metadata: Metadata = {
  title: PRODUCT_NAME,
  description: "Find one idea worth spreading, apply to the right independently organized TEDx events, write the talk in your words, know it cold, and launch it.",
};

// The browser bar and native controls follow the charcoal default.
export const viewport: Viewport = { themeColor: "#0B0A0B", colorScheme: "dark" };

export default function RootLayout({ children }: { children: React.ReactNode }) {
  return (
    <html lang="en" className={`dark ${FONT_VARIABLE_CLASSES}`} suppressHydrationWarning>
      <body>
        {/* Sets the chosen text size before the first paint. A script and not a server-side cookie read: reading the
            request here would make every public page dynamic. */}
        <script dangerouslySetInnerHTML={{ __html: TEXT_SIZE_INIT_SCRIPT }} />
        <PreviewBanner />
        <PageViews />
        {children}
        <footer className="t-metadata" style={{ padding: "24px 16px", color: "var(--text-muted)", background: "var(--bg)" }}>
          <p>{DISCLAIMER}</p>
          <nav aria-label="Legal" style={{ display: "flex", flexWrap: "wrap", gap: "4px 16px", marginTop: 8 }}>
            {LEGAL_LINKS.map((l) => <Link key={l.href} href={l.href} style={{ textDecoration: "underline" }}>{l.label}</Link>)}
          </nav>
        </footer>
      </body>
    </html>
  );
}
