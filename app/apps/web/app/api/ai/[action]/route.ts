import { NextResponse } from "next/server";
import { randomUUID } from "node:crypto";
import { supabaseAdmin } from "@/lib/supabase/admin";
import { realAiDeps } from "@/lib/ai/deps";
import { AiActionError, runAiAction } from "@/lib/ai/runAiAction";
import { LIMITS, visitorUnderLimit } from "@/lib/security/rateLimit";
import { actionSpec } from "@onebigtalk/prompts";
import { currentUser, supabaseServer } from "@/lib/supabase/server";
import { runActionForUser } from "@/lib/ai/server";
import { validateClipPlan } from "@/lib/amplify/phase2";
import { phase2Gate, phase2MasterFlag } from "@/lib/phase2-gate";

export const runtime = "nodejs";
export const maxDuration = 60;

// POST /api/ai/<action> with { vars } serves the public actions only (today: the Idea Test).
// Member actions are not reachable here. They run as server actions through runActionForUser, which builds
// the prompt text from the member's own saved rows, so a browser can never hand the model text that skips
// the Idea Brief or the finalized outline (build step 14, Appendix C).
// A public action runs only when its feature flag is on, the body is small, and the caller is under the
// rate limit (per address and site-wide). All three are checked before any model call.
const MAX_BODY_BYTES = 4_000;
const MEMBER_BODY_BYTES = 16_000;

export async function POST(req: Request, { params }: { params: Promise<{ action: string }> }) {
  const { action } = await params;
  let spec; try { spec = actionSpec(action); } catch { return NextResponse.json({ error: "UNKNOWN_ACTION" }, { status: 404 }); }
  if (spec.plan !== "public") {
    if (!["clip_plan", "quote_carousel", "article_pitches", "story_extract", "title_workshop", "interview_feedback", "stage_ladder"].includes(action)) return NextResponse.json({ error: "UNKNOWN_ACTION" }, { status: 404 });
    const user = await currentUser(); if (!user) return NextResponse.json({ error: "UNAUTHENTICATED" }, { status: 401 });
    const masterFlag = phase2MasterFlag(action);
    if (masterFlag) {
      const gate = await phase2Gate(await supabaseServer(), user.id, masterFlag);
      if (!gate.ok) return NextResponse.json({ error: gate.error }, { status: gate.status });
    }
    const raw = await req.text().catch(() => "");
    if (new TextEncoder().encode(raw).byteLength > MEMBER_BODY_BYTES) return NextResponse.json({ error: "INPUT_TOO_LARGE" }, { status: 413 });
    let body: { talkId?: string; vars?: Record<string, unknown> }; try { body = raw ? JSON.parse(raw) : {}; } catch { return NextResponse.json({ error: "INVALID" }, { status: 400 }); }
    if (!body.talkId || !body.vars || typeof body.vars !== "object") return NextResponse.json({ error: "INVALID" }, { status: 400 });
    const db = await supabaseServer(); const { data: talk } = await db.from("talks").select("id").eq("id", body.talkId).eq("user_id", user.id).maybeSingle();
    if (!talk) return NextResponse.json({ error: "NOT_FOUND" }, { status: 404 });
    const outcome = await runActionForUser(action, { talkId: body.talkId, vars: body.vars });
    if (!outcome.ok) { const status: Record<string, number> = { NOT_AUTHENTICATED: 401, PLAN_REQUIRED: 403, FORBIDDEN: 403, ALLOWANCE_EXHAUSTED: 402, COST_CAP_REACHED: 402, IN_PROGRESS: 409, RATE_LIMITED: 429 }; return NextResponse.json({ error: outcome.code, message: outcome.message }, { status: status[outcome.code] ?? 400 }); }
    if (action === "clip_plan" && !validateClipPlan((outcome.result.output as any)?.clips)) return NextResponse.json({ error: "INVALID_CLIP_PLAN", message: "Clip durations must be 60 seconds or less." }, { status: 502 });
    return NextResponse.json({ output: outcome.result.output });
  }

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
