import Link from "next/link";
import { usDate } from "@onebigtalk/ui";
import type { ChecklistStep } from "@/lib/journey/checklist";

// The printable checklist, drawn from plain props so it can be tested and printed with no server call.
// Boxes are bordered spans, not backgrounds, so they still print when the browser drops background graphics.
const PRINT_CSS = `@media print { nav, header, aside, footer, .no-print { display: none !important; } body { background: #fff; color: #000; } [data-app-shell] { min-height: 0 !important; background: #fff !important; } #main { max-width: none !important; padding: 0 !important; } .print-sheet { font-size: 12pt; line-height: 1.4; color: #000; } .print-card { break-inside: avoid; border: 1px solid #000; padding: 10pt; margin-bottom: 8pt; } .print-box { border: 1.5pt solid #000; width: 14pt; height: 14pt; } @page { margin: 16mm; } }`;

function Box({ done }: { done: boolean }) {
  return (
    <span data-box={done ? "done" : "open"} className="print-box mt-1 inline-flex h-5 w-5 shrink-0 items-center justify-center border-2 border-[var(--text)] t-compact leading-none">
      <span aria-hidden="true">{done ? "✓" : ""}</span>
      <span className="sr-only">{done ? "Done" : "Not done yet"}</span>
    </span>
  );
}

export interface ChecklistSheetProps {
  steps: ChecklistStep[];
  today: string; // an ISO day, passed in so the sheet never reads the clock
  started: boolean; // false when there is no talk yet
  loadError: boolean;
  here: { number: number; plain: string } | null; // null when every step is done
  next: { title: string; minutes: number } | null;
}

export function ChecklistSheet({ steps, today, started, loadError, here, next }: ChecklistSheetProps) {
  return (
    <div className="print-sheet mx-auto max-w-3xl" data-checklist>
      <style>{PRINT_CSS}</style>
      <div className="no-print mb-4 flex flex-wrap items-center justify-between gap-2">
        <Link href="/journey" className="inline-flex min-h-11 items-center t-compact underline">Back to Journey</Link>
        <p className="t-compact text-[var(--text-secondary)]">Use your browser's print dialog (Ctrl or Cmd and P).</p>
      </div>
      <h1 className="t-title">My One Big Talk checklist</h1>
      <div className="mt-2 flex flex-col gap-1 t-body" data-checklist-status>
        {!started ? (
          <p>You have not started yet.</p>
        ) : loadError ? (
          <p>Your progress could not be loaded right now, so the boxes are empty. Tick them by hand.</p>
        ) : here ? (
          <>
            <p>Today: Step {here.number} of {steps.length}, {here.plain}.</p>
            {next && <p>Your next step: {next.title} (about {next.minutes} {next.minutes === 1 ? "minute" : "minutes"})</p>}
          </>
        ) : (
          <p>All {steps.length} steps are done.</p>
        )}
      </div>
      <ol className="mt-4 flex flex-col gap-3">
        {steps.map((s) => (
          <li key={s.stage} data-step={s.number} className="print-card rounded-[var(--radius)] border border-[var(--border)] p-4">
            <div className="flex items-start gap-3">
              <Box done={s.done} />
              <div className="min-w-0 flex-1">
                <h2 className="t-section">Step {s.number}: {s.plain}</h2>
                <p className="t-body text-[var(--text-secondary)]">{s.idea}</p>
              </div>
            </div>
            {s.note ? (
              <p className="t-body mt-2 pl-8">{s.note}</p>
            ) : (
              <ul className="mt-2 flex flex-col gap-2 pl-8">
                {s.items.map((it) => (
                  <li key={it.text} className="flex items-start gap-3 t-body">
                    <Box done={it.done} />
                    <span className="min-w-0 flex-1">{it.text}</span>
                  </li>
                ))}
              </ul>
            )}
          </li>
        ))}
      </ol>
      <p className="t-compact mt-4 text-[var(--text-secondary)]">Printed {usDate(today)}</p>
    </div>
  );
}
