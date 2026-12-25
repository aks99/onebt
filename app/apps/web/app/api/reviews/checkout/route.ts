import { NextResponse } from "next/server";
import { currentUser } from "@/lib/supabase/server";
import { CheckoutError, createAddonCheckout } from "@/lib/billing/checkout";
import { reportError } from "@/lib/errors/report";
import { siteOrigin } from "@/lib/security/safePath";

// Starts the Stripe Checkout for one of the two paid reviews. The reviews screen calls this route. It counts
// against the same hourly checkout limit as /api/billing/checkout, inside createAddonCheckout (ASTRA-31), which also
// refuses anyone who is not a paying member (403).
export async function POST(req: Request) {
  const user = await currentUser();
  if (!user?.email) return NextResponse.json({ error: "NOT_AUTHENTICATED" }, { status: 401 });
  let body: any;
  try { body = await req.json(); } catch { return NextResponse.json({ error: "INVALID" }, { status: 400 }); }
  const kind = body?.kind;
  if (kind !== "application_review" && kind !== "script_review") return NextResponse.json({ error: "INVALID" }, { status: 400 });
  const priceKey = kind === "application_review" ? "STRIPE_PRICE_ADDON_APPLICATION_REVIEW" : "STRIPE_PRICE_ADDON_SCRIPT_REVIEW";
  if (!process.env.STRIPE_SECRET_KEY || !process.env[priceKey])
    return NextResponse.json({ error: "stripe_not_configured", message: "Stripe checkout is not configured in this environment yet. Contact support or add Stripe keys to enable live $497 checkout." }, { status: 503 });
  try {
    return NextResponse.json(await createAddonCheckout(user.id, user.email, kind, siteOrigin(req)));
  } catch (e) {
    if (e instanceof CheckoutError) return NextResponse.json({ error: e.code, message: e.message }, { status: e.code === "RATE_LIMITED" ? 429 : e.code === "MEMBERSHIP_REQUIRED" ? 403 : 409 });
    reportError(e, "checkout", { kind });
    return NextResponse.json({ error: "CHECKOUT_FAILED", message: "That did not work. Nothing was charged. Try again." }, { status: 500 });
  }
}
