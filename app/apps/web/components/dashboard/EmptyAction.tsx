import { RowLink } from "./links";

// An empty state: what is missing, then the action that fills it.
export function EmptyAction({
  children,
  href,
  action,
}: {
  children: React.ReactNode;
  href: string;
  action: string;
}) {
  return (
    <div data-empty className="flex flex-col gap-1">
      <p className="t-compact text-[var(--text-secondary)]">{children}</p>
      <RowLink href={href}>{action}</RowLink>
    </div>
  );
}
