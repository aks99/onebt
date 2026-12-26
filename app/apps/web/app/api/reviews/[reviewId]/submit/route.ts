import { NextResponse } from "next/server";
import { currentUser, supabaseServer } from "@/lib/supabase/server";
import { supabaseAdmin } from "@/lib/supabase/admin";
import { businessDaysFrom } from "@/lib/reviews/sla";
import { notifyMember } from "@/lib/email/notify";
import { hasReadableText } from "@/lib/reviews-ui";
import { REVIEW_LIMITS, firstTooLong } from "@/lib/reviews/limits";
import { PRICING } from "@/lib/product";

const uuid = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;
export async function POST(req: Request, { params }: { params: Promise<{ reviewId: string }> }) {
  const user = await currentUser();
  if (!user) return NextResponse.json({ error: "NOT_AUTHENTICATED" }, { status: 401 });
  const { reviewId } = await params;
  if (!uuid.test(reviewId)) return NextResponse.json({ error: "INVALID_ID" }, { status: 400 });
  let body: any;
  try { body = await req.json(); } catch { return NextResponse.json({ error: "INVALID" }, { status: 400 }); }
  // A39 A2-L7: a text that is too long is answered with the field and its limit, not a general failure.
  const long = body && typeof body === "object" && !Array.isArray(body) ? firstTooLong({ submission_text: body.submission_text, submission_notes: body.submission_notes }) : null;
  if (long) return NextResponse.json(long, { status: 400 });
  if (!body || typeof body !== "object" || Array.isArray(body) || (body.application_id !== undefined && !uuid.test(body.application_id)) || (body.script_version_id !== undefined && !uuid.test(body.script_version_id)) || typeof (body.submission_notes ?? "") !== "string" || (body.submission_notes ?? "").length > REVIEW_LIMITS.submission_notes || typeof (body.submission_text ?? "") !== "string" || (body.submission_text ?? "").length > REVIEW_LIMITS.submission_text) return NextResponse.json({ error: "INVALID" }, { status: 400 });
  const db = await supabaseServer();
  const existing = await db.from("reviews").select("status, application_id, script_version_id").eq("id", reviewId).eq("user_id", user.id).maybeSingle();
  if (existing.error || !existing.data) return NextResponse.json({ error: "NOT_FOUND" }, { status: 404 });
  if (existing.data.status !== "purchased") return NextResponse.json({ error: "ALREADY_SUBMITTED" }, { status: 409 });
  const applicationId = body.application_id ?? existing.data.application_id;
  const scriptVersionId = body.script_version_id ?? existing.data.script_version_id;
  const submissionText = body.submission_text?.trim() ?? "";
  // The same rule the database applies: punctuation or spaces alone are not text (P1-L9).
  if (!hasReadableText(submissionText) && !applicationId && !scriptVersionId) {
    return NextResponse.json({ error: "SUBMISSION_REQUIRED", message: "Paste the text or choose an application or script to review." }, { status: 400 });
  }
  const now = new Date();
  const admin = supabaseAdmin();
  const { data, error } = await admin.from("reviews").update({
    application_id: applicationId, script_version_id: scriptVersionId,
    submission_notes: body.submission_notes ?? "", submission_text: submissionText,
    status: "in_progress", submitted_at: now.toISOString(), due_at: businessDaysFrom(now, PRICING.addons.slaBusinessDays),
  }).eq("id", reviewId).eq("user_id", user.id).eq("status", "purchased").select("*").maybeSingle();
  if (error?.message?.includes("SUBMISSION_EMPTY")) return NextResponse.json({ error: "SUBMISSION_REQUIRED", message: "There is nothing to read yet. Paste the text, or choose an application or script that has some written." }, { status: 400 });
  if (error?.code === "23503") return NextResponse.json({ error: "INVALID_REFERENCE" }, { status: 400 });
  if (error) return NextResponse.json({ error: "UPDATE_FAILED" }, { status: 500 });
  if (!data) return NextResponse.json({ error: "ALREADY_SUBMITTED" }, { status: 409 });
  // ASTRA-29: the review clock starts now, so this is the moment the member is given a date. It is the date
  // just stored, never one counted from the purchase. The submission stands whether or not the mail goes out.
  if ((data.kind === "application_review" || data.kind === "script_review") && typeof data.due_at === "string") {
    await notifyMember(admin, user.id, { kind: "review_submitted", addon: data.kind, dueOn: data.due_at }).catch(() => undefined);
  }
  return NextResponse.json({ ok: true, review: data });
}
