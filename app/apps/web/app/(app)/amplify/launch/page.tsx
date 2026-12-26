import { readPlanState } from "@/lib/access";
import { redirect } from "next/navigation";
import { currentUser, supabaseServer } from "@/lib/supabase/server";
import { currentTalk } from "@/lib/talks";
import { Launch } from "@/components/amplify/Launch";
import { parseDateRange } from "@/lib/amplify/dateRange";
import { isOfficialUrl, type CopyKit, type PlanItem, type PublicationState, type UploadPack } from "@/lib/amplify/rules";

export const dynamic = "force-dynamic";
// This page hosts AI server actions (see the actions file), which can run for up to a minute.
export const maxDuration = 60;

export default async function LaunchPage() {
  const user = await currentUser();
  if (!user) redirect("/login?next=/amplify/launch");
  const talk = await currentTalk(user.id);
  if (!talk) redirect("/onboarding");
  const sb = await supabaseServer();
  const [{ data: t }, { data: lp }, { data: profile }, { data: idea }, { data: access, error: accessError }, { data: publishedTalks }] = await Promise.all([
    sb.from("talks").select("publication, published_url, published_at, event_date, event_name_manual, events:tracked_catalogue_events(name)").eq("id", talk.id).maybeSingle(),
    sb.from("launch_plans").select("plan, copy_kit, upload_pack, organizer_timeline, expected_upload_window").eq("talk_id", talk.id).maybeSingle(),
    sb.from("profiles").select("display_name").eq("user_id", user.id).maybeSingle(),
    sb.from("ideas").select("id").eq("talk_id", talk.id).eq("status", "locked").maybeSingle(),
    sb.rpc("has_member_access", { p_user: user.id }),
    sb.rpc("published_talk_count"),
  ]);
  const planState = access ? undefined : accessError ? null : await readPlanState(sb, user.id).catch(() => null);
  // Inclusive dates, as the member entered them. The stored range excludes its end, so the bounds are read (ASTRA-40).
  const window = parseDateRange(lp?.expected_upload_window as string | null);
  const eventName = ((t as any)?.events?.name as string | undefined) ?? (t as any)?.event_name_manual ?? "the TEDx event";
  const year = t?.event_date ? new Date(t.event_date).getUTCFullYear() : new Date().getUTCFullYear();
  return <Launch talkId={talk.id} publication={(t?.publication as PublicationState) ?? "not_delivered"} publishedUrl={isOfficialUrl(t?.published_url) ? t!.published_url : null} publishedAt={t?.published_at ?? null} eventName={eventName} eventDate={t?.event_date ?? null} year={year}
    organizerTimeline={lp?.organizer_timeline ?? null} windowStart={window?.start ?? null} windowEnd={window?.end ?? window?.start ?? null}
    plan={((lp?.plan as PlanItem[] | null) ?? [])} kit={((lp?.copy_kit as CopyKit | null) ?? {})} pack={((lp?.upload_pack as UploadPack | null) ?? {})}
    displayName={profile?.display_name ?? ""} hasMemberAccess={!!access} planState={planState} ideaLocked={!!idea} publishedTalks={Number(publishedTalks ?? 0)} todayIso={new Date().toISOString().slice(0, 10)} />;
}
