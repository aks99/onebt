"use server";
import { cookies } from "next/headers";
import { redirect } from "next/navigation";
import { supabaseServer } from "@/lib/supabase/server";
import { PREVIEW_COOKIE } from "@/lib/preview/gate";
import { activePreviewRole } from "@/lib/preview/server";
import { safeNextPath } from "@/lib/security/safePath";
import { PENDING_LOGIN_MAX_AGE_SECONDS, PENDING_LOGIN_PARAM, isLinkRateLimited, newPendingLoginId, pendingLoginCookieName, pendingLoginId, pendingLoginOverflow } from "@/lib/security/pendingLogin";

function loginUrl(params: Record<string, string>) {
  const qs = new URLSearchParams();
  for (const [k, v] of Object.entries(params)) {
    if (v) qs.set(k, v);
  }
  const s = qs.toString();
  return s ? `/login?${s}` : "/login";
}

const formText = (form: FormData, name: string) => { const v = form.get(name); return typeof v === "string" ? v : ""; };

// Sends the magic link. Supabase rate-limits link requests (configured to 5 per hour per address in
// the project settings, blueprint 12.8). The response is the same whether or not the address exists.
// A resend goes to the address of the request the confirmation page was shown for, found by the id that page
// carries (lib/security/pendingLogin), never to whichever address was asked for last in another tab.
export async function sendMagicLink(form: FormData) {
  const next = safeNextPath(formText(form, "next"), "");
  const store = await cookies();
  const isResend = form.get("resend") === "1";
  const shown = isResend ? pendingLoginId(form.get(PENDING_LOGIN_PARAM)) : "";
  const rawEmail = formText(form, "email").trim().toLowerCase();
  const email = rawEmail || (shown ? String(store.get(pendingLoginCookieName(shown))?.value ?? "").trim().toLowerCase() : "");

  if (!email || email.length > 254 || !/^[^@\s]+@[^@\s]+\.[^@\s]+$/.test(email)) {
    redirect(loginUrl({ error: "1", next }));
  }
  // A resend keeps its id, so the page it returns to still shows (and resends to) the same address.
  const pending = shown || newPendingLoginId();

  const sb = await supabaseServer();
  const site = process.env.NEXT_PUBLIC_SITE_URL ?? "http://localhost:3000";
  const { error } = await sb.auth.signInWithOtp({ email, options: { emailRedirectTo: `${site}/auth/callback?next=${encodeURIComponent(next || "/today")}` } });
  if (error) {
    if (isLinkRateLimited(error)) {
      // A cooldown on a resend stays on the confirmation page, with its address, and says to wait.
      redirect(loginUrl(isResend ? { error: "rate", sent: "1", [PENDING_LOGIN_PARAM]: pending, next } : { error: "rate", next }));
    }
    redirect(loginUrl({ error: "1", next }));
  }

  store.set(pendingLoginCookieName(pending), email, {
    httpOnly: true,
    sameSite: "lax",
    secure: process.env.NODE_ENV === "production",
    path: "/login",
    maxAge: PENDING_LOGIN_MAX_AGE_SECONDS,
  });
  for (const stale of pendingLoginOverflow(store.getAll().map((c) => c.name).filter((n) => n !== pendingLoginCookieName(pending)))) {
    store.set(stale, "", { path: "/login", maxAge: 0 });
  }
  redirect(loginUrl({ sent: "1", [PENDING_LOGIN_PARAM]: pending, next }));
}

// Ends the session on this device only and returns to the login page, which says so. The scope is stated: without
// it Supabase signs the member out everywhere, which would end their sessions on other devices (ASTRA-37). If the
// sign-out is refused the page says that instead of claiming it worked.
export async function signOut() {
  // "Log out" in a no-login preview (lib/preview) ends the preview: there is no session to end.
  if (await activePreviewRole()) {
    (await cookies()).set(PREVIEW_COOKIE, "", { httpOnly: true, sameSite: "lax", path: "/", maxAge: 0 });
    redirect("/login?out=1");
  }
  const sb = await supabaseServer();
  let failed = false;
  try {
    failed = !!(await sb.auth.signOut({ scope: "local" })).error;
    // Success is reported only once this device really holds no session any more.
    if (!failed) failed = !!(await sb.auth.getSession()).data.session;
  } catch { failed = true; }
  redirect(failed ? "/login?out=error" : "/login?out=1");
}
