import { cx } from "@onebigtalk/ui";

// An error a member has to see: boxed, with a mark, so it does not depend on red text alone.
export function ErrorNote({ children, className }: { children: React.ReactNode; className?: string }) {
  return (
    <p role="alert" className={cx("flex gap-2 rounded-[var(--radius)] border border-[var(--danger-text)] p-3 t-compact text-[var(--danger-text)]", className)}>
      <span aria-hidden="true" className="font-medium">!</span>
      <span>{children}</span>
    </p>
  );
}
