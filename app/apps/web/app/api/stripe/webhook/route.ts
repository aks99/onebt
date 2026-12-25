import { reportError } from "@/lib/errors/report";
import { NextResponse } from "next/server";
import { realDeps, stripe } from "@/lib/billing/deps";
import { handleStripeEvent } from "@/lib/billing/webhook";

export const runtime = "nodejs";

// Verifies the Stripe signature, then applies the event once. Duplicate deliveries return 200 and change nothing.
export async function POST(req: Request) {
  // Without the secret no event can be checked. A 500 is an alert, and Stripe sends the event again later; a 400 here
  // looked like a forged request and every payment was lost quietly.
  const secret = process.env.STRIPE_WEBHOOK_SECRET;
  if (!secret) {
    reportError(new Error("STRIPE_WEBHOOK_SECRET is not set"), "stripe_webhook");
    return NextResponse.json({ error: "webhook not configured" }, { status: 500 });
  }
  const sig = req.headers.get("stripe-signature");
  if (!sig) return NextResponse.json({ error: "missing signature" }, { status: 400 });
  const raw = await req.text();
  let event;
  try { event = stripe().webhooks.constructEvent(raw, sig, secret); }
  catch { return NextResponse.json({ error: "bad signature" }, { status: 400 }); }
  try {
    const result = await handleStripeEvent(event as any, realDeps());
    if (result.note === "event is already processing") return NextResponse.json(result, { status: 409 });
    return NextResponse.json(result);
  } catch (e) {
    // A 500 makes Stripe deliver the event again later; the handler applies each event once.
    reportError(e, "stripe_webhook", { type: String((event as any)?.type ?? "") });
    return NextResponse.json({ error: "handler failed" }, { status: 500 });
  }
}
