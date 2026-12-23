import { NextResponse } from "next/server";
import { supabaseServer } from "@/lib/supabase/server";

// Public counts (open calls, founding seats left). Readable by anyone; cached for a minute.
export const revalidate = 60;
export async function GET() {
  // A count that cannot be read is null, never zero: zero founding seats means the regular price.
  try {
    const sb = await supabaseServer();
    const { data, error } = await sb.from("public_counts").select("*").maybeSingle();
    if (error || !data) return NextResponse.json({ open_calls: null, founding_seats_remaining: null });
    return NextResponse.json({ open_calls: data.open_calls ?? null, founding_seats_remaining: data.founding_seats_remaining ?? null });
  } catch { return NextResponse.json({ open_calls: null, founding_seats_remaining: null }); }
}
