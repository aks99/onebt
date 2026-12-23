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

// Ends the session on this device and returns to the login page, which says so.
export async function signOut() {
  const sb = await supabaseServer();
  await sb.auth.signOut();
  redirect("/login?out=1");
}
