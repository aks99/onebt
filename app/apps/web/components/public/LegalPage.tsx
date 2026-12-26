import Link from "next/link";
import { PRODUCT_NAME } from "@/lib/product";
import { DRAFT_NOTICE, LEGAL_LINKS, type LegalDoc } from "@/lib/legal/content";

// One layout for the six legal pages. Plain and readable. The draft notice shows only for pages that are still drafts (isDraft).
export function LegalPage({ doc }: { doc: LegalDoc }) {
  return (
    <main className="mx-auto flex w-full max-w-2xl flex-col gap-6 px-4 py-10">
      {doc.isDraft && <p role="note" className="t-metadata rounded-[var(--radius)] border border-[var(--border)] bg-[var(--surface-2)] p-2 text-[var(--text-muted)]">{DRAFT_NOTICE}</p>}
      <header className="flex flex-col gap-2">
        <Link href="/" className="inline-flex min-h-11 items-center self-start t-compact text-[var(--text-secondary)] hover:text-[var(--text)]">← {PRODUCT_NAME}</Link>
        <h1 className="t-page-title">{doc.title}</h1>
        {doc.summary && <p className="t-body text-[var(--text-secondary)]">{doc.summary}</p>}
      </header>
      {doc.sections.map((s, si) => (
        <section key={`${si}-${s.heading}`} className="flex flex-col gap-2">
          {s.heading && <h2 className="t-section">{s.heading}</h2>}
          {s.paragraphs.map((p, i) => <p key={i} className="t-body">{p}</p>)}
        </section>
      ))}
      <nav aria-label="Legal documents" className="t-compact flex flex-wrap gap-x-4 gap-y-1 text-[var(--text-secondary)]">
        {LEGAL_LINKS.map((l) => <Link key={l.href} href={l.href} className="inline-flex min-h-11 items-center underline">{l.label}</Link>)}
      </nav>
    </main>
  );
}
