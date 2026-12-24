import { NextResponse } from "next/server";
import { PublicDataUnavailable, isBuildPrerender, supabasePublic } from "@/lib/supabase/public";

// Public counts (open calls, founding seats left). Readable by anyone; cached for a minute.
export const revalidate = 60;

const UNKNOWN = { open_calls: null, founding_seats_remaining: null };

export async function GET() {
  // A count that cannot be read is null, never zero: zero founding seats means the regular price.
  const sb = supabasePublic();
  // No public configuration (an env-less build): there is nothing to read, now or on the next attempt.
  if (!sb) return NextResponse.json(UNKNOWN);
  let failure: unknown = null;
  try {
    const { data, error } = await sb.from("public_counts").select("*").maybeSingle();
    if (!error && data) return NextResponse.json({ open_calls: data.open_calls ?? null, founding_seats_remaining: data.founding_seats_remaining ?? null });
    failure = error ?? new Error("public_counts returned no row");
  } catch (e) { failure = e; }
  // A failed read is not a response worth caching. Returning the nulls here would replace the last good counts in
  // the cache for the next minute even after the database is back; throwing keeps the last good response and
  // retries on the next request (Codex audit, finding 20). Callers already treat a failed request as "unknown".
  // The build's own prerender has no earlier response to keep, so it stores the nulls for its first minute.
  if (isBuildPrerender()) return NextResponse.json(UNKNOWN);
  throw new PublicDataUnavailable("public counts", failure);
}
