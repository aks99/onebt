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
  if (!body || !["approved", "rejected"].includes(body.decision) || (body.review_note !== undefined && (typeof body.review_note !== "string" || body.review_note.length > 2000))) return NextResponse.json({ error: "INVALID" }, { status: 400 });
  const admin = supabaseAdmin();
  // The event the claim named when it was sent. A merge since then moves a pending claim to the event that was kept,
  // and approving applies the changes there (A2-M28).
  const { data: before } = await admin.from("organizer_claims").select("event_id").eq("id", id).maybeSingle();
  const { data, error } = await admin.rpc("decide_organizer_claim", { p_claim: id, p_actor: user.id, p_decision: body.decision, p_review_note: body.review_note ?? null });
  if (error) {
    if (error.message.includes("CLAIM_NOT_FOUND")) return NextResponse.json({ error: "NOT_FOUND" }, { status: 404 });
    if (error.message.includes("CLAIM_ALREADY_DECIDED")) return NextResponse.json({ error: "ALREADY_DECIDED", message: "Someone already decided this claim. The list will refresh." }, { status: 409 });
    if (error.message.includes("CLAIM_EVENT_REQUIRED")) return NextResponse.json({ error: "EVENT_REQUIRED" }, { status: 409 });
    if (error.message.includes("CLAIM_EVENT_NOT_FOUND")) return NextResponse.json({ error: "EVENT_NOT_FOUND", message: "The event for this claim could not be found, so nothing was applied." }, { status: 409 });
    return NextResponse.json({ error: "DECISION_FAILED" }, { status: 500 });
  }
  const decided = (data ?? null) as { event_id?: string | null } | null;
  const asked = (before as { event_id?: string | null } | null)?.event_id ?? null;
  const appliedTo = decided?.event_id ?? asked;
  if (body.decision === "approved" && asked && appliedTo && asked !== appliedTo) {
    const { data: ev } = await admin.from("events").select("name").eq("id", appliedTo).maybeSingle();
    const name = (ev as { name?: string | null } | null)?.name ?? "another event";
    return NextResponse.json({ ok: true, claim: data, movedToEvent: { id: appliedTo, name }, message: `Approved. The event in this claim was merged into ${name}, so the changes were applied to ${name}.` });
  }
  return NextResponse.json({ ok: true, claim: data });
}
