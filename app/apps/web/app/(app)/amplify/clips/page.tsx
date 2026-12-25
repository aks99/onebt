import { redirect } from "next/navigation";
import { currentUser, supabaseServer } from "@/lib/supabase/server";
import { currentTalk } from "@/lib/talks";
import { lockedScript, safeSelect } from "@/lib/phase2-server";
import { ClipsQuotes } from "@/components/amplify/ClipsQuotes";
import { requireFlag } from "@/lib/feature-flags";
import type { CarouselSlide, Clip, Quote } from "@/lib/phase2-client";

export const dynamic = "force-dynamic";

export default async function ClipsPage() {
  await requireFlag(["clip_plan", "quote_cards"]);
  const user = await currentUser();
  if (!user) redirect("/login?next=/amplify/clips");
  const talk = await currentTalk(user.id);
  if (!talk) redirect("/onboarding");
  const sb = await supabaseServer();
  const [plan, kit, script, profile] = await Promise.all([
    safeSelect<any>(sb.from("clip_plans").select("id, revision, clips").eq("talk_id", talk.id).order("created_at", { ascending: false }).order("id", { ascending: false }).limit(1).maybeSingle()),
    safeSelect<any>(sb.from("quote_kits").select("*").eq("talk_id", talk.id).limit(1).maybeSingle()),
    lockedScript(sb, talk.id),
    safeSelect<any>(sb.from("profiles").select("display_name").eq("user_id", user.id).maybeSingle()),
  ]);
  return <ClipsQuotes talkId={talk.id} initialClips={(plan?.clips as Clip[]) ?? []} initialPlan={{ id: plan?.id ?? null, revision: plan?.revision ?? null }} initialQuotes={(kit?.quotes as Quote[]) ?? []} initialCarousel={(kit?.carousel as CarouselSlide[]) ?? []} kitUpdatedAt={kit ? (kit.updated_at ?? undefined) : null}
    scriptText={script.text} scriptLocked={script.locked} speakerName={profile?.display_name ?? ""} />;
}
