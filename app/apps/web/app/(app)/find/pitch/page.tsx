import { redirect } from "next/navigation";
import { currentUser, supabaseServer } from "@/lib/supabase/server";
import { currentTalk } from "@/lib/talks";
import { PitchStudio, type PackRow } from "@/components/pipeline/PitchStudio";
import { normalizePackFields } from "@/lib/pipeline/formMapper";

export const dynamic = "force-dynamic";
// The page hosts server actions that call the AI service (a write can take longer than the host default).
export const maxDuration = 60;

export default async function PitchPage() {
  const user = await currentUser();
  if (!user) redirect("/login?next=/find/pitch");
  const talk = await currentTalk(user.id);
  if (!talk) redirect("/onboarding");
  const sb = await supabaseServer();
  const [{ data: pack }, { data: idea }, { count: samples }, { data: access }, { count: packs }] = await Promise.all([
    sb.from("pitch_packs").select("*").eq("talk_id", talk.id).order("version", { ascending: false }).limit(1).maybeSingle(),
    sb.from("ideas").select("id").eq("talk_id", talk.id).eq("status", "locked").maybeSingle(),
    sb.from("writing_samples").select("id", { count: "exact", head: true }).eq("user_id", user.id),
    sb.rpc("has_member_access", { p_user: user.id }),
    sb.from("pitch_packs").select("id", { count: "exact", head: true }).eq("user_id", user.id),
  ]);
  // The free plan includes one Pitch Pack, counted across the member's talks, as the database counts it.
  const row = pack ? ({ ...pack, fields: normalizePackFields(pack.fields), ai_fields: normalizePackFields(pack.ai_fields) } as PackRow) : null;
  return <PitchStudio pack={row} hasLockedIdea={!!idea} hasSample={(samples ?? 0) > 0} packsLeft={access ? null : pack || (packs ?? 0) > 0 ? 0 : 1} />;
}
