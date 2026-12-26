import { NextResponse } from "next/server";
import { supabaseAdmin } from "@/lib/supabase/admin";
import { LIMITS, visitorUnderLimit } from "@/lib/security/rateLimit";
import { isJsonObject } from "@/lib/security/json";

// Validate the submission and rate limit before writing with the server-only client.
export async function POST(req: Request) {
  const raw = await req.text().catch(() => "");
  if (raw.length > 2_000) return NextResponse.json({ error: "INVALID" }, { status: 413 });
  let body: unknown;
  try { body = JSON.parse(raw); } catch { return NextResponse.json({ error: "INVALID" }, { status: 400 }); }
  if (!isJsonObject(body) || typeof body.email !== "string" || typeof body.source !== "string" || typeof body.consentText !== "string")
    return NextResponse.json({ error: "INVALID" }, { status: 400 });
  const email = body.email.trim().toLowerCase();
  const source = body.source;
  const consent = body.consentText.trim();
  if (email.length > 254 || !/^[^@\s]+@[^@\s]+\.[^@\s]+$/.test(email) || !["open_calls", "idea_test", "landing", "pricing"].includes(source) || !consent || consent.length > 500)
    return NextResponse.json({ error: "INVALID" }, { status: 400 });

  const db = supabaseAdmin();
  if (!(await visitorUnderLimit(db, req, "email_capture", LIMITS.emailCapturePerAddress, LIMITS.emailCaptureAll)))
    return NextResponse.json({ error: "RATE_LIMITED", message: "Too many tries from this connection. Try again in an hour." }, { status: 429 });
  const { error } = await db.from("email_captures").insert({ email, source, consent_text: consent });
  if (error && error.code !== "23505") return NextResponse.json({ error: "SAVE_FAILED" }, { status: 500 });
  return NextResponse.json({ ok: true });
}
