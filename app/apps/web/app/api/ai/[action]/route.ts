import { isJsonObject } from "@/lib/security/json";
import { NextResponse } from "next/server";
import { randomUUID } from "node:crypto";
import { supabaseAdmin } from "@/lib/supabase/admin";
import { realAiDeps } from "@/lib/ai/deps";
import { AiActionError, runAiAction } from "@/lib/ai/runAiAction";
import { LIMITS, visitorUnderLimit } from "@/lib/security/rateLimit";
import { actionSpec } from "@onebigtalk/prompts";
import { currentUser, supabaseServer } from "@/lib/supabase/server";
import { generationId, replacingAttempt, runActionForUser } from "@/lib/ai/server";
import { validateClipPlan } from "@/lib/amplify/phase2";
import { phase2Gate, phase2MasterFlag } from "@/lib/phase2-gate";
import { lockedScript } from "@/lib/phase2-server";
import { lockedIdeaContext } from "@/lib/phase2b/limits";

export const runtime = "nodejs";
export const maxDuration = 60;

// POST /api/ai/<action> with { vars } serves the public actions only (today: the Idea Test).
// Member actions are not reachable here. They run as server actions through runActionForUser, which builds
// the prompt text from the member's own saved rows, so a browser can never hand the model text that skips
// the Idea Brief or the finalized outline (build step 14, Appendix C).
// A public action runs only when its feature flag is on, the body is small, and the caller is under the
// rate limit (per address and site-wide). All three are checked before any model call.
const MAX_BODY_BYTES = 4_000;
// A pasted transcript of an 18-minute talk is about 17,000 characters; the prompts cap their own input further on.
const MEMBER_BODY_BYTES = 64_000;

// Clips, quotes and the article are written from the member's own talk text. The browser only says which source
// to use ("locked_script", or "transcript" with the text the member pasted); the text itself is read here from the
// member's saved rows, so these prompts get the {{text}} they need and a browser cannot swap in another script.
type Sb = Awaited<ReturnType<typeof supabaseServer>>;
async function talkSourceVars(db: Sb, action: string, talkId: string, vars: Record<string, unknown>): Promise<{ ok: true; vars: Record<string, string> } | { ok: false; code: string; message: string }> {
  const { data: talk } = await db.from("talks").select("target_wpm, measured_wpm").eq("id", talkId).maybeSingle();
  const wpm = String(talk?.measured_wpm ?? talk?.target_wpm ?? 150);
  const script = await lockedScript(db, talkId);
  if (action === "article_pitches") {
    const { data: idea } = await db.from("ideas").select("title_working, throughline, belief_challenged, evidence_notes, audience_action, why_this_speaker").eq("talk_id", talkId).eq("status", "locked").maybeSingle();
    // A member who came in with a talk already written or given (the invited and published paths) may have a
    // script and no locked idea: the script alone is enough to write from.
    if (!idea && !script.text.trim()) return { ok: false, code: "IDEA_NOT_LOCKED", message: "Lock your idea in the Idea Lab first, or write your script in Script Studio. The article and the pitches are written from them." };
    if (!idea) return { ok: true, vars: { text: `Script of the talk:\n${script.text.trim()}` } };
    const lines = [`Working title: ${idea.title_working ?? ""}`, `Idea: ${idea.throughline ?? ""}`, `Belief it challenges: ${idea.belief_challenged ?? ""}`, `Evidence: ${idea.evidence_notes ?? ""}`, `What the audience would do: ${idea.audience_action ?? ""}`, `Why this speaker: ${idea.why_this_speaker ?? ""}`];
    const text = `${lines.join("\n")}${script.locked && script.text.trim() ? `\n\nLocked script:\n${script.text.trim()}` : ""}`;
    return { ok: true, vars: { text } };
  }
  const pasted = typeof vars.transcript === "string" ? vars.transcript.trim() : "";
  if (vars.source === "transcript") {
    if (pasted.length < 200) return { ok: false, code: "TEXT_TOO_SHORT", message: "Paste the transcript of your talk first (200 characters at least)." };
    return { ok: true, vars: { text: pasted, target_wpm: wpm } };
  }
  // The screen offers the locked script, or the latest draft while nothing is locked yet ("Latest script"), so
  // both are accepted here. Only a talk with no script text at all is sent back.
  if (!script.text.trim()) return { ok: false, code: "NO_SCRIPT", message: "Write your script in Script Studio first, or paste the transcript of your talk." };
  return { ok: true, vars: { text: script.text.trim(), target_wpm: wpm } };
}

export async function POST(req: Request, { params }: { params: Promise<{ action: string }> }) {
  const { action } = await params;
  let spec; try { spec = actionSpec(action); } catch { return NextResponse.json({ error: "UNKNOWN_ACTION" }, { status: 404 }); }
  if (spec.plan !== "public") {
    if (!["clip_plan", "quote_carousel", "article_pitches", "story_extract", "title_workshop", "interview_feedback", "stage_ladder"].includes(action)) return NextResponse.json({ error: "UNKNOWN_ACTION" }, { status: 404 });
    const user = await currentUser(); if (!user) return NextResponse.json({ error: "UNAUTHENTICATED" }, { status: 401 });
    const masterFlag = phase2MasterFlag(action);
    if (masterFlag) {
      const gate = await phase2Gate(await supabaseServer(), user.id, masterFlag);
      if (!gate.ok) return NextResponse.json({ error: gate.error, ...("message" in gate && gate.message ? { message: gate.message } : {}) }, { status: gate.status });
    }
    const raw = await req.text().catch(() => "");
    if (new TextEncoder().encode(raw).byteLength > MEMBER_BODY_BYTES) return NextResponse.json({ error: "INPUT_TOO_LARGE", message: "That is more text than this step can take. Shorten it and try again." }, { status: 413 });
    let body: unknown;
    try { body = raw ? JSON.parse(raw) : {}; } catch { return NextResponse.json({ error: "INVALID" }, { status: 400 }); }
    if (!isJsonObject(body) || typeof body.talkId !== "string" || !body.talkId || !isJsonObject(body.vars)) return NextResponse.json({ error: "INVALID" }, { status: 400 });
    const db = await supabaseServer(); const { data: talk } = await db.from("talks").select("id").eq("id", body.talkId).eq("user_id", user.id).maybeSingle();
    if (!talk) return NextResponse.json({ error: "NOT_FOUND" }, { status: 404 });
    let vars = body.vars;
    if (action === "clip_plan" || action === "quote_carousel" || action === "article_pitches") {
      const built = await talkSourceVars(db, action, body.talkId, body.vars);
      if (!built.ok) return NextResponse.json({ error: built.code, message: built.message }, { status: 400 });
      vars = built.vars;
    }
    // The Phase 2B screens send the locked idea as context beside the member's own text. It is capped, so it never makes
    // a request too large when every box on screen is within its limit.
    if (typeof vars.locked_idea === "string") vars = { ...vars, locked_idea: lockedIdeaContext(vars.locked_idea) };
    // The result is shown and not saved here, so its retry identity is the draft it would replace: the screen sends
    // back the id it was given with that draft (or a mark of the saved work it opened with). The same request sent
    // again gets the saved result at no charge; "Regenerate" on a new draft is a new generation.
    const replaces = typeof body.replaces === "string" && body.replaces ? body.replaces : null;
    const outcome = await runActionForUser(action, { talkId: body.talkId, vars, ...(replaces ? { attempt: replacingAttempt(replaces) } : {}) });
    if (!outcome.ok) {
      // A draft the content guidelines check blocked is never returned: 422 with the flags, and nothing was charged.
      const status: Record<string, number> = { NOT_AUTHENTICATED: 401, PLAN_REQUIRED: 403, PLAN_PAUSED: 403, FORBIDDEN: 403, ALLOWANCE_EXHAUSTED: 402, COST_CAP_REACHED: 402, IN_PROGRESS: 409, RATE_LIMITED: 429, COMPLIANCE_BLOCKED: 422, TRY_AGAIN: 503 };
      const flags = outcome.code === "COMPLIANCE_BLOCKED" ? (outcome.detail as { flags?: unknown } | undefined)?.flags ?? [] : undefined;
      return NextResponse.json({ error: outcome.code, message: outcome.message, ...(flags ? { flags } : {}) }, { status: status[outcome.code] ?? 400 });
    }
    const generation = generationId(outcome.result, replaces);
    // The refused plan is still the saved result of this request, so its id goes along: the next try asks for another.
    if (action === "clip_plan" && !validateClipPlan((outcome.result.output as any)?.clips)) return NextResponse.json({ error: "INVALID_CLIP_PLAN", message: "Clip durations must be 60 seconds or less.", generation }, { status: 502 });
    // linterRan false means the check could not run: the screen says so instead of showing the draft as checked.
    return NextResponse.json({ output: outcome.result.output, flags: outcome.result.flags, linterRan: outcome.result.linterRan, generation });
  }

  const raw = await req.text().catch(() => "");
  if (raw.length > MAX_BODY_BYTES) return NextResponse.json({ error: "INPUT_TOO_LARGE", message: "That is more text than this step can take. Shorten it and try again." }, { status: 413 });
  let body: unknown;
  try { body = raw ? JSON.parse(raw) : {}; } catch { return NextResponse.json({ error: "INVALID" }, { status: 400 }); }
  if (!isJsonObject(body) || (body.vars != null && !isJsonObject(body.vars))) return NextResponse.json({ error: "INVALID" }, { status: 400 });
  const vars: Record<string, unknown> = {};
  for (const [k, v] of Object.entries(body.vars ?? {})) if (typeof v === "string") vars[k] = v;   // public input is plain text only

  const db = supabaseAdmin();
  const deps = realAiDeps();
  deps.publicRateLimit = () => visitorUnderLimit(db, req, `ai:${action}`, LIMITS.ideaTestPerAddress, LIMITS.ideaTestAll);
  try {
    const result = await runAiAction(action, vars, null, {}, randomUUID(), deps);
    return NextResponse.json({ output: result.output, linterRan: result.linterRan, flags: result.flags });
  } catch (e) {
    if (e instanceof AiActionError) {
      const status = e.code === "FEATURE_OFF" ? 404 : e.code === "INPUT_TOO_LARGE" ? 413 : e.code === "RATE_LIMITED" ? 429 : e.code === "COMPLIANCE_BLOCKED" ? 422 : e.code === "TRY_AGAIN" ? 503 : 502;
      return NextResponse.json({ error: e.code, message: e.message }, { status });
    }
    return NextResponse.json({ error: "MODEL_FAILED", message: "That did not work. Try again." }, { status: 502 });
  }
}
