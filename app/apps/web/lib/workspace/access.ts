import { redirect } from "next/navigation";
import { readPlanState, pausedSentence, type PlanState } from "@/lib/access";
import { requireFlag } from "@/lib/feature-flags";
import { currentUser, supabaseServer } from "@/lib/supabase/server";
import { TalkLoadError, currentTalk, type Talk } from "@/lib/talks";
import { GENERIC_ERROR } from "@/lib/ui/copy";
import { workspaceRefusal } from "./switch";

// The one way into the six speaker brand screens, for pages and for their actions. They are for paying members (owner
// decision 4A) and for members on the 100-applications access extension once their plan has ended (2A): a page shows
// MembersOnly when `access` is false, an action refuses, and row security refuses again.
// has_paid_member_access, not has_member_access: the second also says yes to a free plan inside its trial. Its answer is
// final: has_paid_plan is asked only after a refusal, to tell a paused plan apart, because an extension has no paid plan.

export type WorkspaceSb = Awaited<ReturnType<typeof supabaseServer>>;
export interface WorkspaceScreen { user: { id: string }; talk: Talk; sb: WorkspaceSb; access: boolean; plan: PlanState | null }

/** For a page. Sends away a signed-out visitor, a member with no talk and everyone while the workspace switch is off. */
export async function openWorkspaceScreen(path: string): Promise<WorkspaceScreen> {
  await requireFlag(["workspace_v2"]);
  const user = await currentUser();
  if (!user) redirect(`/login?next=${path}`);
  const talk = await currentTalk(user.id);
  if (!talk) redirect("/onboarding");
  const sb = await supabaseServer();
  const { data: access, error } = await sb.rpc("has_paid_member_access", { p_user: user.id });
  // A member must never meet the plans because a read failed: the retry screen shows instead.
  if (error) throw new TalkLoadError("Your membership could not be checked.");
  const plan = access ? null : await readPlanState(sb, user.id).catch(() => null);
  return { user: { id: user.id }, talk, sb, access: !!access, plan };
}

type Refusal = { ok: false; code: string; message: string };
const refuse = (code: string, message: string): Refusal => ({ ok: false, code, message });

/** For an action that saves. The talk id comes from the browser, so it is read back through the member's own client. */
export async function memberForAction(talkId: unknown): Promise<{ ok: true; userId: string; talk: Talk; sb: WorkspaceSb } | Refusal> {
  try {
    if (typeof talkId !== "string" || !talkId || talkId.length > 64) return refuse("BAD_INPUT", "That did not look right. Reload the page and try again.");
    const user = await currentUser();
    if (!user) return refuse("NOT_AUTHENTICATED", "Log in to use this.");
    const sb = await supabaseServer();
    const off = await workspaceRefusal(sb);
    if (off) return off;
    const talk = await currentTalk(user.id, talkId);
    if (!talk) return refuse("NOT_FOUND", "That talk is not here.");
    const { data: access, error } = await sb.rpc("has_paid_member_access", { p_user: user.id });
    if (error) return refuse("TRY_AGAIN", GENERIC_ERROR);
    if (!access) {
      const plan = await readPlanState(sb, user.id).catch(() => null);
      return plan?.paused ? refuse("PLAN_PAUSED", pausedSentence(plan.pausedUntil)) : refuse("PLAN_REQUIRED", "This is a member feature.");
    }
    return { ok: true, userId: user.id, talk, sb };
  } catch { return refuse("TRY_AGAIN", GENERIC_ERROR); }
}
