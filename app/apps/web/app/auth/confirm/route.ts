import { NextResponse, type NextRequest } from "next/server";
import { supabaseServer } from "@/lib/supabase/server";
import { safeNextPath, siteOrigin } from "@/lib/security/safePath";
import { finishLogin } from "@/lib/auth/afterLogin";
import { loginOtpType, loginTokenHash } from "@/lib/auth/otp";

// P1-H2: the emailed link that works in any browser. The one the callback handles needs a cookie that only the
// browser that asked for the link holds, so a link opened on a phone failed. This route checks the token itself
// (verifyOtp with the token hash), which needs no cookie.
//
// Two steps on purpose. Mail scanners and link previewers fetch every link in a message with GET, and a one-time
// token spent by a scanner leaves the person with a dead link. So GET only shows a page with a Log in button. The
// token is spent by the POST that the button sends, and by nothing else. The button also means nobody is logged in
// silently by merely opening an address.

// Referrer policy: "strict-origin" never gives the address (and the token in it) away, only the site name. It must not be
// "no-referrer": with that policy browsers send "Origin: null" with the form, and the check in POST would refuse everyone.
const PAGE_HEADERS = {
  "content-type": "text/html; charset=utf-8",
  "cache-control": "no-store, max-age=0",
  "referrer-policy": "strict-origin",
  "x-robots-tag": "noindex, nofollow",
  "content-security-policy": "frame-ancestors 'none'; base-uri 'none'; form-action 'self'; default-src 'none'; style-src 'unsafe-inline'",
};

const esc = (s: string) => s.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;");

// A plain page in system colours and sizes, with the brand red on its one button: no script, no outside files, nothing that could carry the token away.
function page(body: string, status = 200): Response {
  const html = `<!doctype html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1"><meta name="referrer" content="strict-origin"><meta name="robots" content="noindex, nofollow"><title>Log in to One Big Talk</title><style>
:root{color-scheme:light dark}body{margin:0;background:Canvas;color:CanvasText;font:1rem/1.5 system-ui,sans-serif}
main{max-width:24rem;margin:0 auto;padding:4rem 1rem}h1{font-size:1.75rem;line-height:2.25rem;margin:0 0 1rem}p{margin:0 0 1rem}
button{min-height:3rem;padding:0 1.5rem;border:0;border-radius:8px;background:#D42A1C;color:#fff;font:inherit;font-weight:600;cursor:pointer}
button:focus-visible,a:focus-visible{outline:3px solid CanvasText;outline-offset:3px}a{color:LinkText}
</style></head><body><main>${body}</main></body></html>`;
  return new Response(html, { status, headers: PAGE_HEADERS });
}

function confirmPage(tokenHash: string, type: string, next: string): Response {
  return page(`<h1>Log in to One Big Talk</h1>
<p>Press the button to finish logging in on this device.</p>
<form method="post" action="/auth/confirm">
<input type="hidden" name="token_hash" value="${esc(tokenHash)}"><input type="hidden" name="type" value="${esc(type)}"><input type="hidden" name="next" value="${esc(next)}">
<button type="submit">Log in</button>
</form>
<p style="margin-top:1rem">If you did not ask for this email, close this page. Nothing happens until you press the button.</p>`);
}

// A token that is missing, wrong, used or out of date goes back to the login page, which says so plainly.
function failRedirect(origin: string, next: string): Response {
  const to = new URL("/login", origin);
  to.searchParams.set("error", "expired");
  if (next) to.searchParams.set("next", next);
  return NextResponse.redirect(to, 303);
}

export async function GET(req: NextRequest) {
  const url = new URL(req.url);
  const tokenHash = loginTokenHash(url.searchParams.get("token_hash"));
  const type = loginOtpType(url.searchParams.get("type"));
  const next = safeNextPath(url.searchParams.get("next"));
  if (!tokenHash || !type) return failRedirect(url.origin, url.searchParams.get("next") ? next : "");
  return confirmPage(tokenHash, type, next);
}

export async function POST(req: NextRequest) {
  const url = new URL(req.url);
  // Login CSRF: a form on another site must not be able to sign this browser in to someone else's account. A real
  // press comes from this site's own page, so a different Origin is refused.
  const origin = req.headers.get("origin");
  if (!origin || (origin !== url.origin && origin !== siteOrigin(req))) return page("<h1>That did not work</h1><p>Open the link in your email again and press Log in.</p>", 403);
  const form = await req.formData().catch(() => null);
  const field = (k: string) => { const v = form?.get(k); return typeof v === "string" ? v : ""; };
  const tokenHash = loginTokenHash(field("token_hash"));
  const type = loginOtpType(field("type"));
  const rawNext = field("next");
  const next = safeNextPath(rawNext);
  if (!tokenHash || !type) return failRedirect(url.origin, rawNext ? next : "");
  const sb = await supabaseServer();
  const { error } = await sb.auth.verifyOtp({ token_hash: tokenHash, type });
  if (error) return failRedirect(url.origin, rawNext ? next : "");
  // 303 so the browser follows with GET, not another POST.
  return NextResponse.redirect(new URL(await finishLogin(sb, next), url.origin), 303);
}
