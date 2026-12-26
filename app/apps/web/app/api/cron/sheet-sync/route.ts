import { NextResponse } from "next/server";
import { cronAuthorized } from "@/lib/security/cron";
import { supabaseAdmin } from "@/lib/supabase/admin";
import { finished, syncAllEnabled } from "@/lib/catalogue/sync";

// Weekly Google Sheet sync (F1.2.16). Scheduled by the host's cron (Vercel Cron, weekly, Monday 06:00 UTC by
// default; blueprint Appendix C). Guarded by CRON_SECRET. Also expires past events and marks stale calls.
export const runtime = "nodejs";
export const maxDuration = 300;

export async function GET(req: Request) {
  if (!cronAuthorized(req)) return NextResponse.json({ error: "NOT_AUTHORIZED" }, { status: 401 });
  const db = supabaseAdmin();
  let out: Awaited<ReturnType<typeof syncAllEnabled>>;
  try { out = await syncAllEnabled(db); }
  catch (e) { return NextResponse.json({ error: e instanceof Error ? e.message : "The source list could not be read.", sources: {} }, { status: 500 }); }
  // Any source that did not finish makes the whole run a failure for the scheduler, with each source's result in the body.
  const sources = Object.fromEntries(Object.entries(out).map(([id, o]) => [id, o.ok ? { ok: true, finished: finished(o), summary: o.result.summary, pending: o.result.pending, incomplete: o.result.incomplete } : { ok: false, finished: false, message: o.message }]));
  const allFinished = Object.values(out).every(finished);
  return NextResponse.json({ ok: allFinished, sources }, { status: allFinished ? 200 : 500 });
}
