import { reportError } from "@/lib/errors/report";
import { NextResponse } from "next/server";
import { realDeps, stripe } from "@/lib/billing/deps";
import { handleStripeEvent } from "@/lib/billing/webhook";

export const runtime = "nodejs";

// Verifies the Stripe signature, then applies the event once. Duplicate deliveries return 200 and change nothing.
export async function POST(req: Request) {
  const sig = req.headers.get("stripe-signature");
  if (!sig) return NextResponse.json({ error: "missing signature" }, { status: 400 });
  const raw = await req.text();
  let event;
  try { event = stripe().webhooks.constructEvent(raw, sig, process.env.STRIPE_WEBHOOK_SECRET!); }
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
