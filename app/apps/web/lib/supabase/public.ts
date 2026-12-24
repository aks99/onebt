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
