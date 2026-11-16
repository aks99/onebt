import { after, NextResponse, type NextRequest } from "next/server";
import { supabaseAdmin } from "@/lib/supabase/admin";
import { notifyMember } from "@/lib/email/notify";
import { track } from "@/lib/analytics/server";
import { supabaseServer } from "@/lib/supabase/server";
import { safeNextPath } from "@/lib/security/safePath";

// Exchanges the magic-link code for a session, then sends the member on. New accounts land in onboarding.
export async function GET(req: NextRequest) {
  const url = new URL(req.url);
  const code = url.searchParams.get("code");
  const next = safeNextPath(url.searchParams.get("next"));
  if (code) {
    const sb = await supabaseServer();
    const { error } = await sb.auth.exchangeCodeForSession(code);
    if (!error) {
      const { data } = await sb.auth.getUser();
      const { data: profile } = await sb.from("profiles").select("expectation_acknowledged_at").eq("user_id", data.user?.id ?? "").maybeSingle();
      const userId = data.user?.id;
      // First sign-in: one welcome email, sent after the response so the member is not kept waiting.
      if (userId && !profile?.expectation_acknowledged_at) after(async () => {
        const db = supabaseAdmin();
        const { data: m } = await db.from("memberships").select("trial_ends_at").eq("user_id", userId).maybeSingle();
        const r = await notifyMember(db, userId, { kind: "welcome", trialEndsAt: m?.trial_ends_at ?? null });
        if (r.sent) await track("signed_up", userId);   // the welcome goes once, so this counts each member once
      });
      return NextResponse.redirect(new URL(profile?.expectation_acknowledged_at ? next : "/onboarding", url.origin));
    }
  }
  return NextResponse.redirect(new URL("/login?error=expired", url.origin));
}
