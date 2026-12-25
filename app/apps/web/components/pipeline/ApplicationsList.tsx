import Link from "next/link";
import { Card, StatusBadge, daysLeftText } from "@onebigtalk/ui";
import type { BoardCard } from "./Board";
import { applicationStepText } from "@/lib/pipeline/steps";
import { ReopenButton } from "./ReopenButton";

const OPEN = ["planned", "researching", "drafting", "ready"];

// The plain view of the applications: one row each, in the order the page loaded them, with one way in.
export function ApplicationsList({ cards }: { cards: BoardCard[] }) {
  const days = (iso: string) => Math.ceil((new Date(iso + "T00:00:00Z").getTime() - Date.now()) / 86400000);
  const deadlineText = (iso: string) => { const d = days(iso); return d < 0 ? "Deadline passed" : d === 0 ? "Deadline is today" : `${daysLeftText(d)} to apply`; };
  return (
    <ul className="flex flex-col gap-3" aria-label="Your applications">
      {cards.map((k) => (
        <li key={k.id}>
          <Card className="flex flex-col gap-2 sm:flex-row sm:items-center sm:justify-between">
            <div className="flex min-w-0 flex-col gap-1">
              <div className="flex flex-wrap items-center gap-2"><span className="t-body font-medium">{k.name}</span>{k.parked ? <span className="inline-flex items-center gap-1 rounded-full border border-[var(--border-subtle)] bg-[var(--surface-2)] px-2 py-0.5 t-metadata font-medium text-[var(--text-secondary)]"><span aria-hidden="true">–</span>Parked</span> : <StatusBadge status={k.status} />}</div>
              {k.deadline && OPEN.includes(k.status) && <span className="t-compact text-[var(--text-secondary)]">{deadlineText(k.deadline)}</span>}
              <span className="t-compact text-[var(--text-secondary)]">{k.parked ? "Parked. It was never sent and does not use one of your 5 draft places." : applicationStepText(k.status)}</span>
            </div>
            {k.parked ? <div className="self-start sm:self-center"><ReopenButton appId={k.id} name={k.name} /></div> : null}
            <Link href={`/find/applications/${k.id}`} className="inline-flex min-h-11 items-center justify-center self-start rounded-[var(--radius)] border border-[var(--border-strong)] px-4 t-body font-medium sm:self-center">Continue<span className="sr-only"> with {k.name}</span></Link>
          </Card>
        </li>
      ))}
    </ul>
  );
}
