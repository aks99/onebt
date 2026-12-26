import { supabaseServer } from "@/lib/supabase/server";
import { planLabel } from "@/lib/admin/labels";
import { AdminError, Stat, Table, money, td, when } from "@/components/admin/ui";
import { PRICING } from "@/lib/product";
import { reportError } from "@/lib/errors/report";

export const dynamic = "force-dynamic";

// A7 Billing: subscriptions by period, founding flags and the seat counter, invoices with Stripe Tax, refunds,
// disputes, dunning (past due), the $497 add-ons with their review SLA. Refunds themselves are issued in Stripe;
// the webhook writes them back here.
//
// ASTRA-27 (admin_billing, migration 0033): refunds are counted in the month they were made, whatever month
// the invoice is from; money lost to a dispute is shown apart from money refunded, and both come off revenue;
// a member Stripe is charging for more than one plan is called out at the top.
const invoiceStatus = (status: unknown) => String(status ?? "").replace(/_/g, " ");
export default async function BillingPage() {
  const sb = await supabaseServer();
  const { data, error } = await sb.rpc("admin_billing");
  if (error) {
    reportError(error, "admin.billing");
    return <AdminError title="Could not load billing data." message="A database request failed. Refresh to try again." />;
  }
  const b = (data ?? {}) as any;
  const subs = (b.subscriptions ?? []) as any[]; const inv = (b.invoices ?? []) as any[]; const addons = (b.addons ?? []) as any[];
  const overlapping = (Array.isArray(b.overlapping_subscriptions) ? b.overlapping_subscriptions : []) as any[];
  // A1-H3 and A1-M1. Two lists for a person to act on. Shown only when there is something in them.
  const unmatched = (Array.isArray(b.unmatched_checkouts) ? b.unmatched_checkouts : []) as any[];
  const unpaidRenewals = (Array.isArray(b.unpaid_renewals) ? b.unpaid_renewals : []) as any[];
  return (
    <div className="flex flex-col gap-4">
      {unmatched.length > 0 && (
        <section className="flex flex-col gap-2">
          <h2 className="t-section text-[var(--danger-text)]">Paid, but no product matched</h2>
          <p className="t-compact text-[var(--text-secondary)]">These were paid at Stripe, but their price is not one the app knows. Nothing was given to the member. Stripe keeps sending them. Fix the price setting and each one is applied by itself, then leaves this list.</p>
          <Table head={["Member", "Kind", "Price", "Amount", "Tries", "First seen", "Last seen", "Stripe id"]} label="Paid checkouts with no matching product">
            {unmatched.map((u) => <tr key={u.id}><td className={td}>{u.email}</td><td className={td}>{u.kind}</td><td className={td}>{u.price_id}</td><td className={`${td} tabular`}>{money(u.amount_cents)}</td><td className={`${td} tabular`}>{u.attempts}</td><td className={td}>{when(u.first_seen_at)}</td><td className={td}>{when(u.last_seen_at)}</td><td className={td}>{u.id}</td></tr>)}
          </Table>
        </section>
      )}
      {unpaidRenewals.length > 0 && (
        <section className="flex flex-col gap-2">
          <h2 className="t-section">Renewals nobody paid</h2>
          <p className="t-compact text-[var(--text-secondary)]">The subscription still runs at Stripe, but its last renewal was voided or never collected. Access ends on the day shown. The member sees a notice and can write to support.</p>
          <Table head={["Member", "Status", "Period", "Access until", "Unpaid period ends", "Subscription"]} label="Renewals nobody paid">
            {unpaidRenewals.map((r) => <tr key={r.id}><td className={td}>{r.email}</td><td className={td}>{String(r.status ?? "").replace(/_/g, " ")}</td><td className={td}>{String(r.period ?? "").replace(/_/g, " ")}</td><td className={td}>{when(r.covered_until)}</td><td className={td}>{when(r.unpaid_period_end)}</td><td className={td}>{r.id}</td></tr>)}
          </Table>
        </section>
      )}
      {overlapping.length > 0 && (
        <div role="alert" className="flex flex-col gap-2 rounded-[var(--radius-card)] border border-[var(--border-subtle)] bg-[var(--surface-2)] p-3 t-compact text-[var(--danger-text)]">
          <p className="font-medium">{overlapping.length === 1 ? "One member is" : `${overlapping.length} members are`} being charged for more than one subscription.</p>
          <ul className="flex flex-col gap-1">
            {overlapping.map((o) => <li key={o.user_id}>{o.email}: {(Array.isArray(o.subscriptions) ? o.subscriptions : []).join(", ")}</li>)}
          </ul>
          <p className="text-[var(--text-secondary)]">A second subscription that is less than a day old is canceled and refunded automatically. Anything still listed here was left for you: cancel the extra one in Stripe and refund what it took.</p>
        </div>
      )}
      <div className="grid grid-cols-2 gap-3 md:grid-cols-5">
        <Stat label="Founding seats left" value={`${b.founding_seats_remaining ?? 0} of ${PRICING.founding.seats}`} note="the pricing page shows this same count" />
        <Stat label="Revenue this month" value={money(b.revenue_this_month_cents)} note="paid invoices less refunds and lost disputes" />
        <Stat label="Stripe Tax this month" value={money(b.tax_this_month_cents)} />
        <Stat label="Refunds this month" value={money(b.refunds_this_month_cents)} note="refunded this month, whatever month the invoice is from" />
        <Stat label="Disputes this month" value={money(b.disputes_this_month_cents)} note="lost, or withdrawn while the dispute is open" />
      </div>
      <section className="flex flex-col gap-2">
        <h2 className="t-section">Subscriptions</h2>
        <Table head={["Member", "Status", "Plan", "Period", "Founding", "Amount", "Monthly value", "Period ends", "Cancels"]} label="Subscriptions">
          {subs.map((s) => <tr key={s.id} className={s.status === "past_due" ? "bg-[var(--surface-2)]" : undefined}><td className={td}>{s.email}</td><td className={td}>{String(s.status ?? "").replace(/_/g, " ")}{s.status === "past_due" ? " (dunning)" : ""}</td><td className={td}>{planLabel(s.plan)}</td><td className={td}>{String(s.period).replace(/_/g, " ")}</td><td className={td}>{s.founding ? "founding" : ""}</td><td className={`${td} tabular`}>{money(s.amount_cents)}</td><td className={`${td} tabular`}>{money(s.monthly_cents)}</td><td className={td}>{when(s.period_end)}</td><td className={td}>{when(s.cancel_at) || when(s.canceled_at)}</td></tr>)}
          {subs.length === 0 && <tr><td className={td} colSpan={9}>No subscriptions yet. Stripe test-mode purchases appear here through the webhook.</td></tr>}
        </Table>
      </section>
      <section className="flex flex-col gap-2">
        <h2 className="t-section">Add-ons ($497 reviews) and their SLA</h2>
        <Table head={["Member", "Kind", "Amount", "Purchased", "Review status", "Due", "Refunded"]} label="Add-ons">
          {addons.map((a) => <tr key={a.id}><td className={td}>{a.email}</td><td className={td}>{String(a.kind).replace(/_/g, " ")}</td><td className={`${td} tabular`}>{money(a.amount_cents)}</td><td className={td}>{when(a.purchased_at)}</td><td className={td}>{String(a.review_status ?? "").replace(/_/g, " ")}</td><td className={td}>{a.review_status === "purchased" ? "after submission" : when(a.due_at)}</td><td className={td}>{when(a.refunded_at)}</td></tr>)}
          {addons.length === 0 && <tr><td className={td} colSpan={7}>No add-on purchases yet.</td></tr>}
        </Table>
      </section>
      <section className="flex flex-col gap-2">
        <h2 className="t-section">Invoices</h2>
        <Table head={["Member", "Paid", "Tax", "Refunded", "Disputed", "Status", "Paid on", "Stripe"]} label="Invoices">
          {inv.map((i) => <tr key={i.id} className={i.status === "disputed" ? "bg-[var(--surface-2)]" : undefined}><td className={td}>{i.email}</td><td className={`${td} tabular`}>{money(i.amount_paid_cents)}</td><td className={`${td} tabular`}>{money(i.tax_cents)}</td><td className={`${td} tabular`}>{money(i.refunded_cents)}</td><td className={`${td} tabular`}>{money(i.disputed_cents)}</td><td className={td}>{invoiceStatus(i.status)}</td><td className={td}>{when(i.paid_at)}</td><td className={td}>{i.url ? <a href={i.url} className="underline" target="_blank" rel="noreferrer">invoice</a> : ""}</td></tr>)}
          {inv.length === 0 && <tr><td className={td} colSpan={8}>No invoices yet.</td></tr>}
        </Table>
      </section>
    </div>
  );
}
