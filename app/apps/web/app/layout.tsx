import Link from "next/link";
import { PageViews } from "@/components/analytics/PageViews";
import type { Metadata } from "next";
import { DISCLAIMER, PRODUCT_NAME } from "@/lib/product";
import { LEGAL_LINKS } from "@/lib/legal/content";
import { PreviewBanner } from "@/components/preview/PreviewBanner";
import "./styles/globals.css";

export const metadata: Metadata = {
  title: PRODUCT_NAME,
  description: "Find one idea worth spreading, apply to the right independently organized TEDx events, write the talk in your words, know it cold, and launch it.",
};

export default function RootLayout({ children }: { children: React.ReactNode }) {
  return (
    <html lang="en" className="light">
      <body>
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
