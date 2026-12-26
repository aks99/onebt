import { after } from "next/server";
import type { SupabaseClient } from "@supabase/supabase-js";
import { supabaseAdmin } from "@/lib/supabase/admin";
import { notifyMember } from "@/lib/email/notify";
import { track } from "@/lib/analytics/server";
import { staffLanding } from "@/lib/security/safePath";

// Screens a brand-new account may go to instead of onboarding. Only the pricing page: it says "log in first, then
// come back here to pay", so a new customer must land back on it (P1-M3). Anything else is not honoured, so a
// crafted login link cannot skip onboarding for someone who has not started it.
const NEW_ACCOUNT_OK = ["/pricing"];

/** The path a new account lands on: the pricing page (with its query) when that is where they were headed, else onboarding. */
export function newAccountLanding(next: string): string {
  const path = next.split(/[?#]/)[0];
  // The return from checkout (lib/billing/checkout.ts success_url): the exact path with the purchase marker, which is
  // kept so a buyer whose session ran out on the way back still sees "Payment received" (A1-M4). Nothing else on /me.
  if (path === "/me/plan" && new URLSearchParams(next.split("#")[0].split("?")[1] ?? "").get("purchased") === "1") return "/me/plan?purchased=1";
  return NEW_ACCOUNT_OK.includes(path) ? next : "/onboarding";
}

// Everything that happens once a person is signed in by an emailed link or code, in one place so the callback, the
// confirm route and the typed-code form cannot drift apart (P1-H2): the first-sign-in welcome email, new accounts to
// onboarding (or to pricing), staff to their console, everyone else to `next`. Returns the path to go to. The caller
// has already made `next` safe (safeNextPath).
export async function finishLogin(sb: SupabaseClient, next: string): Promise<string> {
  const { data } = await sb.auth.getUser();
  const userId = data.user?.id;
  const { data: profile } = await sb.from("profiles").select("expectation_acknowledged_at").eq("user_id", userId ?? "").maybeSingle();
  // First sign-in: one welcome email, sent after the response so the member is not kept waiting.
  if (userId && !profile?.expectation_acknowledged_at) after(async () => {
    const db = supabaseAdmin();
    const { data: m } = await db.from("memberships").select("trial_ends_at").eq("user_id", userId).maybeSingle();
    const r = await notifyMember(db, userId, { kind: "welcome", trialEndsAt: m?.trial_ends_at ?? null });
    if (r.sent) await track("signed_up", userId);   // the welcome goes once, so this counts each member once
  });
  if (profile?.expectation_acknowledged_at) return next;
  // Admins and curators usually have no talk of their own, so member onboarding is the wrong first screen
  // for them: send them to their console (or the console page they asked for).
  const { data: role } = userId ? await sb.from("user_roles").select("role, access").eq("user_id", userId).maybeSingle() : { data: null };
  return staffLanding(role?.access === "active" ? role.role : null, next) ?? newAccountLanding(next);
}
