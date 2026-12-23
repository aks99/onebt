import { redirect } from "next/navigation";
import { AppShell } from "@/components/AppShell";
import { currentUser } from "@/lib/supabase/server";
import { currentTalk } from "@/lib/talks";
import { currentRole } from "@/lib/roles";
import { supabaseServer } from "@/lib/supabase/server";
import { safeSelect } from "@/lib/phase2-server";
import { UiModeProvider } from "@/components/ui/GuidedHint";

export const dynamic = "force-dynamic";

// Every member screen sits inside the shell (rail on desktop, tabs on phones). A member with no Talk Record
// yet is sent to onboarding, which creates one. Curators and admins may have no talk; they still get the shell.
export default async function AppLayout({ children }: { children: React.ReactNode }) {
  const user = await currentUser();
  if (!user) redirect("/login");
  const talk = await currentTalk(user.id);
  const r = await currentRole();
  const sb = await supabaseServer();
  const { data: accessRow } = await sb.from("user_roles").select("access").eq("user_id", user.id).maybeSingle();
  const staff = !!r && (r.role === "curator" || r.role === "admin");
  if (accessRow?.access === "paused" || accessRow?.access === "removed") redirect("/login?access=paused");
  if (!talk && !staff) redirect("/onboarding");
  const prof = await safeSelect<any>(sb.from("profiles").select("ui_mode").eq("user_id", user.id).maybeSingle());
  const uiMode = prof?.ui_mode === "expert" ? "expert" : "guided";
  return <UiModeProvider mode={uiMode}><AppShell talkTitle={talk?.title ?? null} staff={staff || undefined} admin={r?.role === "admin" || undefined}>{children}</AppShell></UiModeProvider>;
}
