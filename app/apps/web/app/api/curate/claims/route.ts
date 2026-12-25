import { NextResponse } from "next/server";
import { currentUser, supabaseServer } from "@/lib/supabase/server";
import { currentRole } from "@/lib/roles";
import { CURATE_PAGE_SIZE, requestSearchFilter } from "@/lib/catalogue/organizers";
import { pageNumber, searchPattern } from "@/lib/catalogue/search";

// Pending claims, searched and paged on the server like the organizers list. ?status=all also returns decided ones.
export async function GET(req: Request) {
  if (!await currentUser()) return NextResponse.json({ error: "NOT_AUTHENTICATED" }, { status: 401 });
  const role = (await currentRole())?.role;
  if (role !== "curator" && role !== "admin") return NextResponse.json({ error: "FORBIDDEN" }, { status: 403 });
  const url = new URL(req.url);
  const q = url.searchParams.get("q") ?? "";
  const page = pageNumber(url.searchParams.get("page"));
  const db = await supabaseServer();
  let query = db.from("organizer_claims").select("*,events(id,name,city,country_code,event_date,ted_event_url,public_contact_email)", { count: "exact" });
  if (url.searchParams.get("status") !== "all") query = query.eq("status", "pending");
  const p = searchPattern(q);
  if (p) {
    const { data: named } = await db.from("events").select("id").ilike("name", `%${p}%`).limit(50);
    query = query.or(requestSearchFilter(q, ["claimant_name", "claimant_email", "claimant_role"], ((named ?? []) as { id: string }[]).map((e) => e.id))!);
  }
  // Oldest first: the claim that has waited longest is the one to answer first.
  const from = (page - 1) * CURATE_PAGE_SIZE;
  const { data, count, error } = await query.order("created_at", { ascending: true }).range(from, from + CURATE_PAGE_SIZE - 1);
  return error ? NextResponse.json({ error: "LOAD_FAILED" }, { status: 500 }) : NextResponse.json({ claims: data ?? [], total: count ?? (data ?? []).length, page, pageSize: CURATE_PAGE_SIZE });
}
