import { NextResponse } from "next/server";
import { currentUser, supabaseServer } from "@/lib/supabase/server";

// P2-M6: the member has opened a returned review, so the "ready to read" card on Today goes away. Only the owner can
// mark it (mark_review_opened checks the owner), so a coach or admin looking at it never marks it read.
const uuid = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;
export async function POST(_req: Request, { params }: { params: Promise<{ reviewId: string }> }) {
  const user = await currentUser();
  if (!user) return NextResponse.json({ error: "NOT_AUTHENTICATED" }, { status: 401 });
  const { reviewId } = await params;
  if (!uuid.test(reviewId)) return NextResponse.json({ error: "INVALID_ID" }, { status: 400 });
  const { error } = await (await supabaseServer()).rpc("mark_review_opened", { p_review: reviewId });
  // Not a problem for the member: the card stays until it works. Nothing is shown.
  if (error) return NextResponse.json({ error: "UPDATE_FAILED" }, { status: 500 });
  return NextResponse.json({ ok: true });
}
