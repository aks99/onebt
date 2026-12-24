import { NextResponse } from "next/server";
import { reportError } from "@/lib/errors/report";
import { currentUser } from "@/lib/supabase/server";
import { supabaseAdmin } from "@/lib/supabase/admin";
import { createPortalSession } from "@/lib/billing/checkout";
import { siteOrigin } from "@/lib/security/safePath";
import { preferredSubscription } from "@/lib/billing/subscription-selection";

// Change period, update card, cancel in two clicks: Stripe's Customer Portal, configured with no retention offers.
export async function POST(req: Request) {
  const user = await currentUser();
  if (!user) return NextResponse.json({ error: "NOT_AUTHENTICATED" }, { status: 401 });
  const { data: rows } = await supabaseAdmin().from("subscriptions").select("stripe_customer_id,status").eq("user_id", user.id).order("updated_at", { ascending: false });
  const data = preferredSubscription(rows ?? []);
  if (!data) return NextResponse.json({ error: "NO_SUBSCRIPTION" }, { status: 404 });
  try {
    return NextResponse.json({ url: await createPortalSession(data.stripe_customer_id, siteOrigin(req)) });
  } catch (e) {
    reportError(e, "billing_portal");
    return NextResponse.json({ error: "PORTAL_FAILED", message: "Could not open billing settings. Please try again." }, { status: 500 });
  }
}
