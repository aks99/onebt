import { NextResponse } from "next/server";
import { currentUser } from "@/lib/supabase/server";
import { supabaseAdmin } from "@/lib/supabase/admin";
import { currentRole } from "@/lib/roles";

export async function POST(req: Request, { params }: { params: Promise<{ claimId: string }> }) {
  const user = await currentUser();
  if (!user) return NextResponse.json({ error: "NOT_AUTHENTICATED" }, { status: 401 });
  const role = (await currentRole())?.role;
  if (role !== "curator" && role !== "admin") return NextResponse.json({ error: "FORBIDDEN" }, { status: 403 });
  const id = (await params).claimId;
  if (!/^[0-9a-f-]{36}$/i.test(id)) return NextResponse.json({ error: "INVALID_ID" }, { status: 400 });
  let body: any;
  try { body = await req.json(); } catch { return NextResponse.json({ error: "INVALID" }, { status: 400 }); }
  if (!["approved", "rejected"].includes(body?.decision) || (body.review_note !== undefined && (typeof body.review_note !== "string" || body.review_note.length > 2000))) return NextResponse.json({ error: "INVALID" }, { status: 400 });

  const db = supabaseAdmin();
  const claim = await db.from("organizer_claims").select("id,event_id,proposed_updates").eq("id", id).maybeSingle();
  if (claim.error) return NextResponse.json({ error: "LOAD_FAILED" }, { status: 500 });
  if (!claim.data) return NextResponse.json({ error: "NOT_FOUND" }, { status: 404 });
  const { data, error } = await db.from("organizer_claims").update({ status: body.decision, reviewed_by: user.id, reviewed_at: new Date().toISOString(), review_note: body.review_note ?? null }).eq("id", id).eq("status", "pending").select("*").maybeSingle();
  if (error) return NextResponse.json({ error: "UPDATE_FAILED" }, { status: 500 });
  if (!data) return NextResponse.json({ error: "ALREADY_DECIDED" }, { status: 409 });

  const proposed = claim.data.proposed_updates ?? {};
  const updates: Record<string, unknown> = {};
  if (body.decision === "approved") {
    if (proposed.call_status !== undefined) updates.application_status = proposed.call_status;
    if (proposed.application_deadline !== undefined) updates.application_deadline = proposed.application_deadline;
    if (proposed.application_url !== undefined) updates.form_url = proposed.application_url;
    if (proposed.public_contact_email !== undefined) updates.public_contact_email = proposed.public_contact_email;
    if (Object.keys(updates).length) {
      const eventResult = await db.from("events").update(updates).eq("id", claim.data.event_id);
      if (eventResult.error) return NextResponse.json({ error: "EVENT_UPDATE_FAILED" }, { status: 500 });
    }
  }
  const audit = await db.from("audit_log").insert({ actor_id: user.id, actor_role: role, action: `organizer_claim_${body.decision}`, resource_type: "organizer_claim", resource_id: id, details: { event_id: claim.data.event_id, fields: Object.keys(updates) } });
  if (audit.error) return NextResponse.json({ error: "AUDIT_FAILED" }, { status: 500 });
  return NextResponse.json({ ok: true, claim: data });
}
