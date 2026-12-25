import { supabaseServer } from "@/lib/supabase/server";
import { AdminError, Stat, Table, td } from "@/components/admin/ui";
import { CohortStatsPanel } from "@/components/find/CohortStatsPanel";
import { cohortRowsOrError } from "@/lib/phase2b-server";
import { planLabel } from "@/lib/admin/labels";
import { reportError } from "@/lib/errors/report";
import type { AdminReportsV2 } from "@/lib/phase2b-client";

export const dynamic = "force-dynamic";

const usd = (n: number) => `$${Number(n).toFixed(2)}`;

// A6 Reports: cohort outcome stats, churn by plan and billing period, allowance burn, event coverage. Aggregates only;
// cohort stats for members are shown only when the cohort is 20 or more (F1.3.10 rule), so small numbers stay private.
export default async function ReportsPage() {
  const sb = await supabaseServer();
  const [{ data, error }, { data: v2Data, error: v2Error }] = await Promise.all([sb.rpc("admin_reports"), sb.rpc("admin_reports_v2")]);
  if (error || v2Error) {
    reportError(error ?? v2Error, "admin.reports");
    return <AdminError title="Could not load admin reports." message="A database request failed. Refresh to try again." />;
  }
  const v2 = (v2Data ?? {}) as AdminReportsV2;
  const cohort = await cohortRowsOrError(sb);
  if (cohort.failed) reportError(cohort.error, "admin.reports.cohort");
  const fn = v2.funnel ?? {}; const ai = v2.ai_usage ?? {}; const byAction = ai.by_action ?? [];
  const r = (data ?? {}) as any;
  const o = r.outcomes ?? {}; const ev = r.event_coverage ?? {}; const burn = r.allowance_burn ?? {}; const churn = (r.churn ?? []) as any[]; const practice = r.practice_this_week ?? {};
  const cohortOk = Number(o.applied ?? 0) >= 20;
  return (
    <div className="flex flex-col gap-4">
      <div className="flex flex-wrap items-center justify-between gap-2"><p className="t-compact text-[var(--text-secondary)]">Aggregates only. No member-level data in this view.</p><a href="/api/admin/reports/export" className="inline-flex h-11 items-center rounded-[var(--radius)] border border-[var(--border-strong)] px-4 t-compact">Export CSV</a></div>
      <section className="flex flex-col gap-2">
        <h2 className="t-section">Member funnel</h2>
        <div className="grid grid-cols-2 gap-3 md:grid-cols-6">
          <Stat label="Total members" value={fn.total_members ?? 0} /><Stat label="Onboarded talks" value={fn.onboarded_talks ?? 0} /><Stat label="Ideas locked" value={fn.ideas_locked ?? 0} />
          <Stat label="Applied" value={fn.applied_members ?? fn.applied ?? 0} /><Stat label="Scripts locked" value={fn.scripts_locked ?? 0} /><Stat label="Published talks" value={fn.published_talks ?? 0} />
        </div>
      </section>
      <section className="flex flex-col gap-2">
        <h2 className="t-section">System usage & cost (last 30 days)</h2>
        <div className="grid grid-cols-2 gap-3 md:grid-cols-4"><Stat label="System calls" value={ai.calls_30d ?? 0} /><Stat label="Estimated cost" value={usd(ai.estimated_cost_usd_30d ?? 0)} /></div>
        <Table head={["Action", "Calls", "Cost"]} label="System usage by action">
          {byAction.map((a) => <tr key={a.action}><td className={td}>{a.action.replace(/_/g, " ")}</td><td className={`${td} tabular`}>{a.calls}</td><td className={`${td} tabular`}>{usd(a.cost_usd ?? 0)}</td></tr>)}
          {byAction.length === 0 && <tr><td className={td} colSpan={3}>No system usage recorded in the last 30 days.</td></tr>}
        </Table>
      </section>
      {/* A failed read is said here. An empty panel would read as "no cohort has reached the reporting threshold". */}
      {cohort.failed
        ? <AdminError title="Could not load cohort statistics." message="A database request failed, so no cohort figures are shown. Refresh to try again." />
        : <CohortStatsPanel rows={cohort.rows} />}
      <section className="flex flex-col gap-2">
        <h2 className="t-section">Application outcomes (cohort)</h2>
        {cohortOk ? (
          <div className="grid grid-cols-2 gap-3 md:grid-cols-5">
            <Stat label="Applied" value={o.applied} /><Stat label="Interview" value={o.interview} /><Stat label="Accepted" value={o.accepted} /><Stat label="Declined" value={o.declined} /><Stat label="Ready and sent" value={o.ready_sent} note="counts toward the 100" />
          </div>
        ) : <p className="t-compact text-[var(--text-secondary)]">{o.applied ?? 0} applications sent so far. Outcome rates show once the cohort reaches 20 (the same rule the member-facing cohort stats will use), so a handful of early results are not read as a trend.</p>}
        <p className="t-metadata text-[var(--text-muted)]">Applications sent to events discovered in-app: {r.discovered_in_app_pct ?? 0}% (Phase 3 target 60%).</p>
      </section>
      <section className="flex flex-col gap-2">
        <h2 className="t-section">Churn by plan and billing period</h2>
        <Table head={["Plan", "Period", "Subscriptions", "Canceled or expired", "Churn"]} label="Churn">
          {churn.map((c, i) => <tr key={i}><td className={td}>{planLabel(c.plan)}</td><td className={td}>{String(c.period ?? "").replace(/_/g, " ")}</td><td className={`${td} tabular`}>{c.total}</td><td className={`${td} tabular`}>{c.canceled}</td><td className={`${td} tabular`}>{c.churn_pct}%</td></tr>)}
          {churn.length === 0 && <tr><td className={td} colSpan={5}>No subscriptions yet.</td></tr>}
        </Table>
      </section>
      <div className="grid grid-cols-1 gap-4 lg:grid-cols-2">
        <section className="flex flex-col gap-2">
          <h2 className="t-section">Allowance burn this month</h2>
          <Table head={["Allowance", "Used of allowed"]} label="Allowance burn">
            {["idea_batches", "tailored_applications", "outlines", "script_drafts", "editing_passes"].map((k) => <tr key={k}><td className={td}>{k.replace(/_/g, " ")}</td><td className={`${td} tabular`}>{burn[`${k}_pct`] ?? 0}%</td></tr>)}
            <tr><td className={td}>members with an allowance row</td><td className={`${td} tabular`}>{burn.members_with_usage ?? 0}</td></tr>
          </Table>
        </section>
        <section className="flex flex-col gap-2">
          <h2 className="t-section">Event coverage</h2>
          <Table head={["Measure", "Value"]} label="Event coverage">
            <tr><td className={td}>events in the catalogue</td><td className={`${td} tabular`}>{ev.total ?? 0}</td></tr>
            <tr><td className={td}>verified by a curator</td><td className={`${td} tabular`}>{ev.verified ?? 0}</td></tr>
            <tr><td className={td}>with a known deadline</td><td className={`${td} tabular`}>{ev.with_deadline ?? 0} ({ev.deadline_coverage_pct ?? 0}%; Phase 3 target 60%)</td></tr>
            <tr><td className={td}>open calls now</td><td className={`${td} tabular`}>{ev.open_calls ?? 0}</td></tr>
            <tr><td className={td}>not verified for 60 days</td><td className={`${td} tabular`}>{ev.stale_60d ?? 0}</td></tr>
          </Table>
        </section>
      </div>
      <section className="flex flex-col gap-2">
        <h2 className="t-section">Practice this week (8.7)</h2>
        <p className="t-compact">{practice.runs ?? 0} timed runs by {practice.members_with_runs ?? 0} members since Monday. Target: three timed runs a week per paying member in Rehearse.</p>
      </section>
    </div>
  );
}
