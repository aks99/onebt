import { NextResponse } from "next/server";
import { supabaseAdmin } from "@/lib/supabase/admin";
import { reportError } from "@/lib/errors/report";
import { underLimit, subjectHash, clientAddress } from "@/lib/security/rateLimit";
import { safePath } from "@/lib/analytics/events";

// Errors that happen in the browser are reported here by the error pages, as three short facts: the
// message, the page path and Next's error digest. This keeps the large browser error SDK out of every
// page and keeps anything the member typed out of the report. Small bodies only, rate limited.
export async function POST(req: Request) {
  const raw = await req.text().catch(() => "");
  if (raw.length > 2_000) return NextResponse.json({ ok: false }, { status: 413 });
  let body: { message?: string; digest?: string; path?: string } = {};
  try { body = raw ? JSON.parse(raw) : {}; } catch { return NextResponse.json({ ok: false }, { status: 400 }); }
  if (!process.env.SENTRY_DSN) return NextResponse.json({ ok: true });
  if (!(await underLimit(supabaseAdmin(), "client_error", subjectHash(clientAddress(req)), { limit: 20, windowSeconds: 3600 }))) return NextResponse.json({ ok: false }, { status: 429 });
  reportError(new Error(`Browser: ${String(body.message ?? "unknown error").slice(0, 200)}`), "browser", { path: safePath(String(body.path ?? "/")).slice(0, 80), digest: String(body.digest ?? "").slice(0, 40) });
  return NextResponse.json({ ok: true });
}
