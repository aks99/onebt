import { reportError } from "@/lib/errors/report";
import { NextResponse } from "next/server";
import { currentUser } from "@/lib/supabase/server";
import { supabaseAdmin } from "@/lib/supabase/admin";
import { CheckoutError, createAddonCheckout, createPlanCheckout } from "@/lib/billing/checkout";
import { LIMITS, underLimit } from "@/lib/security/rateLimit";
import { siteOrigin } from "@/lib/security/safePath";
import { isJsonObject } from "@/lib/security/json";

// Starts a Stripe Checkout. Logged-in members only, a few tries an hour, and the return address is the
// site's configured address, never the host header of the request.
export async function POST(req: Request) {
  const user = await currentUser();
  if (!user?.email) return NextResponse.json({ error: "NOT_AUTHENTICATED" }, { status: 401 });
  const raw = await req.text().catch(() => "");
  if (raw.length > 1_000) return NextResponse.json({ error: "INVALID" }, { status: 413 });
  let body: unknown;
  try { body = raw ? JSON.parse(raw) : {}; } catch { return NextResponse.json({ error: "INVALID" }, { status: 400 }); }
  if (!isJsonObject(body)) return NextResponse.json({ error: "INVALID" }, { status: 400 });
  if (!(await underLimit(supabaseAdmin(), "checkout", user.id, LIMITS.checkoutPerMember)))
    return NextResponse.json({ error: "RATE_LIMITED", message: "That is a lot of checkouts in one hour. Try again later. Nothing was charged." }, { status: 429 });
  const origin = siteOrigin(req);
  try {
    if (body.kind === "application_review" || body.kind === "script_review") {
      return NextResponse.json(await createAddonCheckout(user.id, user.email, body.kind, origin));
    }
    const period = (["monthly", "six_month", "twelve_month"] as const).find((p) => p === body.period) ?? "monthly";
    return NextResponse.json(await createPlanCheckout(user.id, user.email, period, origin));
  } catch (e) {
    if (e instanceof CheckoutError) return NextResponse.json({ error: e.code, message: e.message }, { status: e.code === "CHECKOUT_UNCONFIRMED" ? 503 : 409 });
    reportError(e, "checkout", { kind: typeof body.kind === "string" ? body.kind : "plan" });
    return NextResponse.json({ error: "CHECKOUT_FAILED", message: "That did not work. Nothing was charged. Try again." }, { status: 500 });
  }
}
