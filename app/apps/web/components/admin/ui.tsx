import { Card } from "@onebigtalk/ui";

// Small shared pieces for the admin tables: a stat tile, a scrolling table wrapper, money and date formatting.
export const money = (cents: number | null | undefined, currency = "USD") => new Intl.NumberFormat("en-US", { style: "currency", currency, maximumFractionDigits: 2 }).format((cents ?? 0) / 100);
export const when = (iso: string | null | undefined) => {
  if (!iso) return "";
  const d = new Date(iso);
  return Number.isNaN(d.getTime()) ? "" : d.toLocaleDateString("en-GB", { day: "numeric", month: "short", year: "numeric", timeZone: "UTC" });
};
export const whenTime = (iso: string | null | undefined) => {
  if (!iso) return "";
  const d = new Date(iso);
  return Number.isNaN(d.getTime()) ? "" : `${d.toLocaleString("en-GB", { day: "numeric", month: "short", hour: "2-digit", minute: "2-digit", hour12: false, timeZone: "UTC" })} UTC`;
};

export function AdminError({ title, message = "Refresh to try again." }: { title: string; message?: string }) {
  return (
    <Card role="alert" className="border-[var(--danger-text)] bg-[var(--surface-2)]">
      <p className="t-compact font-medium text-[var(--danger-text)]">{title}</p>
      {message && <p className="mt-1 t-metadata text-[var(--text-secondary)]">{message}</p>}
    </Card>
  );
}

export function Stat({ label, value, note }: { label: string; value: string | number; note?: string }) {
  return <Card className="flex min-w-0 flex-col gap-1"><span className="t-label text-[var(--text-muted)]">{label}</span><span className="t-title tabular [overflow-wrap:anywhere]">{value}</span>{note && <span className="t-metadata text-[var(--text-secondary)]">{note}</span>}</Card>;
}
export function Table({ head, children, label, stickyFirstCol = false }: { head: string[]; children: React.ReactNode; label: string; stickyFirstCol?: boolean }) {
  return (
    <div className="relative w-full overflow-x-auto rounded-[var(--radius-card)] border border-[var(--border-subtle)]">
      <table className="w-full min-w-[640px] border-collapse t-compact" aria-label={label}>
        <thead>
          <tr className="bg-[var(--surface-2)] text-left">
            {head.map((h, i) => (
              <th
                key={h}
                scope="col"
                className={`px-3 py-2 t-label text-[var(--text-muted)]${stickyFirstCol && i === 0 ? " sticky left-0 z-10 bg-[var(--surface-2)] shadow-[1px_0_0_var(--border-subtle)]" : ""}`}
              >
                {h}
              </th>
            ))}
          </tr>
        </thead>
        <tbody>{children}</tbody>
      </table>
    </div>
  );
}
export const td = "px-3 py-2 align-top border-t border-[var(--border-subtle)]";
