// The "check your email" page after a magic link request. It names the address the link went to and offers
// "Send it again". The address is kept out of the URL (it would land in history and logs), so it is held in a
// short-lived cookie.
//
// One cookie shared by every request was wrong (Codex audit, finding 19): asking for a link for address A, then for
// address B in another tab, left the A page resending to B. Each request now has its own id. The id travels in the
// confirmation URL and in the resend form, and names the cookie that holds that request's address, so a page can
// only ever resend to the address it shows.

export const PENDING_LOGIN_COOKIE_PREFIX = "obt_login_email_";
/** The search parameter and form field that carry the request id. */
export const PENDING_LOGIN_PARAM = "p";
export const PENDING_LOGIN_MAX_AGE_SECONDS = 900;
/** Requests remembered at once; the oldest cookies beyond this are dropped so the header stays small. */
export const PENDING_LOGIN_MAX = 5;

const ID = /^[a-z0-9]{8,32}$/;

/** The id if it is one this code made, else "". Anything else (an array, a path, a cookie name) is refused. */
export function pendingLoginId(value: unknown): string {
  return typeof value === "string" && ID.test(value) ? value : "";
}

export function newPendingLoginId(): string {
  return crypto.randomUUID().replace(/-/g, "").slice(0, 16);
}

export function pendingLoginCookieName(id: string): string {
  return `${PENDING_LOGIN_COOKIE_PREFIX}${id}`;
}

/** The names of pending-request cookies beyond the newest `keep`, given the cookie names in the order they were sent. */
export function pendingLoginOverflow(names: string[], keep = PENDING_LOGIN_MAX): string[] {
  const pending = names.filter((n) => n.startsWith(PENDING_LOGIN_COOKIE_PREFIX) && pendingLoginId(n.slice(PENDING_LOGIN_COOKIE_PREFIX.length)));
  return pending.length > keep ? pending.slice(0, pending.length - keep) : [];
}

// Supabase reports a cooldown in more than one shape (finding 44): HTTP 429, a code such as
// "over_email_send_rate_limit" or "over_request_rate_limit", or only a message ("For security purposes, you can
// only request this after 59 seconds"). Any of them is the cooldown notice, never the wrong-address error.
export function isLinkRateLimited(error: { message?: string | null; status?: number | null; code?: string | null } | null | undefined): boolean {
  if (!error) return false;
  if (error.status === 429) return true;
  if (/rate_limit/i.test(String(error.code ?? ""))) return true;
  return /rate|too many|only request this after/i.test(String(error.message ?? ""));
}
