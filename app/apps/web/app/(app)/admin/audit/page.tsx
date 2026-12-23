import { supabaseServer } from "@/lib/supabase/server";
import { Table, td } from "@/components/admin/ui";
import { readableDateTime } from "@/lib/dates";
import { auditActionLabel, auditDetails, auditLookups, auditResource, type AuditNames } from "@/lib/admin/labels";

export const dynamic = "force-dynamic";

// Audit: every admin write, newest first. Details never hold draft content or secrets (12.3).
// The log stores ids; the screen shows the member's email or the event's name and a plain action label.
// The full id stays one hover away (and in the row for copying) because support work sometimes needs it.
export default async function AuditPage() {
  const sb = await supabaseServer();
  const { data } = await sb.rpc("admin_audit", { p_limit: 200 });
  const rows = (data ?? []) as { id: number; at: string; actor_email: string | null; actor_role: string | null; action: string; resource_type: string; resource_id: string | null; details: Record<string, unknown> }[];
  const ids = auditLookups(rows);
  let names: AuditNames = { users: {}, events: {}, owners: {} };
  if (rows.length) {
    // Admin-only lookup (migration 0029). If it is not there yet the screen still works, with short ids.
    const { data: found } = await sb.rpc("admin_audit_names", { p_users: ids.users, p_events: ids.events, p_ideas: ids.ideas, p_scripts: ids.scripts, p_script_versions: ids.scriptVersions, p_reviews: ids.reviews, p_claims: ids.claims });
    if (found) names = { users: (found as any).users ?? {}, events: (found as any).events ?? {}, owners: (found as any).owners ?? {} };
  }
  return (
    <Table head={["When", "Who", "Action", "What", "Details"]} label="Audit log">
      {rows.map((r) => {
        const res = auditResource(r, names); const details = auditDetails(r.details, names);
        return (
          <tr key={r.id}>
            <td className={`${td} whitespace-nowrap`}>{readableDateTime(r.at)}</td>
            <td className={td}>{r.actor_email ?? "system"}{r.actor_role ? ` (${r.actor_role})` : ""}</td>
            <td className={td}><span title={r.action}>{auditActionLabel(r.action)}</span></td>
            <td className={td}>{res.text}{res.id && <details className="t-metadata text-[var(--text-muted)]"><summary className="cursor-pointer">id</summary><code className="break-all text-[12px]">{res.id}</code></details>}</td>
            <td className={td}>{details.length === 0 ? <span className="text-[var(--text-muted)]">none</span> : <ul className="flex flex-col gap-0.5">{details.map((d) => <li key={d.label}><span className="text-[var(--text-muted)]">{d.label}:</span> {d.value}</li>)}</ul>}</td>
          </tr>
        );
      })}
      {rows.length === 0 && <tr><td className={td} colSpan={5}>Nothing audited yet.</td></tr>}
    </Table>
  );
}
