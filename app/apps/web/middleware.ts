import { createServerClient } from "@supabase/ssr";
import { NextResponse, type NextRequest } from "next/server";
import { inactiveAccess } from "@/lib/access";
import { PREVIEW_COOKIE, PREVIEW_COOKIE_MAX_AGE, PREVIEW_HEADER, PREVIEW_PARAM, isPreviewBlockedRequest, previewAppliesTo, resolvePreview } from "@/lib/preview/gate";

// Refreshes the session cookie and sends signed-out visitors away from member screens.
const memberPrefixes = ["/today", "/journey", "/find", "/write", "/deliver", "/amplify", "/me", "/admin", "/curate", "/onboarding", "/reviews"];

// The preview cookie is cleared on whatever response this request ends with, a redirect included.
function clearPreviewCookie(res: NextResponse): NextResponse {
  res.cookies.set(PREVIEW_COOKIE, "", { httpOnly: true, sameSite: "lax", path: "/", maxAge: 0 });
  return res;
}

export async function middleware(req: NextRequest) {
  // The internal preview header is written here and nowhere else. Whatever the client sent under that name is
  // removed on every request, before anything reads it, with preview on or off.
  req.headers.delete(PREVIEW_HEADER);
  req.headers.set("x-pathname", req.nextUrl.pathname);
  const path = req.nextUrl.pathname;

  // No-login preview roles (lib/preview/gate.ts). With the gate closed this always answers "no role, leave the
  // cookie alone", and everything below runs exactly as it does without the feature.
  const preview = resolvePreview({ param: req.nextUrl.searchParams.get(PREVIEW_PARAM), cookie: req.cookies.get(PREVIEW_COOKIE)?.value });
  // Preview is read-only. A write to an API route is refused here, so it never reaches billing, email or the model.
  if (preview.role && isPreviewBlockedRequest(path, req.method)) {
    return NextResponse.json({ error: "PREVIEW_READ_ONLY", message: "Preview mode shows sample data. Nothing is saved or sent." }, { status: 403 });
  }
  // The login form, the auth callback and every API route that is not a listed read run on normal authentication.
  // A real sign-in ends the preview.
  const previewRole = previewAppliesTo(path) ? preview.role : null;
  const endPreview = preview.cookie === "clear" || (preview.role !== null && path.startsWith("/auth/"));
  if (previewRole) {
    // The role travels to this same request's server code in the header, so the first request already renders as
    // that role. No Supabase session is read and no redirect to /login or /onboarding is made.
    req.headers.set(PREVIEW_HEADER, previewRole);
    // The page is rendered without ?a=..., so no screen has to know about the parameter (the Event Finder, for one,
    // sends a free member with any query string back to the bare address). The address bar is not changed.
    const bare = req.nextUrl.clone();
    bare.searchParams.delete(PREVIEW_PARAM);
    const previewRes = req.nextUrl.searchParams.has(PREVIEW_PARAM) ? NextResponse.rewrite(bare, { request: req }) : NextResponse.next({ request: req });
    if (preview.cookie === "set") previewRes.cookies.set(PREVIEW_COOKIE, previewRole, { httpOnly: true, sameSite: "lax", path: "/", maxAge: PREVIEW_COOKIE_MAX_AGE, secure: req.nextUrl.protocol === "https:" });
    return previewRes;
  }

  let res = NextResponse.next({ request: req });
  const sb = createServerClient(process.env.NEXT_PUBLIC_SUPABASE_URL!, process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY!, {
    cookies: {
      getAll: () => req.cookies.getAll(),
      setAll: (list) => { list.forEach(({ name, value }) => req.cookies.set(name, value)); res = NextResponse.next({ request: req }); list.forEach(({ name, value, options }) => res.cookies.set(name, value, options)); },
    },
  });
  const { data } = await sb.auth.getUser();
  const done = (out: NextResponse) => (endPreview ? clearPreviewCookie(out) : out);
  if (data.user) {
    const { data: role } = await sb.from("user_roles").select("access").eq("user_id", data.user.id).maybeSingle();
    const blocked = inactiveAccess(role?.access);
    if (blocked) {
      if (path.startsWith("/api/") && path !== "/api/billing/portal") return done(NextResponse.json({ error: "ACCOUNT_INACTIVE" }, { status: 403 }));
      if (memberPrefixes.some((p) => path.startsWith(p)) && path !== "/login") { const url = req.nextUrl.clone(); url.pathname = "/login"; url.searchParams.set("access", blocked); return done(NextResponse.redirect(url)); }
    }
  }
  if (!data.user && memberPrefixes.some((p) => path.startsWith(p))) {
    // Keep the query string with the return path, so a member whose session ran out on the way back from
    // checkout (/me/plan?purchased=1) or on a filtered screen lands on the same view after logging in.
    const url = req.nextUrl.clone(); url.pathname = "/login"; url.search = ""; url.searchParams.set("next", path + req.nextUrl.search);
    return done(NextResponse.redirect(url));
  }
  return done(res);
}
export const config = { matcher: ["/((?!_next/static|_next/image|favicon.ico|icon.svg|apple-icon.png|api/stripe/webhook).*)"] };
