"use server";
import { cookies } from "next/headers";
import { redirect } from "next/navigation";
import { supabaseServer } from "@/lib/supabase/server";
import { safeNextPath } from "@/lib/security/safePath";

const PENDING_EMAIL_COOKIE = "obt_login_email";

function loginUrl(params: Record<string, string>) {
  const qs = new URLSearchParams();
  for (const [k, v] of Object.entries(params)) {
    if (v) qs.set(k, v);
  }
  const s = qs.toString();
  return s ? `/login?${s}` : "/login";
}

// Sends the magic link. Supabase rate-limits link requests (configured to 5 per hour per address in
// the project settings, blueprint 12.8). The response is the same whether or not the address exists.
export async function sendMagicLink(form: FormData) {
  const next = safeNextPath(String(form.get("next") ?? ""), "");
  const store = await cookies();
  const isResend = form.get("resend") === "1";
  const rawEmail = String(form.get("email") ?? "").trim().toLowerCase();
  const email = rawEmail || (isResend ? String(store.get(PENDING_EMAIL_COOKIE)?.value ?? "").trim().toLowerCase() : "");

  if (!email || email.length > 254 || !/^[^@\s]+@[^@\s]+\.[^@\s]+$/.test(email)) {
    redirect(loginUrl({ error: "1", next }));
  }

  const sb = await supabaseServer();
  const site = process.env.NEXT_PUBLIC_SITE_URL ?? "http://localhost:3000";
  const { error } = await sb.auth.signInWithOtp({ email, options: { emailRedirectTo: `${site}/auth/callback?next=${encodeURIComponent(next || "/today")}` } });
  if (error) {
    if (/rate/i.test(error.message)) {
      redirect(loginUrl({ error: "rate", sent: isResend ? "1" : "", next }));
    }
    redirect(loginUrl({ error: "1", next }));
  }

  store.set(PENDING_EMAIL_COOKIE, email, {
    httpOnly: true,
    sameSite: "lax",
    secure: process.env.NODE_ENV === "production",
    path: "/login",
    maxAge: 900,
  });
  redirect(loginUrl({ sent: "1", next }));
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
