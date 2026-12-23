import { createServerClient } from "@supabase/ssr";
import { NextResponse, type NextRequest } from "next/server";

// Refreshes the session cookie and sends signed-out visitors away from member screens.
const memberPrefixes = ["/today", "/journey", "/find", "/write", "/deliver", "/amplify", "/me", "/admin", "/curate", "/onboarding"];

export async function middleware(req: NextRequest) {
  let res = NextResponse.next({ request: req });
  const sb = createServerClient(process.env.NEXT_PUBLIC_SUPABASE_URL!, process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY!, {
    cookies: {
      getAll: () => req.cookies.getAll(),
      setAll: (list) => { list.forEach(({ name, value }) => req.cookies.set(name, value)); res = NextResponse.next({ request: req }); list.forEach(({ name, value, options }) => res.cookies.set(name, value, options)); },
    },
  });
  const { data } = await sb.auth.getUser();
  const path = req.nextUrl.pathname;
  req.headers.set("x-pathname", path);
  res = NextResponse.next({ request: req });
  if (data.user) {
    const { data: role } = await sb.from("user_roles").select("access").eq("user_id", data.user.id).maybeSingle();
    if (role?.access === "paused" || role?.access === "removed") {
      if (path.startsWith("/api/") && path !== "/api/billing/portal") return NextResponse.json({ error: "ACCOUNT_INACTIVE" }, { status: 403 });
      if (memberPrefixes.some((p) => path.startsWith(p)) && path !== "/login") { const url = req.nextUrl.clone(); url.pathname = "/login"; url.searchParams.set("access", role.access); return NextResponse.redirect(url); }
    }
  }
  if (!data.user && memberPrefixes.some((p) => path.startsWith(p))) {
    const url = req.nextUrl.clone(); url.pathname = "/login"; url.searchParams.set("next", path);
    return NextResponse.redirect(url);
  }
  return res;
}
export const config = { matcher: ["/((?!_next/static|_next/image|favicon.ico|api/stripe/webhook).*)"] };
