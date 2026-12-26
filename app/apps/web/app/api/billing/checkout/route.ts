import { reportError } from "@/lib/errors/report";
import { NextResponse } from "next/server";
import { currentUser } from "@/lib/supabase/server";
import { CheckoutError, createAddonCheckout, createPlanCheckout } from "@/lib/billing/checkout";
import { siteOrigin } from "@/lib/security/safePath";
import { isJsonObject } from "@/lib/security/json";

// Starts a Stripe Checkout. Logged-in members only, a few tries an hour, and the return address is the
// site's configured address, never the host header of the request. The hourly limit is counted once, inside
// the checkout functions, so this route and /api/reviews/checkout share it (ASTRA-31).
const STATUS: Partial<Record<CheckoutError["code"], number>> = { RATE_LIMITED: 429, CHECKOUT_UNCONFIRMED: 503, MEMBERSHIP_REQUIRED: 403, NOT_CONFIGURED: 503 };
export async function POST(req: Request) {
  const user = await currentUser();
  if (!user?.email) return NextResponse.json({ error: "NOT_AUTHENTICATED" }, { status: 401 });
  const raw = await req.text().catch(() => "");
  if (raw.length > 1_000) return NextResponse.json({ error: "INVALID" }, { status: 413 });
  let body: unknown;
  try { body = raw ? JSON.parse(raw) : {}; } catch { return NextResponse.json({ error: "INVALID" }, { status: 400 }); }
  if (!isJsonObject(body)) return NextResponse.json({ error: "INVALID" }, { status: 400 });
  const origin = siteOrigin(req);
  try {
    if (body.kind === "application_review" || body.kind === "script_review") {
      return NextResponse.json(await createAddonCheckout(user.id, user.email, body.kind, origin));
    }
    const period = (["monthly", "six_month", "twelve_month"] as const).find((p) => p === body.period) ?? "monthly";
    // The price the member chose. Without it (an old tab) only the period is checked.
    const tier = (["founding", "regular"] as const).find((t) => t === body.tier);
    return NextResponse.json(await createPlanCheckout(user.id, user.email, period, origin, tier));
  } catch (e) {
    if (e instanceof CheckoutError) return NextResponse.json({ error: e.code, message: e.message }, { status: STATUS[e.code] ?? 409 });
    reportError(e, "checkout", { kind: typeof body.kind === "string" ? body.kind : "plan" });
    return NextResponse.json({ error: "CHECKOUT_FAILED", message: "That did not work. Nothing was charged. Try again." }, { status: 500 });
  }
}
