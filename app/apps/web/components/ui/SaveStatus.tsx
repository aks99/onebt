import { cx } from "@onebigtalk/ui";

export type SaveState = "idle" | "saving" | "saved" | "error";

// The one way a screen says that work was saved without a Save button. It stays on "✓ Saved" until the next edit, so a
// member who looks up late still sees it. Always in the page, so screen readers announce the change, and always one line
// tall: a save starts as the member leaves a field, often to press a button, and the words must not move that button.
export function SaveStatus({ state, savedText = "✓ Saved", errorText = "Not saved. Check your connection and try again.", className }: { state: SaveState; savedText?: string; errorText?: string; className?: string }) {
  return (
    <span role="status" data-save-status={state}
      className={cx("inline-block min-h-5 t-compact", state === "error" ? "text-[var(--danger-text)]" : state === "saved" ? "text-[var(--success-text)]" : "text-[var(--text-secondary)]", className)}>
      {state === "saving" ? "Saving…" : state === "saved" ? savedText : state === "error" ? errorText : ""}
    </span>
  );
}
