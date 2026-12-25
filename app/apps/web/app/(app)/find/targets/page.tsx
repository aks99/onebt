import Link from "next/link";
import { redirect } from "next/navigation";
import { Card } from "@onebigtalk/ui";
import { currentUser, supabaseServer } from "@/lib/supabase/server";
import { TargetRow, type TargetData } from "@/components/events/TargetRow";
import { CalendarLink } from "@/components/events/CalendarLink";
import { TryAgain } from "@/components/pipeline/TryAgain";
import { WhatToDo } from "@/components/ui/WhatToDo";
import { StepFooter } from "@/components/ui/StepFooter";
import { freeRecordLeft } from "@/lib/pipeline/freeRecord";
import { applicationsByEvent, earlierLinks } from "@/lib/pipeline/cycle";

export const dynamic = "force-dynamic";

// F1.2.5 Target List: up to 50 saved events with a private note and a priority. Start application turns one into a planned
// application. Sorted by priority then deadline.
// A2-M32: a read that failed is said so. It is never shown as an empty list or a zero.
export default async function TargetsPage() {
  const user = await currentUser();
  if (!user) redirect("/login?next=/find/targets");
  const sb = await supabaseServer();
  const [{ data: targets, error: targetsError }, { data: apps, error: appsError }, { data: access, error: accessError }, oneRecordLeft] = await Promise.all([
    sb.from("target_list").select("event_id, priority, note, created_at, events:tracked_catalogue_events(id, name, city, country_code, event_date, application_status, application_deadline, expired)").eq("user_id", user.id).order("priority").limit(50),
    sb.from("applications").select("id, event_id, status, cycle_year, created_at, applied_at").eq("user_id", user.id).not("event_id", "is", null).order("created_at", { ascending: true }),
    sb.rpc("has_member_access", { p_user: user.id }),
    freeRecordLeft(sb, user.id),
  ]);
  // A2-M13: this year's application decides Start versus Open; earlier years are separate links.
  const byEvent = applicationsByEvent(((apps ?? []) as any[]).map((a) => ({ id: a.id as string, event_id: a.event_id as string, status: String(a.status ?? ""), cycle_year: (a.cycle_year as number | null) ?? null, created_at: (a.created_at as string | null) ?? null, applied_at: (a.applied_at as string | null) ?? null })));
  const rows: TargetData[] = ((targets ?? []) as any[]).filter((t) => t.events).map((t) => { const g = byEvent.get(t.event_id); return { eventId: t.event_id, priority: t.priority, note: t.note, name: t.events.name, city: t.events.city, country_code: t.events.country_code, event_date: t.events.event_date, application_status: t.events.application_status, application_deadline: t.events.application_deadline, expired: t.events.expired, appStatus: g?.current?.status ?? null, applicationId: g?.current?.id ?? null, earlier: earlierLinks(g?.earlier ?? []), appsKnown: !appsError }; })
    .sort((a, b) => a.priority - b.priority || (a.application_deadline ?? "9999").localeCompare(b.application_deadline ?? "9999"));
  return (
    <div className="flex flex-col gap-4">
      <div className="flex flex-wrap items-end justify-between gap-2"><div><h1 className="t-page-title">Saved events</h1><p className="t-compact text-[var(--text-secondary)]">{targetsError ? "Your saved events could not be counted just now." : `${rows.length} of 50 saved.`} Priority 1 is "apply first".</p></div><Link href="/find/events" className="inline-flex min-h-11 items-center t-compact underline">Find more events</Link></div>
      <WhatToDo steps={["These are the events you saved for later.", "Set a priority so you know which to apply to first.", "Press Start application on the one you want to apply to next."]} />
      {targetsError && <TryAgain what="your saved events" />}
      {!targetsError && appsError && <TryAgain what="your application list" note="The Start application buttons are hidden until it loads, so you do not start one twice. Your saved events below are fine." />}
      {!targetsError && accessError && <p role="status" className="t-compact text-[var(--text-secondary)]">We could not check your plan just now, so deadline dates are hidden for the moment. Reload the page to see them.</p>}
      {targetsError ? null : rows.length === 0 ? <Card><p className="t-body text-[var(--text-secondary)]">Nothing saved yet. In the Event Finder, press Save for later on any event that interests you. That is normal at this point.</p></Card>
        : <ul className="flex flex-col gap-2">{rows.map((r) => <li key={r.eventId}><TargetRow t={r} showDeadline={!!access} freeRecordLeft={oneRecordLeft} /></li>)}</ul>}
      <Card><CalendarLink /></Card>
      <StepFooter back={{ href: "/find/events", label: "Event Finder" }} next={{ href: "/find/pitch", label: "build your Pitch Pack" }} />
    </div>
  );
}
