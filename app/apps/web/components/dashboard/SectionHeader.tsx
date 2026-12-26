export function SectionHeader({
  title,
  note,
  children,
}: {
  title: string;
  note?: string;
  children?: React.ReactNode;
}) {
  return (
    <div className="flex flex-wrap items-baseline justify-between gap-x-4 gap-y-1">
      <h2 className="t-section">{title}</h2>
      {note && <p className="t-compact text-[var(--text-muted)]">{note}</p>}
      {children}
    </div>
  );
}
