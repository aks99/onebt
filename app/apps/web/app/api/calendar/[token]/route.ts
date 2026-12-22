import { supabaseAdmin } from "@/lib/supabase/admin";
import { icsCalendar } from "@/lib/catalogue/ics";
import { hideEventDeadlines } from "@/lib/catalogue/deadlines";

// Per-member calendar feed (F1.2.4): subscribe once, every tracked deadline appears with 14/7/3/1-day alarms.
// The token is the only key; the database checks it and the member's access.
export const runtime = "nodejs";

export async function GET(_req: Request, { params }: { params: Promise<{ token: string }> }) {
  const { token } = await params;
  const clean = token.replace(/\.ics$/i, "");
  const db = supabaseAdmin();
  const { data: calendarToken } = await db.from("calendar_tokens").select("user_id").eq("token", clean).maybeSingle();
  const { data: membership } = calendarToken?.user_id
    ? await db.from("memberships").select("plan, trial_ends_at, extension_until, extension_active").eq("user_id", calendarToken.user_id).maybeSingle()
    : { data: null };
  const sparkFree = membership?.plan === "spark" && (!membership.trial_ends_at || new Date(membership.trial_ends_at) <= new Date()) && !(membership.extension_active && (!membership.extension_until || new Date(membership.extension_until) > new Date()));
  const { data } = await db.rpc("calendar_feed", { p_token: clean });
  const rows = ((data ?? []) as { event_id: string; event_name: string; deadline: string; city: string | null; country_code: string | null; event_url: string | null }[])
    .filter((r) => hideEventDeadlines({ application_deadline: r.deadline }, sparkFree).application_deadline);
  const site = process.env.NEXT_PUBLIC_SITE_URL ?? "https://onebigtalk.com";
  const body = icsCalendar(rows.map((r) => ({
    uid: `${r.event_id}-${r.deadline}@onebigtalk`, date: r.deadline, summary: `${r.event_name}: application deadline`,
    description: `Application deadline for ${r.event_name}${r.city ? ` (${r.city}${r.country_code ? `, ${r.country_code}` : ""})` : ""}. Check the organizer's page for the time of day and timezone.`,
    url: `${site}/find/events/${r.event_id}`,
  })));
  return new Response(body, { headers: { "content-type": "text/calendar; charset=utf-8", "cache-control": "private, max-age=300", "content-disposition": `inline; filename="onebigtalk-deadlines.ics"` } });
}
