import type { UpNextItem } from "@/lib/journey/progress";
import { LinkCard } from "./links";

// Compact LinkCard padding. Where the list sits on each screen size is decided by TodayView (finding 55).
export function UpNext({ items }: { items: UpNextItem[] }) {
  if (items.length === 0) return null;
  return (
    <ul className="grid gap-2 lg:grid-cols-3 lg:gap-3" aria-label="Up next">
      {items.map((it) => (
        <li key={it.stage}>
          <LinkCard href={it.href} compact data-up-next={it.stage}>
            <span className="flex items-center gap-2">
              <span
                aria-hidden="true"
                className="flex h-6 w-6 shrink-0 items-center justify-center rounded-full border border-[var(--border)] text-[12px] font-medium text-[var(--text-muted)]"
              >
                {it.number}
              </span>
              <span className="t-body font-medium">
                <span className="sr-only">Stage {it.number}: </span>
                {it.label}
              </span>
            </span>
            <span className="t-compact text-[var(--text-secondary)]">{it.idea}</span>
            <span className="t-metadata text-[var(--text-muted)]">{it.note}</span>
          </LinkCard>
        </li>
      ))}
    </ul>
  );
}
