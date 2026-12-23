import { NextResponse } from "next/server";
import { currentUser, supabaseServer } from "@/lib/supabase/server";
import { supabaseAdmin } from "@/lib/supabase/admin";
import { businessDaysFrom } from "@/lib/reviews/sla";

const uuid = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;
export async function POST(req: Request, { params }: { params: Promise<{ reviewId: string }> }) {
  const user = await currentUser();
  if (!user) return NextResponse.json({ error: "NOT_AUTHENTICATED" }, { status: 401 });
  const { reviewId } = await params;
  if (!uuid.test(reviewId)) return NextResponse.json({ error: "INVALID_ID" }, { status: 400 });
  let body: any;
  try { body = await req.json(); } catch { return NextResponse.json({ error: "INVALID" }, { status: 400 }); }
  if (!body || typeof body !== "object" || Array.isArray(body) || (body.application_id !== undefined && !uuid.test(body.application_id)) || (body.script_version_id !== undefined && !uuid.test(body.script_version_id)) || typeof (body.submission_notes ?? "") !== "string" || (body.submission_notes ?? "").length > 4000 || typeof (body.submission_text ?? "") !== "string" || (body.submission_text ?? "").length > 40000) return NextResponse.json({ error: "INVALID" }, { status: 400 });
  const db = await supabaseServer();
  let referenceValid = false;
  for (const [field, table] of [["application_id", "applications"], ["script_version_id", "script_versions"]] as const) {
    if (!body[field]) continue;
    const q = await db.from(table).select("id").eq("id", body[field]).eq("user_id", user.id).maybeSingle();
    if (!q.data) return NextResponse.json({ error: "INVALID_REFERENCE" }, { status: 400 });
    referenceValid = true;
  }
  if (!String(body.submission_text ?? "").trim() && !referenceValid) return NextResponse.json({ error: "SUBMISSION_REQUIRED", message: "Paste the text or choose an application or script to review." }, { status: 400 });
  const existing = await db.from("reviews").select("*").eq("id", reviewId).eq("user_id", user.id).maybeSingle();
  if (existing.error || !existing.data) return NextResponse.json({ error: "NOT_FOUND" }, { status: 404 });
  if (existing.data.status !== "purchased") return NextResponse.json({ error: "ALREADY_SUBMITTED" }, { status: 409 });
  const { data, error } = await supabaseAdmin().from("reviews").update({ application_id: body.application_id ?? existing.data.application_id, script_version_id: body.script_version_id ?? existing.data.script_version_id, submission_notes: body.submission_notes ?? "", submission_text: body.submission_text?.trim() ?? "", status: "in_progress", submitted_at: new Date().toISOString(), due_at: businessDaysFrom(new Date(), 5) }).eq("id", reviewId).eq("user_id", user.id).eq("status", "purchased").select("*").maybeSingle();
  return error ? NextResponse.json({ error: "UPDATE_FAILED" }, { status: 500 }) : !data ? NextResponse.json({ error: "ALREADY_SUBMITTED" }, { status: 409 }) : NextResponse.json({ ok: true, review: data });
}
