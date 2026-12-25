import { NextResponse } from "next/server";
import { currentUser } from "@/lib/supabase/server";
import { supabaseAdmin } from "@/lib/supabase/admin";
import { currentRole } from "@/lib/roles";
import { reportError } from "@/lib/errors/report";
import { validateFulfillmentPayload } from "@/lib/reviews/sla";
import { notifyReviewReady } from "@/lib/email/notify";
import { firstTooLong } from "@/lib/reviews/limits";

// Returns a paid review to the member. The review and its audit entry are written in one database
// transaction (fulfill_review, migration 0033), so neither exists without the other (ASTRA-30). Sending the
// same review again succeeds and puts back an audit entry that is missing; sending a different one for a
// review already returned is refused. The member is then emailed that it is ready, once per review (P2-M6). An email that
// fails does not undo the review: the daily run sends it again.
const REFUSALS: Record<string, { status: number; message?: string }> = {
  NOT_FOUND: { status: 404 },
  NOT_IN_PROGRESS: { status: 409, message: "This review is not waiting to be returned. Refresh the list to see where it stands." },
  ALREADY_RETURNED_DIFFERENT: { status: 409, message: "This review was already returned with different notes. The member has those. Nothing was changed." },
};

export async function POST(req: Request, { params }: { params: Promise<{ reviewId: string }> }) {
  const user = await currentUser();
  if (!user) return NextResponse.json({ error: "NOT_AUTHENTICATED" }, { status: 401 });
  if ((await currentRole())?.role !== "admin") return NextResponse.json({ error: "FORBIDDEN" }, { status: 403 });
  const reviewId = (await params).reviewId;
  if (!/^[0-9a-f-]{36}$/i.test(reviewId)) return NextResponse.json({ error: "INVALID_ID" }, { status: 400 });
  let raw: unknown;
  try { raw = await req.json(); } catch { raw = null; }
  // A39 A2-L7: a text that is too long is answered with the field and its limit.
  const long = raw && typeof raw === "object" && !Array.isArray(raw) ? firstTooLong({ organizer_eyes: (raw as Record<string, unknown>).organizer_eyes, next_step: (raw as Record<string, unknown>).next_step }) : null;
  if (long) return NextResponse.json(long, { status: 400 });
  const payload = validateFulfillmentPayload(raw);
  if (!payload) return NextResponse.json({ error: "INVALID" }, { status: 400 });
  const db = supabaseAdmin();
  const { data, error } = await db.rpc("fulfill_review", {
    p_review: reviewId, p_reviewer: user.id,
    p_notes: { organizer_eyes: payload.organizer_eyes, edits: payload.edits, next_step: payload.next_step },
    p_rubric: payload.rubric ?? null,
  });
  if (error) {
    const code = Object.keys(REFUSALS).find((c) => String(error.message ?? "").startsWith(c));
    if (code) return NextResponse.json({ error: code, ...(REFUSALS[code].message ? { message: REFUSALS[code].message } : {}) }, { status: REFUSALS[code].status });
    // The transaction rolled back: the review is still in progress and can be sent again.
    reportError(error, "review_fulfill", { code: error.code });
    return NextResponse.json({ error: "UPDATE_FAILED", message: "The review was not saved. Nothing was sent to the member. Please try again." }, { status: 500 });
  }
  const result = (data ?? {}) as { review?: { id?: string; user_id?: string; kind?: "application_review" | "script_review"; returned_at?: string | null }; already?: boolean };
  if (!result.review) {
    reportError(new Error("fulfill_review returned no review"), "review_fulfill");
    return NextResponse.json({ error: "UPDATE_FAILED", message: "The review was not saved. Nothing was sent to the member. Please try again." }, { status: 500 });
  }
  const done = result.review;
  const mail = done.user_id && done.kind ? await notifyReviewReady(db, { userId: done.user_id, reviewId: done.id ?? reviewId, addon: done.kind, returnedOn: new Date(done.returned_at ?? Date.now()).toISOString().slice(0, 10) }) : { sent: false };
  return NextResponse.json({ ok: true, emailed: mail.sent, review: result.review, already: !!result.already });
}
