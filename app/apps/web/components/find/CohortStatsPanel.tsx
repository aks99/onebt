import { Card } from "@onebigtalk/ui";
import { COHORT_EMPTY_COPY, type CohortRow } from "@/lib/phase2b-client";

// F1.3.10: aggregate outcomes by region, only for cohorts of 20+ members (enforced in the RPC).
export function CohortStatsPanel({ rows }: { rows: CohortRow[] }) {
  return (
    <Card className="flex flex-col gap-2">
      <h2 className="t-section">Cohort statistics</h2>
      {rows.length === 0 ? <p className="t-compact text-[var(--text-secondary)]">{COHORT_EMPTY_COPY}</p> : (
        <div className="w-full overflow-x-auto">
          <table className="w-full min-w-[420px] border-collapse t-compact" aria-label="Cohort statistics">
            <thead><tr className="text-left">{["Region", "Members", "Applications", "Accepted", "Acceptance rate"].map((h) => <th key={h} scope="col" className="px-2 py-2 t-label text-[var(--text-muted)]">{h}</th>)}</tr></thead>
            <tbody>{rows.map((r) => (
              <tr key={r.cohort_key} className="border-t border-[var(--border-subtle)]">
                <td className="px-2 py-2">{r.cohort_key}</td><td className="px-2 py-2 tabular">{r.member_count}</td><td className="px-2 py-2 tabular">{r.total_applications}</td>
                <td className="px-2 py-2 tabular">{r.accepted_count}</td><td className="px-2 py-2 tabular">{r.acceptance_rate == null ? "n/a" : `${Math.round(Number(r.acceptance_rate) * 100)}%`}</td>
              </tr>))}</tbody>
          </table>
        </div>
      )}
      <p className="t-metadata text-[var(--text-muted)]">Aggregates only. Past outcomes never guarantee acceptance anywhere.</p>
    </Card>
  );
}
