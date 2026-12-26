import { createClient } from "@supabase/supabase-js";

// Cookie-less anonymous Supabase client for public, ISR-cached routes and pages.
// Avoids calling cookies() so Next.js respects `export const revalidate`.
// Returns null when public Supabase env vars are absent (e.g. env-less CI builds).
export function supabasePublic() {
  const url = process.env.NEXT_PUBLIC_SUPABASE_URL;
  const anonKey = process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY;
  if (!url?.trim() || !anonKey?.trim()) return null;
  return createClient(url, anonKey, {
    auth: { persistSession: false, autoRefreshToken: false },
  });
}

// Public pages and routes that are cached and regenerated on a timer (ISR) must not turn a failed database read
// into a successful render: Next would store that fallback in place of the last good response and serve it until
// the next regeneration, long after the database is back (Codex audit, finding 20). Throwing instead makes Next
// keep serving the last good response and try again on the next request.
//
// The one place a fallback is still rendered is the production build itself, where there is no earlier response
// to keep and a throw would fail the deploy.
export class PublicDataUnavailable extends Error {
  constructor(what: string, cause?: unknown) {
    super(`Public data could not be loaded: ${what}`);
    this.name = "PublicDataUnavailable";
    if (cause !== undefined) (this as { cause?: unknown }).cause = cause;
  }
}

/** True while `next build` is prerendering pages. */
export function isBuildPrerender(): boolean {
  return process.env.NEXT_PHASE === "phase-production-build";
}
