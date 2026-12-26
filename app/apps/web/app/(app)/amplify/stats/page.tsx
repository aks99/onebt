import { ErrorNote } from "@/components/ui/ErrorNote";
import { redirect } from "next/navigation";
import { currentUser, supabaseServer } from "@/lib/supabase/server";
import { currentTalk } from "@/lib/talks";
import { StatsOutcomes } from "@/components/amplify/StatsOutcomes";
import { officialVideoUrl } from "@/lib/amplify/rules";
import { requireFlag } from "@/lib/feature-flags";

export const dynamic = "force-dynamic";

export default async function StatsPage() {
  await requireFlag(["talk_stats", "outcome_capture"]);
  const user = await currentUser();
  if (!user) redirect("/login?next=/amplify/stats");
  const talk = await currentTalk(user.id);
  if (!talk) redirect("/onboarding");
  const sb = await supabaseServer();
  const [{ data: stats, error: statsError }, { data: outcomes, error: outcomesError }] = await Promise.all([
    sb.from("talk_stats").select("*").eq("talk_id", talk.id).order("on_date", { ascending: true }),
    sb.from("outcomes").select("id, kind, note, amount_cents, consent_to_share, occurred_at").eq("user_id", user.id).eq("talk_id", talk.id).order("created_at", { ascending: false }),
  ]);
  if (statsError || outcomesError) return <ErrorNote>Could not load your stats and outcomes. Reload the page and try again.</ErrorNote>;
  const num = (v: unknown) => (v == null ? null : Number(v));
  const latestReading = stats?.at(-1);
  const sourceUrl = latestReading?.source_url ?? officialVideoUrl(talk);
  return <StatsOutcomes talkId={talk.id} sourceUrl={sourceUrl} todayIso={new Date().toISOString().slice(0, 10)}
    initialStats={(stats ?? []).map((s) => ({ on_date: s.on_date, views: num(s.views), likes: num(s.likes), comments: num(s.comments) }))} initialOutcomes={outcomes ?? []} />;
}
