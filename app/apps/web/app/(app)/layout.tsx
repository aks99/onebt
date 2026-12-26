import { notFound, redirect } from "next/navigation";
import type { Viewport } from "next";
import { AppShell } from "@/components/AppShell";
import { currentUser } from "@/lib/supabase/server";
import { currentTalk } from "@/lib/talks";
import { currentRole } from "@/lib/roles";
import { inactiveAccess } from "@/lib/access";
import { supabaseServer } from "@/lib/supabase/server";
import { safeSelect } from "@/lib/phase2-server";
import { UiModeProvider } from "@/components/ui/GuidedHint";
import { TourProvider } from "@/components/tour";
import { firstNameOf } from "@/lib/tour/copy";
import { cookies, headers } from "next/headers";
import { TextSizeProvider } from "@/components/ui/TextSize";
import { isMemberPath, isNoTalkExempt } from "@/lib/routes/member";
import { loadWorkspaceView } from "@/lib/workspace/load";
import { TEXT_SIZE_COOKIE, parseTextSize } from "@/lib/ui/textSize";

export const dynamic = "force-dynamic";

// The member workspace is paper-light (owner decision 2B); the public pages, login and onboarding stay charcoal. This is
// the paper background from tokens.json (light.bg), so the browser bar and native controls match the page.
export const viewport: Viewport = { themeColor: "#F7F1E5", colorScheme: "light" };

// Every member screen sits inside the shell (rail on desktop, tabs on phones). A member with no Talk Record
// yet is sent to onboarding, which creates one. Curators and admins may have no talk; they still get the shell.
export default async function AppLayout({ children }: { children: React.ReactNode }) {
  const user = await currentUser();
  if (!user) {
    // The catch-all placeholder route sits in this group, so an unknown address reaches this layout too.
    // A signed-out visitor who mistypes a public address gets the not-found page, not a login form.
    const signedOutPath = (await headers()).get("x-pathname") ?? "";
    if (signedOutPath && !isMemberPath(signedOutPath)) notFound();
    redirect("/login");
  }
  const talk = await currentTalk(user.id);
  const r = await currentRole();
  const sb = await supabaseServer();
  const { data: accessRow } = await sb.from("user_roles").select("access").eq("user_id", user.id).maybeSingle();
  const { data: enabledFlags } = await sb.from("feature_flags").select("key").eq("enabled", true);
  const staff = !!r && (r.role === "curator" || r.role === "admin");
  const blocked = inactiveAccess(accessRow?.access);
  if (blocked) redirect(`/login?access=${blocked}`);
  // My account (/me, /me/plan) opens with no talk: a new customer who paid from the pricing page before answering the
  // first onboarding question must see "Payment received" and reach billing and text size (P1-M3).
  const here = (await headers()).get("x-pathname") ?? "";
  if (!talk && !staff && !isNoTalkExempt(here)) redirect("/onboarding");
  const flagByPath: Record<string, string[]> = { "/write/stories": ["story_extract"], "/write/titles": ["title_workshop"], "/write/slides": ["slides_checklist"], "/find/interview-prep": ["interview_prep"], "/find/research": ["event_intel"], "/find/stage-ladder": ["stage_ladder"], "/amplify/clips": ["clip_plan", "quote_cards"], "/amplify/press-kit": ["press_kit"], "/amplify/pitches": ["article_pitches"], "/amplify/stats": ["talk_stats", "outcome_capture"] };
  const path = here;
  const requiredFlags = flagByPath[path];
  if (requiredFlags && !requiredFlags.some((requiredFlag) => enabledFlags?.some((f) => f.key === requiredFlag))) redirect("/today");
  const { data: memberAccess } = await sb.rpc("has_member_access", { p_user: user.id });
  const prof = await safeSelect<any>(sb.from("profiles").select("ui_mode, display_name").eq("user_id", user.id).maybeSingle());
  const uiMode = prof?.ui_mode === "expert" ? "expert" : "guided";
  const textSize = parseTextSize((await cookies()).get(TEXT_SIZE_COOKIE)?.value);
  const flagKeys = (enabledFlags ?? []).map((f) => f.key);
  const firstName = firstNameOf(prof?.display_name) ?? null;
  // The five-stage workspace needs a talk and its switch. A failed read gives null and the page shows today's layout.
  // Its brand tools are for a paid plan or the access extension, which is less than memberAccess: a free plan inside its
  // trial has that too.
  const workspaceOn = !!talk && flagKeys.includes("workspace_v2");
  const brandTools = workspaceOn && (await sb.rpc("has_paid_member_access", { p_user: user.id })).data === true;
  const workspace = talk && workspaceOn
    ? await loadWorkspaceView(user.id, talk, flagKeys, firstName, brandTools).catch(() => null)
    : null;
  // paper: the light scope for everything below. data-app-shell here as well, because the tour switches off the shell
  // as a direct child of body and this wrapper is now that child.
  return <div className="paper" data-member-workspace data-app-shell><TextSizeProvider initial={textSize}><UiModeProvider mode={uiMode}><TourProvider user={{ id: user.id, firstName: firstNameOf(prof?.display_name) }}><AppShell talkTitle={talk?.title ?? null} staff={staff || undefined} admin={r?.role === "admin" || undefined} featureFlags={flagKeys} memberAccess={!!memberAccess} workspace={workspace}>{children}</AppShell></TourProvider></UiModeProvider></TextSizeProvider></div>;
}
