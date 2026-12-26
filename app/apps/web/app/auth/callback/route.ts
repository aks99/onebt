import { NextResponse, type NextRequest } from "next/server";
import { supabaseServer } from "@/lib/supabase/server";
import { safeNextPath } from "@/lib/security/safePath";
import { finishLogin } from "@/lib/auth/afterLogin";

// Exchanges the magic-link code for a session, then sends the member on (lib/auth/afterLogin). New accounts land in
// onboarding. This needs the cookie of the browser that asked for the link. A link that carries a token_hash instead
// (the email template change in P1-H2) is handed to /auth/confirm, which works in any browser and waits for a press.
export async function GET(req: NextRequest) {
  const url = new URL(req.url);
  const code = url.searchParams.get("code");
  const next = safeNextPath(url.searchParams.get("next"));
  if (code) {
    const sb = await supabaseServer();
    const { error } = await sb.auth.exchangeCodeForSession(code);
    if (!error) return NextResponse.redirect(new URL(await finishLogin(sb, next), url.origin));
  } else if (url.searchParams.get("token_hash")) {
    const to = new URL("/auth/confirm", url.origin);
    to.search = url.search;
    return NextResponse.redirect(to);
  }
  const back = new URL("/login", url.origin);
  back.searchParams.set("error", "expired");
  if (url.searchParams.get("next")) back.searchParams.set("next", next);   // the way on survives a failed link
  return NextResponse.redirect(back);
}
