import { redirect } from "next/navigation";
import { supabaseServer } from "@/lib/supabase/server";

export async function requireFlag(requiredFlags: string[]) {
  const { data } = await (await supabaseServer())
    .from("feature_flags")
    .select("key")
    .eq("enabled", true)
    .in("key", requiredFlags);

  if (!data?.length) redirect("/today");
}
