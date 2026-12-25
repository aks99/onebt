import { NextResponse } from "next/server";
import { currentUser, supabaseServer } from "@/lib/supabase/server";
import { readPlanState } from "@/lib/access";

// The signed-in member's own plan state, for the upgrade sheet (Gate): a paused plan gets the date and a way to
// resume, never prices (P1-M1). Own data only, never cached.
export const dynamic = "force-dynamic";
const NO_STORE = { "Cache-Control": "no-store" };

export async function GET() {
  const user = await currentUser();
  if (!user) return NextResponse.json({ error: "UNAUTHENTICATED" }, { status: 401, headers: NO_STORE });
  try {
    const state = await readPlanState(await supabaseServer(), user.id);
    return NextResponse.json(state, { headers: NO_STORE });
  } catch {
    return NextResponse.json({ error: "UNAVAILABLE" }, { status: 503, headers: NO_STORE });
  }
}
