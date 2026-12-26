import { notFound, redirect } from "next/navigation";
import { currentUser, supabaseServer } from "@/lib/supabase/server";
import { supabaseAdmin } from "@/lib/supabase/admin";
import { orPreview } from "@/lib/preview/server";
import { readAllowanceSnapshot } from "@/lib/allowances";
import { ApplicationDetail, type AppDetail, type AppEvent } from "@/components/pipeline/ApplicationDetail";
import { fieldsForEvent } from "@/lib/pipeline/formMapper";

export const dynamic = "force-dynamic";
// The page hosts server actions that call the AI service (a write can take longer than the host default).
export const maxDuration = 60;

export default async function ApplicationPage({ params }: { params: Promise<{ appId: string }> }) {
  const { appId } = await params;
  const user = await currentUser();
  if (!user) redirect(`/login?next=/find/applications/${appId}`);
  const sb = await supabaseServer();
  const { data: app } = await sb.from("applications").select("*, events:tracked_catalogue_events(*)").eq("id", appId).maybeSingle();
  if (!app) notFound();
  const [{ data: pack }, { snap: allowance }, { data: access }, flag, { data: paid }] = await Promise.all([
    sb.from("pitch_packs").select("id").eq("talk_id", app.talk_id).limit(1).maybeSingle(),
    readAllowanceSnapshot(user.id), // P2-M7: the one allowances reader
    sb.rpc("has_member_access", { p_user: user.id }),
    sb.from("feature_flags").select("enabled").eq("key", "workspace_v2").maybeSingle(),
    sb.rpc("has_paid_member_access", { p_user: user.id }),
  ]);
  // The last personalization for this application is saved (pitch_variants) and cost one of the month's tailored
  // applications. Bring it back on every visit until the application is sent, so a reload or a trip to another
  // screen does not throw the suggestions away.
  let savedVariant: { fields: { key: string; text: string }[]; what_changed: string[]; cautions: string[] } | null = null;
  if ((app as any).pitch_variant_id && ["planned", "researching", "drafting", "ready"].includes(String((app as any).status))) {
    const { data: pv } = await sb.from("pitch_variants").select("fields, what_changed, cautions").eq("id", (app as any).pitch_variant_id).maybeSingle();
    const vf = pv?.fields && typeof pv.fields === "object" ? Object.entries(pv.fields as Record<string, unknown>).filter(([k, t]) => typeof t === "string" && t.trim() !== "" && !(Array.isArray((pv!.fields as Record<string, unknown>).__dismissed) && ((pv!.fields as Record<string, unknown>).__dismissed as unknown[]).includes(k))).map(([key, text]) => ({ key, text: text as string })) : [];
    if (vf.length) savedVariant = { fields: vf, what_changed: Array.isArray(pv?.what_changed) ? (pv!.what_changed as string[]) : [], cautions: Array.isArray(pv?.cautions) ? (pv!.cautions as string[]) : [] };
  }
  const e = (app as any).events ?? {};
  // tracked_catalogue_events masks ai_policy for expired-trial members; fetch only ai_policy/snippet after ownership check.
  let aiPolicy = e.ai_policy ?? null;
  let aiPolicySnippet = e.ai_policy_snippet ?? null;
  if (aiPolicy == null && app.event_id) {
    const { data: evPolicy } = await (await orPreview(supabaseAdmin)).from("events").select("ai_policy, ai_policy_snippet").eq("id", app.event_id).eq("curator_verified", true).maybeSingle();
    aiPolicy = evPolicy?.ai_policy ?? "unknown";
    aiPolicySnippet = evPolicy?.ai_policy_snippet ?? null;
  }
  const ev: AppEvent = { id: e.id ?? null, name: e.name ?? app.event_name_manual ?? "Event", city: e.city ?? null, country_code: e.country_code ?? null, theme: e.theme ?? null, form_url: e.form_url ?? null, application_deadline: e.application_deadline ?? null, ai_policy: aiPolicy ?? "unknown", ai_policy_snippet: aiPolicySnippet, talk_length_target: e.talk_length_target ?? null, local_connection_required: e.local_connection_required ?? null, pitch_video_required: e.pitch_video_required ?? null, expired: !!e.expired };
  return <ApplicationDetail app={app as unknown as AppDetail} ev={ev} fields={fieldsForEvent(e.form_fields, app.answers)} hasPack={!!pack} tailoredLeft={allowance ? Math.max(0, allowance.tailored_applications_allowed - allowance.tailored_applications_used) : null} hasMemberAccess={!!access} savedVariant={savedVariant} pitchCheck={!!paid && !!flag.data?.enabled} />;
}
