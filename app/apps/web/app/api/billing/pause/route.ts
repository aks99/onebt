import { NextResponse } from "next/server";
import { reportError } from "@/lib/errors/report";
import { currentUser } from "@/lib/supabase/server";
import { isJsonObject } from "@/lib/security/json";
import { PauseError, pausePlan, resumePlan, type PauseCode } from "@/lib/billing/pause";
import { PAUSE_MONTHS } from "@/lib/billing/pause-rules";

// Pause a plan for one to three months, once a year, or resume it early (S7.3).
//   { "action": "pause", "months": 1 | 2 | 3 }   or   { "action": "resume" }
const STATUS: Partial<Record<PauseCode, number>> = { NO_SUBSCRIPTION: 404, NOT_ACTIVE: 403, INVALID_LENGTH: 400, PAUSE_FAILED: 502, RESUME_FAILED: 502 };

export async function POST(req: Request) {
  const user = await currentUser();
  if (!user) return NextResponse.json({ error: "NOT_AUTHENTICATED" }, { status: 401 });
  const raw = await req.text().catch(() => "");
  if (raw.length > 1_000) return NextResponse.json({ error: "INVALID" }, { status: 413 });
  let body: unknown;
  try { body = JSON.parse(raw); } catch { return NextResponse.json({ error: "INVALID" }, { status: 400 }); }
  if (!isJsonObject(body)) return NextResponse.json({ error: "INVALID" }, { status: 400 });
  try {
    if (body.action === "resume") return NextResponse.json({ ok: true, ...(await resumePlan(user.id)) });
    if (body.action !== "pause") return NextResponse.json({ error: "INVALID" }, { status: 400 });
    const months = PAUSE_MONTHS.find((m) => m === body.months);
    if (!months) throw new PauseError("INVALID_LENGTH", "Choose a pause of one, two or three months.");
    return NextResponse.json({ ok: true, ...(await pausePlan(user.id, months)) });
  } catch (e) {
    if (e instanceof PauseError) return NextResponse.json({ error: e.code, message: e.message }, { status: STATUS[e.code] ?? 409 });
    reportError(e, "billing_pause", { action: body.action === "resume" ? "resume" : "pause" });
    return NextResponse.json({ error: "PAUSE_FAILED", message: "That did not work. Your plan has not changed. Please try again." }, { status: 500 });
  }
}
