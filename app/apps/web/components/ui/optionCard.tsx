import { cx } from "@onebigtalk/ui";

// One look for "this option is picked", never by color alone: a dark border, a heavier outline, bold text and a check.
export function optionCardClass(selected: boolean, className?: string) {
  return cx(
    "min-h-11 rounded-[var(--radius)] border p-3 text-left",
    selected
      ? "border-[var(--text)] bg-[var(--surface-2)] font-[500]! shadow-[inset_0_0_0_1px_var(--text)]"
      : "border-[var(--border)] hover:bg-[var(--surface-2)]",
    className,
  );
}

/** The check in front of the picked option's label. Screen readers already hear the option's checked or pressed state. */
export function SelectedMark({ selected }: { selected: boolean }) {
  return selected ? <span aria-hidden="true" data-selected-mark>✓ </span> : null;
}
