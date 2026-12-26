// Where to send someone after login. Only a path on this site is accepted: it must start with one slash and
// carry no scheme, host, backslash or control character. Anything else falls back to the default, so a
// crafted login link can never send a member to another site.
// A value that is not one string (a repeated ?next=a&next=b arrives as an array) is refused like any other bad
// value instead of throwing (Codex audit, finding 45).
export function safeNextPath(next: unknown, fallback = "/today"): string {
  if (typeof next !== "string" || !next) return fallback;
  if (!next.startsWith("/") || next.startsWith("//") || next.includes("\\")) return fallback;
  if (/[\u0000-\u001f\u007f]/.test(next)) return fallback;
  try {
    const u = new URL(next, "https://site.invalid");
    if (u.origin !== "https://site.invalid") return fallback;
    // Resolving "." and ".." can leave a path that itself starts with two slashes ("/.//other.site" becomes
    // "//other.site"), which a browser reads as another site. Refuse those too.
    if (!u.pathname.startsWith("/") || u.pathname.startsWith("//")) return fallback;
    return u.pathname + u.search + u.hash;
  } catch { return fallback; }
}

// One value of a search parameter. Next gives a repeated parameter as an array; the first value is the one used.
export function firstParam(value: string | string[] | null | undefined): string | undefined {
  const v = Array.isArray(value) ? value[0] : value;
  return typeof v === "string" ? v : undefined;
}

// Where an admin or curator who has not set up a talk of their own lands after login: the console page they
// asked for, or their console's front page. Members (and anyone else) get null and go through onboarding.
export function staffLanding(role: string | null | undefined, next: string): string | null {
  const under = (prefix: string) => next === prefix || next.startsWith(prefix + "/") || next.startsWith(prefix + "?");
  if (role === "admin") return under("/admin") || under("/curate") ? next : "/admin";
  if (role === "curator") return under("/curate") ? next : "/curate";
  return null;
}

// The site's own address for links that leave the app (Stripe return pages). The configured address wins
// over whatever host header the request carried.
export function siteOrigin(req: Request): string {
  const configured = process.env.NEXT_PUBLIC_SITE_URL;
  if (configured) { try { return new URL(configured).origin; } catch { /* fall through */ } }
  return new URL(req.url).origin;
}
