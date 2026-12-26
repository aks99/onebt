"use client";

// Opens the browser's print dialog. The wrapper in ChecklistSheet carries .no-print, so the button never prints.
export function PrintButton() {
  return (
    <button type="button" onClick={() => window.print()} className="inline-flex min-h-11 items-center rounded-[var(--radius)] border border-[var(--border-strong)] bg-[var(--surface)] px-4 t-compact font-medium hover:bg-[var(--surface-2)]">
      Print this page
    </button>
  );
}
