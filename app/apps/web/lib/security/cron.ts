import { timingSafeEqual } from "node:crypto";

// Scheduled routes accept only the CRON_SECRET bearer token, compared in constant time. No secret set means no access.
export function cronAuthorized(req: Request): boolean {
  const secret = process.env.CRON_SECRET;
  if (!secret) return false;
  const given = Buffer.from(req.headers.get("authorization") ?? "");
  const want = Buffer.from(`Bearer ${secret}`);
  return given.length === want.length && timingSafeEqual(given, want);
}
