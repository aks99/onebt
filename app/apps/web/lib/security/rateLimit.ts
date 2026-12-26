import { createHash } from "node:crypto";
import type { SupabaseClient } from "@supabase/supabase-js";
import { isLiveProduction } from "@/lib/config/env";

// Rate limits for the public endpoints and for checkout creation (build step 14). The count lives in the
// database (rate_limit_hit, migration 16) because serverless instances share no memory. Raw addresses are
// never stored: the subject is a salted hash. If the limiter cannot be reached the request is refused,
// so an outage never turns into open spending.

export const LIMITS = {
  ideaTestPerAddress: { limit: 5, windowSeconds: 3600 },
  ideaTestAll: { limit: 300, windowSeconds: 86400 },
  emailCapturePerAddress: { limit: 5, windowSeconds: 3600 },
  emailCaptureAll: { limit: 1000, windowSeconds: 86400 },
  // Typed login codes (P1-H2): six to ten digits can be guessed, so tries are counted per email address and per visitor.
  loginCodePerEmail: { limit: 6, windowSeconds: 900 },
  loginCodePerAddress: { limit: 15, windowSeconds: 900 },
  checkoutPerMember: { limit: 6, windowSeconds: 3600 },
} as const;

// The first address in x-forwarded-for is the visitor on Vercel; x-real-ip is the fallback.
export function clientAddress(req: Request): string {
  const fwd = req.headers.get("x-forwarded-for") ?? "";
  return fwd.split(",")[0]?.trim() || req.headers.get("x-real-ip")?.trim() || "unknown";
}

export function subjectHash(value: string): string {
  // A salt everyone can read in the source is no salt. On the live site one of the secrets stands in when none is set, and
  // with no secret at all this throws.
  const salt = process.env.RATE_LIMIT_SALT || process.env.CRON_SECRET || process.env.SUPABASE_SERVICE_ROLE_KEY || (isLiveProduction() ? "" : "one-big-talk");
  if (!salt) throw new Error("RATE_LIMIT_SALT is not set");
  return createHash("sha256").update(`${salt}:${value}`).digest("hex").slice(0, 40);
}

export async function underLimit(db: SupabaseClient, bucket: string, subject: string, rule: { limit: number; windowSeconds: number }): Promise<boolean> {
  try {
    const { data, error } = await db.rpc("rate_limit_hit", { p_bucket: bucket, p_subject: subject, p_limit: rule.limit, p_window_seconds: rule.windowSeconds });
    if (error) return false;
    return data === true;
  } catch { return false; }
}

// A visitor is under the limit only when both their own count and the site-wide daily count allow it.
export async function visitorUnderLimit(db: SupabaseClient, req: Request, bucket: string, perAddress: { limit: number; windowSeconds: number }, all: { limit: number; windowSeconds: number }): Promise<boolean> {
  if (!(await underLimit(db, bucket, subjectHash(clientAddress(req)), perAddress))) return false;
  return underLimit(db, `${bucket}:all`, "all", all);
}
