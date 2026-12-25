// A draft from our system, folded away above the member's own box so it never pushes their words down the page.
// The caller decides whether it starts open (it should start closed when the draft is long).
export function DraftDisclosure({ title, summary, defaultOpen = false, children }: { title: string; summary: string; defaultOpen?: boolean; children: React.ReactNode }) {
  return (
    <details open={defaultOpen || undefined} className="rounded-[var(--radius)] border border-[var(--border)] bg-[var(--bg)] text-[var(--text)]">
      <summary className="flex min-h-11 cursor-pointer flex-wrap items-center gap-x-3 gap-y-1 px-3 py-2">
        <span className="t-label">From OneBigTalk: {title}</span>
        <span className="t-compact text-[var(--text-secondary)]">{summary}</span>
      </summary>
      <div className="border-t border-[var(--border)] p-3 t-compact">{children}</div>
    </details>
  );
}
