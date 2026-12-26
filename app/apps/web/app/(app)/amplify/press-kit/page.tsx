import { ErrorNote } from "@/components/ui/ErrorNote";
import { redirect } from "next/navigation";
import { currentUser, supabaseServer } from "@/lib/supabase/server";
import { currentTalk } from "@/lib/talks";
import { safeSelect } from "@/lib/phase2-server";
import { PressKit } from "@/components/amplify/PressKit";
import { officialVideoUrl } from "@/lib/amplify/rules";
import { requireFlag } from "@/lib/feature-flags";
import type { PressKitContent } from "@/lib/phase2-client";

export const dynamic = "force-dynamic";

export default async function PressKitPage() {
  await requireFlag(["press_kit"]);
  const user = await currentUser();
  if (!user) redirect("/login?next=/amplify/press-kit");
  const talk = await currentTalk(user.id);
  if (!talk) redirect("/onboarding");
  const sb = await supabaseServer();
  const [{ data: kit, error }, profile, stages, idea, t] = await Promise.all([
    sb.from("press_kits").select("content, updated_at").eq("talk_id", talk.id).eq("user_id", user.id).maybeSingle(),
    safeSelect<any>(sb.from("profiles").select("display_name").eq("user_id", user.id).maybeSingle()),
    safeSelect<any[]>(sb.from("prior_stages").select("organization, city, year, topic").eq("user_id", user.id).order("year", { ascending: false }).limit(10)),
    safeSelect<any>(sb.from("ideas").select("title_working, throughline, belief_challenged, evidence_notes, audience_action, why_this_speaker").eq("talk_id", talk.id).eq("status", "locked").limit(1).maybeSingle()),
    safeSelect<any>(sb.from("talks").select("title, publication, published_url, event_name_manual, events:tracked_catalogue_events(name)").eq("id", talk.id).maybeSingle()),
  ]);
  if (error) return <ErrorNote>Could not load your press kit. Reload the page and try again.</ErrorNote>;
  const priorStages = (stages ?? []).map((s) => [s.organization, s.city, s.year].filter(Boolean).join(", ") + (s.topic ? `: ${s.topic}` : ""));
  const defaults: PressKitContent = {
    one_sentence_idea: (idea?.throughline || idea?.title_working || idea?.belief_challenged || talk.title || "").trim(), bio: "", abstract: "", pull_quotes: [], official_video_url: officialVideoUrl(t) ?? "",
    speaking_topics: talk.title ? [talk.title] : [], prior_stages: priorStages, contact_email: user.email ?? "", contact_website: "", speaker_name: profile?.display_name ?? "",
    event_name: t?.events?.name ?? t?.event_name_manual ?? "",
  };
  // Pre-filled values that the saved copy does not hold yet (no saved copy at all, or a field added since) show in the
  // preview but would be missing from a download, so downloads wait for one save.
  const savedContent = (kit?.content ?? {}) as Record<string, unknown>;
  const prefillUnsaved = !kit || (Object.keys(defaults) as (keyof PressKitContent)[]).some((k) => k !== "official_video_url" && !(k in savedContent) && (Array.isArray(defaults[k]) ? (defaults[k] as unknown[]).length > 0 : !!defaults[k]));
  return <PressKit talkId={talk.id} initial={{ ...defaults, ...(kit?.content ?? {}), official_video_url: defaults.official_video_url }} neverSaved={prefillUnsaved} updatedAt={kit ? (kit.updated_at ?? undefined) : null} />;
}
