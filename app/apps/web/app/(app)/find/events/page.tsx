import Link from "next/link";
import { redirect } from "next/navigation";
import { Card } from "@onebigtalk/ui";
import { currentUser, supabaseServer } from "@/lib/supabase/server";
import { currentTalk } from "@/lib/talks";
import { loadFinder, type Filters } from "@/lib/catalogue/load";
import { EventCard } from "@/components/events/EventCard";
import { callIsOpenNow } from "@/lib/catalogue/openNow";
import { ReminderSwitch } from "@/components/events/ReminderSwitch";
import { Gate } from "@/components/Gate";
import { WhatToDo } from "@/components/ui/WhatToDo";
import { StepFooter } from "@/components/ui/StepFooter";
import { COUNTRIES_US_FIRST } from "@/lib/onboarding/countries";
import { CALL_STATUS_LABEL, EVENT_TYPE_LABEL } from "@/lib/catalogue/labels";
import { nearYouHref } from "@/lib/catalogue/links";

export const dynamic = "force-dynamic";

const TYPES = ["standard", "university", "youth", "salon", "women", "business", "other"];
const STATUSES = ["open", "announced", "rolling", "closed", "nomination", "invitation_only", "stale", "unknown"];

// S3.4 Event Finder: ranked, explained, filterable. Free members outside the trial see the top three with
// deadline dates hidden and the filters visible but disabled. Phone-first: filters stack, cards are one column.
export default async function EventsPage({ searchParams }: { searchParams: Promise<Record<string, string | undefined>> }) {
  const user = await currentUser();
  if (!user) redirect("/login?next=/find/events");
  const talk = await currentTalk(user.id);
  const sp = await searchParams;
  const deadlineNum = sp.deadline ? Number(sp.deadline) : NaN;
  const slotNum = sp.slot ? Number(sp.slot) : NaN;
  const f: Filters = { country: sp.country, region: sp.region, city: sp.city, type: sp.type, status: sp.status, from: sp.from, to: sp.to, deadlineWithin: Number.isFinite(deadlineNum) && deadlineNum > 0 ? deadlineNum : undefined, slot: Number.isFinite(slotNum) && slotNum > 0 ? slotNum : undefined, q: sp.q, local: sp.local === "1" };
  const data = await loadFinder(user.id, talk?.id ?? null, f);
  // P2-H1: whether a watch will really send an email: reminder emails on, and member access.
  const { data: reminderRow } = await (await supabaseServer()).from("profiles").select("deadline_reminders").eq("user_id", user.id).maybeSingle();
  const remindersOn = reminderRow?.deadline_reminders !== false;
  const member = data.hasMemberAccess;
  if (!member && Object.keys(sp).length) redirect("/find/events");
  const byId = new Map(data.events.map((e) => [e.id, e]));
  const applyList = data.apply.map((r) => byId.get(r.eventId)!).filter(Boolean);
  const watchList = member ? data.watch.map((r) => byId.get(r.eventId)!).filter(Boolean) : [];
  // A2-M24: the headline counts what is shown below, after every filter.
  const shownEvents = [...applyList, ...watchList];
  const openCount = shownEvents.filter((e) => callIsOpenNow(e)).length;
  const emails = { remindersOn, memberAccess: data.hasMemberAccess };
  // P2-L9: the Not open yet list shows 40 events unless the member asks for all of them. The link keeps every filter.
  const NOT_OPEN_LIMIT = 40;
  const showAll = sp.all === "1";
  const shown = showAll ? watchList : watchList.slice(0, NOT_OPEN_LIMIT);
  const keep = new URLSearchParams(Object.entries(sp).filter(([k, v]) => k !== "all" && typeof v === "string" && v !== "") as [string, string][]);
  const allHref = (all: boolean) => { const q = new URLSearchParams(keep); if (all) q.set("all", "1"); const qs = q.toString(); return `/find/events${qs ? `?${qs}` : ""}#not-open-yet`; };
  const sel = "h-11 w-full rounded-[var(--radius)] border border-[var(--input)] bg-[var(--surface)] px-3 t-body disabled:opacity-60";
  const lab = "flex flex-col gap-0.5 t-metadata text-[var(--text-muted)]";
  // A country value that is not in the list (an old link, a typed code) stays selectable, so it is never silently dropped.
  const countryKnown = !sp.country || COUNTRIES_US_FIRST.some(([c]) => c === sp.country);

  return (
    <div className="flex flex-col gap-4">
      <div className="flex flex-wrap items-end justify-between gap-2">
        <div><h1 className="t-page-title">Event Finder</h1><p className="t-compact text-[var(--text-secondary)]">{data.idea ? `Ranked for "${data.idea.throughline ?? data.idea.title}".` : "Lock an idea in the Idea Lab and the ranking will use it."} {shownEvents.length} events · {openCount} open calls.</p></div>
        <div className="flex flex-wrap gap-2">{member && <Link href={nearYouHref(sp, sp.local !== "1")} aria-current={sp.local === "1" ? "true" : undefined} className={`inline-flex h-10 items-center rounded-full border px-3 t-compact ${sp.local === "1" ? "border-[var(--accent-outline)] bg-[var(--surface-2)]" : "border-[var(--border-subtle)]"}`}>Near you: hometown, places lived, alma mater</Link>}<Link href="/find/targets" className="inline-flex min-h-10 items-center t-compact underline">Saved events</Link><Link href="/open-calls" className="inline-flex min-h-10 items-center t-compact underline">Public open calls</Link></div>
      </div>

      <WhatToDo steps={["Look through the events under Apply.", "Press Save for later on any that interest you.", "When you are ready, press Start application on one of them."]} />

      <form method="get" className="grid grid-cols-2 items-end gap-2 sm:grid-cols-3 lg:grid-cols-6" aria-label="Filters">
        {sp.local === "1" && <input type="hidden" name="local" value="1" />}
        <label className={lab}>Event name or theme<input name="q" defaultValue={sp.q ?? ""} placeholder="Name or theme" className={sel} disabled={!member} /></label>
        <label className={lab}>Country<select name="country" defaultValue={sp.country ?? ""} className={sel} disabled={!member}><option value="">Any country</option>{!countryKnown && <option value={sp.country}>{sp.country}</option>}{COUNTRIES_US_FIRST.map(([c, n]) => <option key={c} value={c}>{n}</option>)}</select></label>
        <label className={lab}>City<input name="city" defaultValue={sp.city ?? ""} placeholder="City" className={sel} disabled={!member} /></label>
        <label className={lab}>Event type<select name="type" defaultValue={sp.type ?? ""} className={sel} disabled={!member}><option value="">Any type</option>{TYPES.map((t) => <option key={t} value={t}>{EVENT_TYPE_LABEL[t] ?? t}</option>)}</select></label>
        <label className={lab}>Applications<select name="status" defaultValue={sp.status ?? ""} className={sel} disabled={!member}><option value="">Any status</option>{STATUSES.map((s) => <option key={s} value={s}>{CALL_STATUS_LABEL[s] ?? s.replace(/_/g, " ")}</option>)}</select></label>
        <label className={lab}>Deadline<select name="deadline" defaultValue={sp.deadline ?? ""} className={sel} disabled={!member}><option value="">Any deadline</option><option value="14">Within 14 days</option><option value="30">Within 30 days</option><option value="90">Within 90 days</option></select></label>
        <label className={lab}>Event date from<input type="date" name="from" defaultValue={sp.from ?? ""} className={sel} disabled={!member} /></label>
        <label className={lab}>Event date to<input type="date" name="to" defaultValue={sp.to ?? ""} className={sel} disabled={!member} /></label>
        <label className={lab}>Talk length<select name="slot" defaultValue={sp.slot ?? ""} className={sel} disabled={!member}><option value="">Any length</option><option value="10">10+ minutes</option><option value="14">14+ minutes</option><option value="18">18 minutes</option></select></label>
        <button type="submit" disabled={!member} className="min-h-11 rounded-[var(--radius)] border border-[var(--border-strong)] px-4 t-body font-medium disabled:opacity-60">Apply filters</button>
        <Link href="/find/events" className="flex h-11 items-center justify-center rounded-[var(--radius)] border border-[var(--border-subtle)] t-body">Clear</Link>
      </form>
      {!member && <Gate what="The full Event Finder" reason="Free members see the three best matches. Members see every event, the deadline dates, filters and the season planner." />}

      <ReminderSwitch on={remindersOn} member={data.hasMemberAccess} />

      <SeasonPlanner member={member} />

      <section className="flex flex-col gap-3">
        <h2 className="t-section">Apply {member ? `(${applyList.length})` : "(top 3)"}</h2>
        {applyList.length > 0 && <p className="t-compact text-[var(--text-secondary)]">Start application begins an application for the event. Save for later keeps it on your Saved events list. Tell me when it opens sends you one email when its call opens, if your reminder emails are on.</p>}
        {applyList.length === 0 ? <Card><p className="t-compact text-[var(--text-secondary)]">{watchList.length > 0 ? "No event matching these filters is open for applications right now. The events under Not open yet do match them." : "No events match these filters. Loosen one: widen the country, drop the deadline window, or allow any type."}</p></Card>
          : applyList.map((ev) => <EventCard key={ev.id} ev={ev} match={data.matches.get(ev.id) ?? null} state={data.state.get(ev.id)!} showDeadline={member} emails={emails} freeRecordLeft={data.freeRecordLeft} />)}
      </section>
      {member && watchList.length > 0 && (
        <section id="not-open-yet" className="flex flex-col gap-3">
          <h2 className="t-section">Not open yet ({watchList.length})</h2>
          <p className="t-compact text-[var(--text-secondary)]">Closed, invitation-only, past deadline or a local rule you do not meet. Press Tell me when it opens to get one email when its call opens.</p>
          {watchList.length > NOT_OPEN_LIMIT && (
            <p role="status" className="t-compact">{showAll ? `Showing all ${watchList.length}.` : `Showing ${shown.length} of ${watchList.length}.`} <Link href={allHref(!showAll)} className="inline-flex min-h-11 items-center underline">{showAll ? `Show the first ${NOT_OPEN_LIMIT} only` : `Show all ${watchList.length}`}</Link></p>
          )}
          {shown.map((ev) => <EventCard key={ev.id} ev={ev} match={data.matches.get(ev.id) ?? null} state={data.state.get(ev.id)!} showDeadline emails={emails} freeRecordLeft={data.freeRecordLeft} />)}
        </section>
      )}
      <StepFooter back={{ href: "/find/idea-lab", label: "Idea Lab" }} next={{ href: "/find/targets", label: "open your saved events" }} />
    </div>
  );
}

// F1.2.6 Season planner. Numbers trace to research-notes/03 (62% of 2026 events in Q1) and blueprint 2.x
// (windows close 3 to 7 months before the event, A15 to A128). Default sprint: 2 ready applications a week.
function SeasonPlanner({ member }: { member: boolean }) {
  const now = new Date(); const month = now.getUTCMonth();
  const phase = month >= 5 && month <= 9 ? "Peak application season: most Q1 events close their calls between June and October." : month >= 10 || month <= 0 ? "Late season: Q1 calls are mostly closed; look at Q2 and Q3 events and watch next year's." : "Early season: calls for Q3 and Q4 events are opening; Q1 events announce in spring.";
  return (
    <Card className="flex flex-col gap-1">
      <h2 className="t-label text-[var(--text-muted)]">SEASON PLANNER</h2>
      <p className="t-compact">About 62% of events happen in the first quarter, and application windows close 3 to 7 months before the event. {phase}</p>
      <p className="t-compact text-[var(--text-secondary)]">A 90-day sprint at 2 ready applications a week reaches about 25 events. {member ? "Set the weekly goal on Today." : "Members set the weekly goal on Today."}</p>
    </Card>
  );
}
