import { stagesDoneText, type PillarProgress } from "@/lib/journey/progress";
import { LinkCard } from "./links";

export function PillarCards({ items }: { items: PillarProgress[] }) {
  return (
    <ul className="grid gap-2.5 sm:grid-cols-2 sm:gap-3 lg:grid-cols-1" aria-label="Your workspace">
      {items.map((p) => (
        <li key={p.key}>
          <LinkCard href={p.href} data-pillar={p.key}>
            <span className="flex items-center gap-2 t-body font-medium">
              <span aria-hidden="true">{p.glyph}</span>
              {p.label}
            </span>
            <span className="t-compact text-[var(--text-secondary)]">{p.idea}</span>
            <span data-progress={`pillar-${p.key}`} className="t-metadata tabular text-[var(--text-muted)]">
              {stagesDoneText(p.done, p.total)}
            </span>
          </LinkCard>
        </li>
      ))}
    </ul>
  );
}
