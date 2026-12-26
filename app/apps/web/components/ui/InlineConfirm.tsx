"use client";
import { Button } from "@onebigtalk/ui";

// A question next to the button that raised it, in place of the browser's own dialog: larger text, the page stays
// readable behind it, and the answers say what they do.
export function InlineConfirm({ question, yes, no, onYes, onNo, busy = false }: { question: string; yes: string; no: string; onYes: () => void; onNo: () => void; busy?: boolean }) {
  return (
    <div role="group" aria-label="Confirm" className="flex flex-wrap items-center gap-2 rounded-[var(--radius)] border border-[var(--border-strong)] bg-[var(--surface-2)] p-3 t-compact">
      <span role="status" className="basis-full">{question}</span>
      <Button size="sm" loading={busy} onClick={onYes}>{yes}</Button>
      <Button size="sm" variant="ghost" disabled={busy} onClick={onNo}>{no}</Button>
    </div>
  );
}
