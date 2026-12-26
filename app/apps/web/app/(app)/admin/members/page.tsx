import { supabaseServer } from "@/lib/supabase/server";
import { MembersTable, type MemberRow } from "@/components/admin/MembersTable";
import { AdminError } from "@/components/admin/ui";
import { reportError } from "@/lib/errors/report";

export const dynamic = "force-dynamic";

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

// A2 Access and A3 Members in one screen: roles and access, plan assignment, the Talk Record timeline,
// allowance usage, prior-stages count and the 100-applications counter per member.
export default async function MembersPage({ searchParams }: { searchParams: Promise<{ q?: string; u?: string }> }) {
  const sp = await searchParams;
  const sb = await supabaseServer();
  const { data, error } = await sb.rpc("admin_members", { p_query: sp.q ?? null, p_limit: 200 });
  if (error) {
    reportError(error, "admin.members");
    return <AdminError title="Could not load members." message="A database request failed. Refresh to try again." />;
  }
  const rows = (data ?? []) as MemberRow[];
  // null: not loaded. Each part of the detail is kept or dropped on its own, so one failed request does not blank
  // the other, and a part that failed is shown as failed, never as "nothing there" (Codex audit, finding 52).
  let timeline: { at: string; kind: string; label: string }[] | null = null;
  let allowances: Record<string, number> | null = null;
  let detailError: string | null = null;
  if (sp.u) {
    if (!UUID_RE.test(sp.u)) {
      detailError = "That member ID is not valid.";
    } else {
      const [{ data: t, error: tErr }, { data: a, error: aErr }] = await Promise.all([
        sb.rpc("admin_member_timeline", { p_user: sp.u }),
        sb.rpc("admin_member_allowances", { p_user: sp.u }),
      ]);
      if (!tErr) timeline = (t ?? []) as { at: string; kind: string; label: string }[];
      if (!aErr) allowances = (a ?? {}) as Record<string, number>;
      if (tErr || aErr) {
        reportError(tErr ?? aErr, "admin.members.detail");
        detailError = tErr && aErr ? "Could not load member details. Refresh to try again."
          : tErr ? "Could not load this member's timeline. Refresh to try again."
          : "Could not load this member's allowances. Refresh to try again.";
      }
    }
  }
  return <MembersTable rows={rows} query={sp.q ?? ""} selected={sp.u ?? null} timeline={timeline} allowances={allowances} nowIso={new Date().toISOString()} detailError={detailError} />;
}
