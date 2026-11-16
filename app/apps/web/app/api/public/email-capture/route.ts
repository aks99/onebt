import { NextResponse } from "next/server";
import { supabaseServer } from "@/lib/supabase/server";
import { supabaseAdmin } from "@/lib/supabase/admin";
import { LIMITS, visitorUnderLimit } from "@/lib/security/rateLimit";

// Stores one address with its consent text (anon insert allowed by RLS). Duplicates are fine (same answer).
// Small bodies only, and a rate limit per address and site-wide, so the list cannot be flooded.
export async function POST(req: Request) {
  const raw = await req.text().catch(() => "");
  if (raw.length > 2_000) return NextResponse.json({ error: "INVALID" }, { status: 413 });
  let body: { email?: string; source?: string; consentText?: string } = {};
  try { body = raw ? JSON.parse(raw) : {}; } catch { return NextResponse.json({ error: "INVALID" }, { status: 400 }); }
  const email = String(body.email ?? "").trim().toLowerCase();
  const source = String(body.source ?? "");
  if (email.length > 254 || !/^[^@\s]+@[^@\s]+\.[^@\s]+$/.test(email) || !["open_calls", "idea_test", "landing", "pricing"].includes(source)) return NextResponse.json({ error: "INVALID" }, { status: 400 });
  if (!(await visitorUnderLimit(supabaseAdmin(), req, "email_capture", LIMITS.emailCapturePerAddress, LIMITS.emailCaptureAll)))
    return NextResponse.json({ error: "RATE_LIMITED", message: "Too many tries from this connection. Try again in an hour." }, { status: 429 });
  const sb = await supabaseServer();
  const { error } = await sb.from("email_captures").insert({ email, source, consent_text: String(body.consentText ?? "").slice(0, 500) || "Weekly list" });
  if (error && !/duplicate/i.test(error.message)) return NextResponse.json({ error: "SAVE_FAILED" }, { status: 500 });
  return NextResponse.json({ ok: true });
}
