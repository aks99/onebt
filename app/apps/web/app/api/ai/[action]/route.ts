import { NextResponse } from "next/server";
import { randomUUID } from "node:crypto";
import { supabaseAdmin } from "@/lib/supabase/admin";
import { realAiDeps } from "@/lib/ai/deps";
import { AiActionError, runAiAction } from "@/lib/ai/runAiAction";
import { LIMITS, visitorUnderLimit } from "@/lib/security/rateLimit";
import { actionSpec } from "@onebigtalk/prompts";

export const runtime = "nodejs";
export const maxDuration = 60;

// POST /api/ai/<action> with { vars } serves the public actions only (today: the Idea Test).
// Member actions are not reachable here. They run as server actions through runActionForUser, which builds
// the prompt text from the member's own saved rows, so a browser can never hand the model text that skips
// the Idea Brief or the finalized outline (build step 14, Appendix C).
// A public action runs only when its feature flag is on, the body is small, and the caller is under the
// rate limit (per address and site-wide). All three are checked before any model call.
const MAX_BODY_BYTES = 4_000;

export async function POST(req: Request, { params }: { params: Promise<{ action: string }> }) {
  const { action } = await params;
  let spec; try { spec = actionSpec(action); } catch { return NextResponse.json({ error: "UNKNOWN_ACTION" }, { status: 404 }); }
  if (spec.plan !== "public") return NextResponse.json({ error: "UNKNOWN_ACTION" }, { status: 404 });

  const raw = await req.text().catch(() => "");
  if (raw.length > MAX_BODY_BYTES) return NextResponse.json({ error: "INPUT_TOO_LARGE", message: "That is more text than this step can take. Shorten it and try again." }, { status: 413 });
  let body: { vars?: Record<string, unknown> } = {};
  try { body = raw ? JSON.parse(raw) : {}; } catch { return NextResponse.json({ error: "INVALID" }, { status: 400 }); }
  const vars: Record<string, unknown> = {};
  for (const [k, v] of Object.entries(body.vars ?? {})) if (typeof v === "string") vars[k] = v;   // public input is plain text only

  const db = supabaseAdmin();
  const deps = realAiDeps();
  deps.publicRateLimit = () => visitorUnderLimit(db, req, `ai:${action}`, LIMITS.ideaTestPerAddress, LIMITS.ideaTestAll);
  try {
    const result = await runAiAction(action, vars, null, {}, randomUUID(), deps);
    return NextResponse.json({ output: result.output });
  } catch (e) {
    if (e instanceof AiActionError) {
      const status = e.code === "FEATURE_OFF" ? 404 : e.code === "INPUT_TOO_LARGE" ? 413 : e.code === "RATE_LIMITED" ? 429 : 502;
      return NextResponse.json({ error: e.code, message: e.message }, { status });
    }
    return NextResponse.json({ error: "MODEL_FAILED", message: "That did not work. Try again." }, { status: 502 });
  }
}
