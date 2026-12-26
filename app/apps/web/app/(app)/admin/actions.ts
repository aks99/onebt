"use server";
import { revalidatePath } from "next/cache";
import { promptVersionProblem } from "@onebigtalk/prompts";
import { supabaseAdmin } from "@/lib/supabase/admin";
import { orPreview } from "@/lib/preview/server";
import { supabaseServer } from "@/lib/supabase/server";
import { assertAdmin } from "@/lib/roles";
import { SETTABLE_ACCESS, type SettableAccess } from "@/lib/access";
import type { ActionResult } from "@/app/(app)/find/idea-lab/actions";

// Admin writes (9.5). The database checks the admin role again and audits every call.
const codeOf = (msg: string) => msg.split(":")[0].trim();
function bump() { for (const p of ["/admin", "/admin/members", "/admin/ai", "/admin/billing", "/admin/audit"]) revalidatePath(p); }
async function call(fn: string, args: Record<string, unknown>): Promise<ActionResult> {
  await assertAdmin();
  const sb = await supabaseServer();
  const { error } = await sb.rpc(fn, args);
  if (error) { const code = codeOf(error.message); return { ok: false, code, message: code === "CANNOT_DEMOTE_SELF" ? "You cannot remove your own admin role." : code === "NOT_FOUND" ? "Not found." : code === "PAID_PLAN_REQUIRES_PERIOD" ? "Choose a billing period for a paid plan." : "Could not save." }; }
  bump();
  return { ok: true };
}
export async function setRole(userId: string, role: "member" | "coach" | "curator" | "admin", access: SettableAccess): Promise<ActionResult> {
  // The type is not checked when the browser calls this, so the value is.
  if (!SETTABLE_ACCESS.includes(access)) return { ok: false, code: "INVALID_ACCESS", message: "Choose active, paused or removed." };
  return call("admin_set_role", { p_user: userId, p_role: role, p_access: access });
}
export async function setPlan(userId: string, plan: "spark" | "founding" | "regular", period: "monthly" | "six_month" | "twelve_month" | null, founding: boolean | null, endsAt: string | null, note: string) { return call("admin_set_plan", { p_user: userId, p_plan: plan, p_period: period, p_founding: founding, p_ends_at: endsAt, p_note: note }); }
export async function grantExtension(userId: string, until: string) {
  const trimmed = until.trim();
  const endOfDayUtc = /^\d{4}-\d{2}-\d{2}$/.test(trimmed) ? `${trimmed}T23:59:59.999Z` : trimmed;
  return call("admin_grant_extension", { p_user: userId, p_until: endOfDayUtc });
}
export async function setFlag(key: string, enabled: boolean) { return call("admin_set_flag", { p_key: key, p_enabled: enabled }); }
export async function activatePrompt(action: string, version: string): Promise<ActionResult> {
  const { userId } = await assertAdmin();
  // Checked with the production renderer: a version that would fall back on every request is never made active.
  const problem = promptVersionProblem(action, version);
  if (problem) return { ok: false, code: problem.code, message: `This prompt version cannot run: ${problem.message}.` };
  const { error } = await (await orPreview(supabaseAdmin)).rpc("admin_activate_prompt", { p_action: action, p_version: version, p_actor: userId });
  if (error) {
    const code = codeOf(error.message);
    return { ok: false, code, message: code === "PROMPT_EVAL_REQUIRED" ? "This prompt version must pass its evaluation before activation." : "Could not activate this prompt version." };
  }
  bump();
  return { ok: true };
}
