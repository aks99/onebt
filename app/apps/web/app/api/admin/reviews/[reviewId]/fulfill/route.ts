import { NextResponse } from "next/server";
import { currentUser } from "@/lib/supabase/server";
import { supabaseAdmin } from "@/lib/supabase/admin";
import { currentRole } from "@/lib/roles";
import { validateFulfillmentPayload } from "@/lib/reviews/sla";

export async function POST(req: Request, { params }: { params: Promise<{ reviewId: string }> }) {
  const user = await currentUser();
  if (!user) return NextResponse.json({ error: "NOT_AUTHENTICATED" }, { status: 401 });
  if ((await currentRole())?.role !== "admin") return NextResponse.json({ error: "FORBIDDEN" }, { status: 403 });
  const reviewId = (await params).reviewId;
  if (!/^[0-9a-f-]{36}$/i.test(reviewId)) return NextResponse.json({ error: "INVALID_ID" }, { status: 400 });
  let payload;
  try { payload = validateFulfillmentPayload(await req.json()); } catch { payload = null; }
  if (!payload) return NextResponse.json({ error: "INVALID" }, { status: 400 });
  const db = supabaseAdmin();
  const { data, error } = await db.from("reviews").update({ status: "returned", returned_at: new Date().toISOString(), reviewer_id: user.id, notes: { organizer_eyes: payload.organizer_eyes, edits: payload.edits, next_step: payload.next_step }, rubric: payload.rubric ?? null }).eq("id", reviewId).eq("status", "in_progress").select("*").maybeSingle();
  if (error) return NextResponse.json({ error: "UPDATE_FAILED" }, { status: 500 });
  if (!data) {
    const exists = await db.from("reviews").select("id").eq("id", reviewId).maybeSingle();
    return exists.data ? NextResponse.json({ error: "NOT_IN_PROGRESS" }, { status: 409 }) : NextResponse.json({ error: "NOT_FOUND" }, { status: 404 });
  }
  const audit = await db.from("audit_log").insert({ actor_id: user.id, actor_role: "admin", action: "review_fulfilled", resource_type: "review", resource_id: reviewId, details: { reviewer_id: user.id } });
  if (audit.error) return NextResponse.json({ error: "AUDIT_FAILED" }, { status: 500 });
  return NextResponse.json({ ok: true, review: data });
}
