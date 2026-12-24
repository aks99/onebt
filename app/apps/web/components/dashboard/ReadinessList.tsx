import type { ReadinessItem } from "@/lib/journey/progress";
import { RowLink } from "./links";

// Every readiness row (both complete and incomplete) stays clickable so members can reopen any artifact directly.
export function ReadinessList({ items }: { items: ReadinessItem[] }) {
  return (
    <ul className="grid grid-cols-1 gap-x-4 t-compact sm:grid-cols-2">
      {items.map((it) => {
        const body = (
          <span className="flex items-center gap-2">
            <span aria-hidden="true" className={it.ok ? "text-[var(--success-text)]" : "text-[var(--text-muted)]"}>
              {it.ok ? "✓" : "○"}
            </span>
            <span className={it.ok ? undefined : "text-[var(--text-secondary)]"}>{it.label}</span>
            <span className="sr-only">{it.ok ? "done" : "not yet"}</span>
          </span>
        );
        return (
          <li key={it.key} data-ready={it.ok ? "yes" : "no"}>
            <RowLink href={it.href} className="t-compact">
              {body}
            </RowLink>
          </li>
        );
      })}
    </ul>
  );
}
