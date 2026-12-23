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
  const { data, error } = await supabaseAdmin().rpc("decide_organizer_claim", { p_claim: id, p_actor: user.id, p_decision: body.decision, p_review_note: body.review_note ?? null });
  if (error) {
    if (error.message.includes("CLAIM_NOT_FOUND")) return NextResponse.json({ error: "NOT_FOUND" }, { status: 404 });
    if (error.message.includes("CLAIM_ALREADY_DECIDED")) return NextResponse.json({ error: "ALREADY_DECIDED" }, { status: 409 });
    if (error.message.includes("CLAIM_EVENT_REQUIRED")) return NextResponse.json({ error: "EVENT_REQUIRED" }, { status: 409 });
    return NextResponse.json({ error: "DECISION_FAILED" }, { status: 500 });
  }
  return NextResponse.json({ ok: true, claim: data });
}
