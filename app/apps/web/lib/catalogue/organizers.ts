import type { SupabaseClient } from "@supabase/supabase-js";
import type { OrganizerRow } from "@/components/curate/CuratorControls";
import { ORGANIZER_PAGE_SIZE, organizerSearchFilter } from "./search";

// One page of the organizer removal screen, searched on the server (A2-M29): by name, website domain, external id or id.
// Every organizer can be reached, however many there are. `what` names the read that failed.
export async function loadOrganizerPage(db: SupabaseClient, q: string, page: number): Promise<{ ok: true; rows: OrganizerRow[]; total: number } | { ok: false; what: string }> {
  const from = (page - 1) * ORGANIZER_PAGE_SIZE;
  let query = db.from("organizers").select("id, name, website_domain, city, country_code, removal_requested_at, removal_due_at", { count: "exact" });
  const filter = organizerSearchFilter(q);
  if (filter) query = query.or(filter);
  const { data: orgs, count: total, error: orgsErr } = await query.order("removal_requested_at", { ascending: false, nullsFirst: false }).order("name").order("id").range(from, from + ORGANIZER_PAGE_SIZE - 1);
  if (orgsErr) return { ok: false, what: "organizers" };
  const orgList = (orgs ?? []) as any[];
  const orgIds = orgList.map((o) => o.id);
  const { data: contacts, error: contactsErr } = orgIds.length
    ? await db.from("organizer_contacts").select("organizer_id, public_contact_email, public_contact_role, contact_source_url, contact_seen_at, lawful_basis_note").in("organizer_id", orgIds)
    : { data: [] as any[], error: null };
  if (contactsErr) return { ok: false, what: "organizer contacts" };
  const count = new Map<string, number>();
  if (orgIds.length) {
    const pageSize = 1000;
    for (let start = 0; ; start += pageSize) {
      const { data: evs, error: evsErr } = await db.from("events").select("organizer_id").eq("expired", false).in("organizer_id", orgIds).range(start, start + pageSize - 1);
      if (evsErr) return { ok: false, what: "organizer event counts" };
      for (const e of evs ?? []) if (e.organizer_id) count.set(e.organizer_id, (count.get(e.organizer_id) ?? 0) + 1);
      if ((evs ?? []).length < pageSize) break;
    }
  }
  const contactBy = new Map((contacts ?? []).map((c: any) => [c.organizer_id, c]));
  const rows: OrganizerRow[] = orgList.map((o) => ({ ...o, contact: (contactBy.get(o.id) as any) ?? null, events: count.get(o.id) ?? 0 }));
  return { ok: true, rows, total: total ?? rows.length };
}
