import { trackLater } from "@/lib/analytics/server";
import { reportError } from "@/lib/errors/report";
import { createHash } from "node:crypto";
import { currentUser } from "@/lib/supabase/server";
import { supabaseAdmin } from "@/lib/supabase/admin";
import { realAiDeps } from "./deps";
import { loadGateContext, loadMember, type ActionRequest } from "./context";
import { AiActionError, runAiAction, type AiResult } from "./runAiAction";
import { activePreviewRole } from "@/lib/preview/server";

// Server actions call the AI through here. Same door as /api/ai/<action>: member and gate facts are read from
// the database, never trusted from the client. Returns either the result or a plain-language error.

export type AiOutcome<T> = { ok: true; result: AiResult<T> } | { ok: false; code: string; message: string; detail?: unknown };

// The retry identity of a generation (contract A1). A server action builds it from the state of the row the result
// will be attached to (its id, or the id of what it replaces), never from the browser. Until the result is attached
// that state is unchanged, so a retry finds the saved result and is not charged again. Once it is attached the state
// has moved on, so the next click is a new generation.
export function attemptToken(parts: unknown[]): string {
  return createHash("sha256").update(JSON.stringify(parts.map((part) => part ?? null))).digest("hex").slice(0, 32);
}

// Results that are shown and not saved to a row (throughline options, framing, the experience summary) have no
// destination row to read the attempt from. Their attempt is the result the member is looking at: the action returns
// the id of each generation, and "Regenerate" sends back the id of the one on screen. A retry of the same request
// carries the same id and gets the saved result back; asking again from the new result is a new generation. The
// browser never invents an id for a generation. A screen that opened with saved work and no id sends a mark of that work
// instead (savedMark in lib/ui/serverState.ts), which stays the same for as long as the work does.
export function generationId(result: Pick<AiResult, "llmCallId" | "output">, replaces?: string | null): string {
  return attemptToken(["generation", typeof replaces === "string" && replaces ? replaces.slice(0, 64) : null, result.llmCallId, result.output]);
}
export function replacingAttempt(replaces: unknown): string {
  return attemptToken(["replaces", typeof replaces === "string" && replaces ? replaces.slice(0, 64) : null]);
}

// A result whose content guidelines check could not run is still the member's draft, but it must not look checked
// (contract A2). Callers show this next to the draft.
export const COMPLIANCE_NOTICE = "The content guidelines check could not run on this draft. Read it against the guidelines before you use it.";
export function complianceNotice(result: Pick<AiResult, "linterRan"> | null | undefined): string | null {
  return result && !result.linterRan ? COMPLIANCE_NOTICE : null;
}

// What a no-login preview visitor (lib/preview) gets instead of a generation: nothing is sent to the model, nothing
// is charged and the service role is never used.
export const PREVIEW_AI_MESSAGE = "This is a preview with sample data, so nothing is generated here. Log in to use this.";

export async function runActionForUser<T = unknown>(action: string, req: ActionRequest): Promise<AiOutcome<T>> {
  if (await activePreviewRole()) return { ok: false, code: "PREVIEW_READ_ONLY", message: PREVIEW_AI_MESSAGE };
  const user = await currentUser();
  if (!user) return { ok: false, code: "NOT_AUTHENTICATED", message: "Log in to use this." };
  try {
    // Inside the try: a setting that cannot be read stops the request (TRY_AGAIN) before anything is sent or charged.
    const db = supabaseAdmin();
    const member = await loadMember(db, user.id);
    const ctx = await loadGateContext(db, user.id, req);
    // Stable for a given action/input/scope/attempt: retries and double clicks share one saved result.
    const stableKey = createHash("sha256").update(JSON.stringify([action, req.talkId ?? "", req.scriptId ?? "", req.applicationId ?? "", req.briefId ?? "", req.outlineVersionId ?? "", req.dossierId ?? "", req.allowanceScopeId ?? "", req.vars ?? {}, req.attempt ?? "", req.idempotencyKey ?? ""])).digest("hex");
    const deps = realAiDeps();
    const result = await runAiAction<T>(action, req.vars ?? {}, member, { ...ctx, cacheResult: true }, stableKey, deps);
    trackLater("ai_action", user.id, { action, ok: true, model: result.model, credits: result.creditsCharged, linter_ran: result.linterRan });
    return { ok: true, result };
  } catch (e) {
    if (e instanceof AiActionError) {
      trackLater("ai_action", user.id, { action, ok: false, code: e.code });
      if (e.code === "MODEL_FAILED" || e.code === "BAD_OUTPUT" || e.code === "TRY_AGAIN") reportError(e, "ai_action", { action, code: e.code });
      return { ok: false, code: e.code, message: e.message, detail: e.detail };
    }
    reportError(e, "ai_action", { action, code: "UNEXPECTED" });
    return { ok: false, code: "MODEL_FAILED", message: "That didn't work. You weren't charged a credit. Try again." };
  }
}

// Profile text the idea prompts read ({{profile}}): plain lines, nothing the member did not type.
export function profileText(p: { expertise_line?: string | null; city?: string | null; country_code?: string | null; segment?: string | null; display_name?: string | null } | null) {
  if (!p) return "";
  return [
    p.display_name ? `Name: ${p.display_name}` : null,
    p.expertise_line ? `Expertise: ${p.expertise_line}` : null,
    p.city || p.country_code ? `Based in: ${[p.city, p.country_code].filter(Boolean).join(", ")}` : null,
  ].filter(Boolean).join("\n");
}
