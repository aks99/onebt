import { supabaseServer } from "@/lib/supabase/server";
import { requireAdmin } from "@/lib/roles";
import { activePreviewRole } from "@/lib/preview/server";
import { aiActionLabel } from "@/lib/admin/labels";
import { AdminError, Stat, Table, money, td, when } from "@/components/admin/ui";
import { duplicatePriceSettings, missingSettings } from "@/lib/config/env";
import { priceSettingProblems } from "@/lib/billing/deps";
import { reportError } from "@/lib/errors/report";

export const dynamic = "force-dynamic";

// Everything that waits for a person, in one place: settings that are missing, money that does not add up, and work that
// stopped halfway (admin_billing_open_items and admin_workflow_health, migration 0040). Counts and ids, never content.
interface Pile { count?: number; oldest?: string | null }
const list = (v: unknown) => (Array.isArray(v) ? v : []) as Record<string, any>[];
const since = (p: Pile | undefined) => (p?.count && p.oldest ? `oldest from ${when(p.oldest)}` : "nothing waiting");
const words = (v: unknown) => String(v ?? "").replace(/_/g, " ");

export default async function AttentionPage() {
  await requireAdmin();
  const sb = await supabaseServer();
  // A no-login preview shows the sample data only, never this server's settings.
  const preview = !!(await activePreviewRole());
  const [{ data: open, error: openError }, { data: health, error: healthError }, prices] = await Promise.all([
    sb.rpc("admin_billing_open_items"), sb.rpc("admin_workflow_health"),
    preview || !process.env.STRIPE_SECRET_KEY ? [] : priceSettingProblems(),
  ]);
  if (openError || healthError) {
    reportError(openError ?? healthError, "admin.attention");
    return <AdminError title="Could not load this page." message="A database request failed. Refresh to try again." />;
  }
  const o = (open ?? {}) as Record<string, any>;
  const h = (health ?? {}) as Record<string, any>;
  const invoices = list(o.unmatched_invoices); const holds = list(o.stuck_seat_holds); const refunds = list(o.owed_refunds);
  const refusals = list(h.ai_refusals_7d); const emails = list(h.failed_emails_7d);
  const missing = preview ? [] : missingSettings();
  const settings = [
    ...missing.map((s) => ({ name: s.name, problem: `Not set. ${s.effect}` })),
    ...prices.filter((p) => p.problem !== "is not set").map((p) => ({ name: p.name, problem: `This price ${p.problem}.` })),
    ...(preview ? [] : duplicatePriceSettings()).map((names) => ({ name: names.join(" and "), problem: "These hold the same Stripe price. Each product needs its own." })),
  ];
  return (
    <div className="flex flex-col gap-6">
      <section aria-labelledby="settings" className="flex flex-col gap-2">
        <h2 id="settings" className="t-section">Settings</h2>
        {preview ? <p className="t-compact text-[var(--text-secondary)]">A preview does not show this site's settings.</p> : settings.length === 0 ? <p className="t-compact text-[var(--text-secondary)]">Every setting the live site needs is in place, and the prices match Stripe.</p> : (
          <Table head={["Setting", "What is wrong"]} label="Settings to fix">
            {settings.map((s) => <tr key={s.name + s.problem}><td className={`${td} break-all`}>{s.name}</td><td className={td}>{s.problem}</td></tr>)}
          </Table>
        )}
      </section>

      <section aria-labelledby="money" className="flex flex-col gap-3">
        <h2 id="money" className="t-section">Money</h2>
        <p className="t-compact text-[var(--text-secondary)]">Paid checkouts without a product, unpaid renewals and double subscriptions are on the Billing page.</p>
        {invoices.length + holds.length + refunds.length === 0 && <p className="t-compact">Nothing is waiting.</p>}
        {refunds.length > 0 && (
          <Table head={["Member", "Reason", "Refund at Stripe", "Since", "Checkout"]} label="Payments taken twice, with no confirmed refund">
            {refunds.map((r) => <tr key={r.id}><td className={td}>{r.email}</td><td className={td}>{r.reason ? words(r.reason) : "second payment for a plan"}</td><td className={td}>{r.refund_status ?? "none on record"}</td><td className={td}>{when(r.since)}</td><td className={`${td} break-all`}>{r.subscription_id ?? r.id}</td></tr>)}
          </Table>
        )}
        {refunds.length > 0 && <p className="t-compact text-[var(--text-secondary)]">These payments were taken twice. Look each one up in Stripe and refund it there if it has not gone back.</p>}
        {invoices.length > 0 && (
          <Table head={["Member", "Status", "Paid", "Created", "Invoice", "Subscription"]} label="Invoices with no subscription here">
            {invoices.map((i) => <tr key={i.id}><td className={td}>{i.email}</td><td className={td}>{words(i.status)}</td><td className={`${td} tabular`}>{money(i.amount_paid_cents)}</td><td className={td}>{when(i.created_at)}</td><td className={`${td} break-all`}>{i.id}</td><td className={`${td} break-all`}>{i.stripe_subscription_id ?? "not named"}</td></tr>)}
          </Table>
        )}
        {invoices.length > 0 && <p className="t-compact text-[var(--text-secondary)]">No subscription here explains these invoices. Send the subscription event again from Stripe (Developers, Events) and the invoice attaches itself.</p>}
        {holds.length > 0 && (
          <Table head={["Member", "Checkout", "Since"]} label="Founding seats and checkouts that should have ended">
            {holds.map((x) => <tr key={`${x.user_id}${x.checkout}`}><td className={td}>{x.email}</td><td className={`${td} break-all`}>{x.checkout ?? "none"}</td><td className={td}>{when(x.since)}</td></tr>)}
          </Table>
        )}
        {holds.length > 0 && <p className="t-compact text-[var(--text-secondary)]">The next checkout of any member asks Stripe about these and frees the seat when the answer is clear. One that stays here for a day needs a look in Stripe.</p>}
      </section>

      <section aria-labelledby="work" className="flex flex-col gap-3">
        <h2 id="work" className="t-section">Work that stopped halfway</h2>
        <div className="grid grid-cols-1 gap-3 sm:grid-cols-2 lg:grid-cols-4">
          <Stat label="Reviews past their due date" value={h.reviews?.overdue ?? 0} note="with the reviewer" />
          <Stat label="Reviews bought, nothing sent yet" value={h.reviews?.waiting_for_material ?? 0} note="bought more than three days ago" />
          <Stat label="Reviews returned, member not told" value={h.reviews?.returned_not_told ?? 0} note="the email has not gone out" />
          <Stat label="Script drafts left unfinished" value={h.interrupted_script_drafts?.count ?? 0} note={since(h.interrupted_script_drafts)} />
          <Stat label="Organizer requests" value={h.organizer_requests?.count ?? 0} note={since(h.organizer_requests)} />
          <Stat label="Event reports" value={h.event_reports?.count ?? 0} note={since(h.event_reports)} />
          <Stat label="Imports that never finished" value={h.imports?.unfinished ?? 0} note="in the last 30 days" />
          <Stat label="Last sheet sync" value={h.imports?.last_sheet_sync ? when(h.imports.last_sheet_sync) : "never"} note="runs every Monday" />
        </div>
        <Table head={["Tool", "Reason", "Times", "Members"]} label="Drafts and scores that failed or were refused in the last seven days">
          {refusals.map((r) => <tr key={`${r.action}${r.code}`}><td className={td}>{aiActionLabel(r.action)}</td><td className={td}>{words(r.code)}</td><td className={`${td} tabular`}>{r.times}</td><td className={`${td} tabular`}>{r.members}</td></tr>)}
          {refusals.length === 0 && <tr><td className={td} colSpan={4}>No drafting tool failed or refused in the last seven days.</td></tr>}
        </Table>
        <Table head={["Email", "Failed"]} label="Emails that failed in the last seven days">
          {emails.map((m) => <tr key={m.template}><td className={td}>{words(m.template)}</td><td className={`${td} tabular`}>{m.times}</td></tr>)}
          {emails.length === 0 && <tr><td className={td} colSpan={2}>No email failed in the last seven days.</td></tr>}
        </Table>
      </section>
    </div>
  );
}
