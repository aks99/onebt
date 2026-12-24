import { NextResponse } from "next/server";
import { currentUser } from "@/lib/supabase/server";
import { supabaseAdmin } from "@/lib/supabase/admin";
import { currentRole } from "@/lib/roles";
import { reportError } from "@/lib/errors/report";
import { validateFulfillmentPayload } from "@/lib/reviews/sla";

// Returns a paid review to the member. The review and its audit entry are written in one database
// transaction (fulfill_review, migration 0033), so neither exists without the other (ASTRA-30). Sending the
// same review again succeeds and puts back an audit entry that is missing; sending a different one for a
// review already returned is refused.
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
  let payload;
  try { payload = validateFulfillmentPayload(await req.json()); } catch { payload = null; }
  if (!payload) return NextResponse.json({ error: "INVALID" }, { status: 400 });
  const { data, error } = await supabaseAdmin().rpc("fulfill_review", {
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
  const result = (data ?? {}) as { review?: unknown; already?: boolean };
  if (!result.review) {
    reportError(new Error("fulfill_review returned no review"), "review_fulfill");
    return NextResponse.json({ error: "UPDATE_FAILED", message: "The review was not saved. Nothing was sent to the member. Please try again." }, { status: 500 });
  }
  return NextResponse.json({ ok: true, review: result.review, already: !!result.already });
}
