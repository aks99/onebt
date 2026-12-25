// No-login preview roles (?a=admin, ?a=trial, ?a=paid, ?a=off).
//
// This file is the security gate and nothing else. It is pure (no next/headers, no Supabase), so the middleware,
// server code and tests all read the same rule:
//
//   preview is on ONLY when ENABLE_DEV_PREVIEW is "1" or "true" AND this is not a live site: on Vercel, VERCEL_ENV must
//   say "preview" or "development". Off Vercel there is no VERCEL_ENV, and the flag alone decides.
//
// When the gate is closed the query parameter, the cookie and the internal request header are all ignored: every
// function here answers "no role", and the callers fall through to normal authentication untouched.

export const PREVIEW_PARAM = "a";
export const PREVIEW_OFF = "off";
export const PREVIEW_COOKIE = "obt_preview_role";
/** Set by the middleware only, after it has removed any copy the client sent. Never trusted from outside. */
export const PREVIEW_HEADER = "x-obt-preview-role";
export const PREVIEW_COOKIE_MAX_AGE = 28800; // 8 hours

export const PREVIEW_ROLES = ["admin", "trial", "paid"] as const;
export type PreviewRole = (typeof PREVIEW_ROLES)[number];

export interface PreviewEnv { ENABLE_DEV_PREVIEW?: string | undefined; VERCEL_ENV?: string | undefined; VERCEL?: string | undefined }

// Read with plain property access so the values are present in the middleware (edge) bundle as well.
function processEnv(): PreviewEnv {
  return { ENABLE_DEV_PREVIEW: process.env.ENABLE_DEV_PREVIEW, VERCEL_ENV: process.env.VERCEL_ENV, VERCEL: process.env.VERCEL };
}

/** The gate. Both conditions must hold; anything else (unset, "0", "false", production, an unknown environment) is off. */
export function isPreviewEnabled(env: PreviewEnv = processEnv()): boolean {
  const flag = env.ENABLE_DEV_PREVIEW;
  if (flag !== "1" && flag !== "true") return false;
  if (env.VERCEL_ENV === "preview" || env.VERCEL_ENV === "development") return true;
  return !env.VERCEL_ENV && !env.VERCEL;
}

/** A role name, or null for anything that is not exactly one of the three. */
export function parsePreviewRole(value: unknown): PreviewRole | null {
  return typeof value === "string" && (PREVIEW_ROLES as readonly string[]).includes(value) ? (value as PreviewRole) : null;
}

export interface PreviewDecision {
  /** The role this request runs as, or null for normal authentication. */
  role: PreviewRole | null;
  /** What to do with the cookie on the response. */
  cookie: "set" | "clear" | "keep";
}

const NO_PREVIEW: PreviewDecision = { role: null, cookie: "keep" };

/**
 * Decides the preview role of one request from its ?a= value and its cookie.
 *  - gate closed: no role, cookie left alone (it is ignored, so there is nothing to do with it);
 *  - ?a=off: no role, cookie cleared;
 *  - ?a=admin|trial|paid: that role, cookie written (a new value replaces the old one at once);
 *  - no usable ?a=: the role in the cookie, if it is a valid one.
 * The internal header is not an input here on purpose: a header that arrives with the request is never a source.
 */
export function resolvePreview(input: { param: string | null | undefined; cookie: string | null | undefined }, env: PreviewEnv = processEnv()): PreviewDecision {
  if (!isPreviewEnabled(env)) return NO_PREVIEW;
  if (input.param === PREVIEW_OFF) return { role: null, cookie: "clear" };
  const fromParam = parsePreviewRole(input.param);
  if (fromParam) return { role: fromParam, cookie: "set" };
  const fromCookie = parsePreviewRole(input.cookie);
  if (fromCookie) return { role: fromCookie, cookie: "keep" };
  return NO_PREVIEW;
}

// Paths that always run on normal authentication, whatever the cookie says: the login form (so a real magic link
// can be requested while a preview cookie is still around) and the auth callback (which signs a real person in).
const NORMAL_AUTH_PREFIXES = ["/login", "/auth"];
export function isNormalAuthPath(pathname: string): boolean {
  return NORMAL_AUTH_PREFIXES.some((p) => pathname === p || pathname.startsWith(p + "/"));
}

const isApiPath = (pathname: string) => pathname === "/api" || pathname.startsWith("/api/");

/** Preview is read-only: a write sent to an API route while a preview role is active is refused by the middleware. */
export function isPreviewBlockedRequest(pathname: string, method: string): boolean {
  if (!isApiPath(pathname)) return false;
  const m = method.toUpperCase();
  return m !== "GET" && m !== "HEAD" && m !== "OPTIONS";
}

// The API routes a preview role may read. This is an allowlist on purpose: each route here reads only through the
// request-bound client (which is the sample data in preview) and never touches the service role, billing, email
// or the model. A route that is not listed runs on normal authentication, so a new route that checks "is this an
// admin" and then reads real data with the service role cannot be opened by ?a=admin. tests/preview-roles.test.ts
// checks every listed route against that rule.
// /api/public-counts is public and takes no part in the role; it is listed so the upgrade sheet's seat count loads
// in a preview without a session lookup. /api/me/plan-state is the sheet's other read: the member's own plan and pause.
export const PREVIEW_API_READS = ["/api/reviews", "/api/admin/reviews", "/api/admin/reports/export", "/api/curate/claims", "/api/phase2/amplify", "/api/phase2b", "/api/public-counts", "/api/me/plan-state"];
export const PREVIEW_API_READ_PREFIXES = ["/api/export/"];
export function isPreviewReadableApi(pathname: string): boolean {
  return PREVIEW_API_READS.includes(pathname) || PREVIEW_API_READ_PREFIXES.some((p) => pathname.startsWith(p));
}

/** Whether a preview role applies to this path at all: every page, and the listed API reads. */
export function previewAppliesTo(pathname: string): boolean {
  if (isNormalAuthPath(pathname)) return false;
  return !isApiPath(pathname) || isPreviewReadableApi(pathname);
}

// Every sample member's id starts with this (lib/preview/data.ts builds them), so code that must skip sample
// members, such as product analytics, can tell without loading the sample data.
export const PREVIEW_USER_ID_PREFIX = "0b7e0000-0001-4000-8000-";
export function isPreviewUserId(id: string | null | undefined): boolean {
  return typeof id === "string" && id.startsWith(PREVIEW_USER_ID_PREFIX);
}

export const PREVIEW_ROLE_LABEL: Record<PreviewRole, string> = {
  admin: "Admin",
  trial: "Free plan (Spark)",
  paid: "Paid member",
};
