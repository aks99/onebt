import { createServerClient } from "@supabase/ssr";
import { cookies } from "next/headers";
import { previewSupabase } from "@/lib/preview/server";

// The client bound to the request cookies.
async function sessionClient() {
  const store = await cookies();
  return createServerClient(process.env.NEXT_PUBLIC_SUPABASE_URL!, process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY!, {
    cookies: {
      getAll: () => store.getAll(),
      setAll: (list) => { try { list.forEach(({ name, value, options }) => store.set(name, value, options)); } catch { /* read-only in server components */ } },
    },
  });
}

// Server-side Supabase client bound to the request cookies. RLS applies: the member sees own rows only.
export async function supabaseServer() {
  // A no-login preview role (lib/preview) gets sample data and never a connection. This is null unless the preview
  // gate is open (ENABLE_DEV_PREVIEW on, not production) and the middleware marked this request with a role.
  const preview = await previewSupabase();
  if (preview) return preview as unknown as Awaited<ReturnType<typeof sessionClient>>;
  return sessionClient();
}

export async function currentUser() {
  const sb = await supabaseServer();
  const { data } = await sb.auth.getUser();
  return data.user;
}
