"use server";
import { redirect } from "next/navigation";
import { supabaseServer } from "@/lib/supabase/server";
import { safeNextPath } from "@/lib/security/safePath";

// Sends the magic link. Supabase rate-limits link requests (configured to 5 per hour per address in
// the project settings, blueprint 12.8). The response is the same whether or not the address exists.
export async function sendMagicLink(form: FormData) {
  const email = String(form.get("email") ?? "").trim().toLowerCase();
  const next = safeNextPath(String(form.get("next") ?? ""), "");
  if (!email || email.length > 254 || !/^[^@\s]+@[^@\s]+\.[^@\s]+$/.test(email)) redirect("/login?error=1");
  const sb = await supabaseServer();
  const site = process.env.NEXT_PUBLIC_SITE_URL ?? "http://localhost:3000";
  const { error } = await sb.auth.signInWithOtp({ email, options: { emailRedirectTo: `${site}/auth/callback?next=${encodeURIComponent(next || "/today")}` } });
  if (error && !/rate/i.test(error.message)) redirect("/login?error=1");
  redirect(`/login?sent=${encodeURIComponent(email)}&next=${encodeURIComponent(next)}`);
}

// Ends the session on this device only and returns to the login page, which says so. The scope is stated: without
// it Supabase signs the member out everywhere, which would end their sessions on other devices (ASTRA-37). If the
// sign-out is refused the page says that instead of claiming it worked.
export async function signOut() {
  const sb = await supabaseServer();
  let failed = false;
  try {
    failed = !!(await sb.auth.signOut({ scope: "local" })).error;
    // Success is reported only once this device really holds no session any more.
    if (!failed) failed = !!(await sb.auth.getSession()).data.session;
  } catch { failed = true; }
  redirect(failed ? "/login?out=error" : "/login?out=1");
}
