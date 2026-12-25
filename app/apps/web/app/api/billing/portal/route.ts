import { NextResponse } from "next/server";
import { reportError } from "@/lib/errors/report";
import { currentUser } from "@/lib/supabase/server";
import { supabaseAdmin } from "@/lib/supabase/admin";
import { createPortalSession } from "@/lib/billing/checkout";
import { siteOrigin } from "@/lib/security/safePath";
import { preferredSubscription } from "@/lib/billing/subscription-selection";
import { isPaused } from "@/lib/billing/pause-rules";

// Change period, update card, cancel in two clicks: Stripe's Customer Portal, configured with no retention offers.
// While the plan is paused only canceling and updating the card open (P1-H1): an invoice raised during a pause is voided,
// so a change to six or twelve months made then would never be charged.
export async function POST(req: Request) {
  const user = await currentUser();
  if (!user) return NextResponse.json({ error: "NOT_AUTHENTICATED" }, { status: 401 });
  const { data: rows } = await supabaseAdmin().from("subscriptions").select("id,stripe_customer_id,status,paused_until,cancel_at,unpaid_period_end").eq("user_id", user.id).order("updated_at", { ascending: false });
  const data = preferredSubscription(rows ?? []);
  if (!data) return NextResponse.json({ error: "NO_SUBSCRIPTION" }, { status: 404 });
  try {
    // "Update card" asks for the card task by name (the plan page sends it); anything else opens what the state allows.
    const asked = await req.json().catch(() => null) as { task?: unknown } | null;
    // A paused plan, and one whose last renewal was not charged (A1-M1): a change of period would not be charged either.
    const restricted = isPaused(data.paused_until) || !!data.unpaid_period_end;
    // A plan that already has an end date, or a failed payment, leaves only the card to change.
    const only = asked?.task === "card" ? { task: "card" as const } : !restricted ? undefined : data.cancel_at || data.status === "past_due" ? { task: "card" as const } : { task: "cancel" as const, subscriptionId: data.id as string };
    return NextResponse.json({ url: await (only ? createPortalSession(data.stripe_customer_id, siteOrigin(req), only) : createPortalSession(data.stripe_customer_id, siteOrigin(req))) });
  } catch (e) {
    reportError(e, "billing_portal");
    return NextResponse.json({ error: "PORTAL_FAILED", message: "Could not open billing settings. Please try again." }, { status: 500 });
  }
}
