import type { Metadata } from "next";
import Link from "next/link";
import { notFound } from "next/navigation";
import { Card } from "@onebigtalk/ui";
import { supabaseAdmin } from "@/lib/supabase/admin";
import { activePreviewRole, orPreview } from "@/lib/preview/server";
import { OrganizerClaimForm } from "@/components/events/OrganizerClaimForm";
import { PRODUCT_NAME } from "@/lib/product";
import { safeHttpUrl } from "@/lib/security/safeUrl";

export const dynamic = "force-dynamic";
export const metadata: Metadata = { title: `Organizer update | ${PRODUCT_NAME}`, robots: { index: false } };

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;
// Decision 6A: public page where an organizer can suggest an update. It reads a fixed list of PUBLIC event columns only
// (name, place, date, theme, call status, the organizer's own event page). No member data, no interest counts, no
// organizer contact details, and no deadline (members see those). A curator checks every claim before anything is published.
export default async function PublicEventPage({ params }: { params: Promise<{ eventId: string }> }) {
  const { eventId } = await params;
  // A no-login preview (lib/preview) shows a sample event for any id; everyone else needs a real one.
  if (!UUID.test(eventId) && !(await activePreviewRole())) notFound();
  const { data: ev } = await (await orPreview(supabaseAdmin)).from("events").select("id, name, city, country_code, event_date, theme, application_status, event_url").eq("id", eventId).eq("curator_verified", true).eq("expired", false).maybeSingle();
  if (!ev) notFound();
  const where = [ev.city, ev.country_code].filter(Boolean).join(", ");
  const date = ev.event_date ? new Date(ev.event_date + "T00:00:00Z").toLocaleDateString("en-GB", { month: "long", year: "numeric", timeZone: "UTC" }) : null;
  const eventUrl = safeHttpUrl(ev.event_url);
  return (
    <main className="mx-auto flex w-full max-w-2xl flex-col gap-6 px-4 py-10">
      <header className="flex flex-col gap-2">
        <Link href="/open-calls" className="inline-flex min-h-11 items-center self-start t-compact text-[var(--text-secondary)] hover:text-[var(--text)]">← Open calls</Link>
        <h1 className="t-page-title">{ev.name}</h1>
        <p className="t-compact text-[var(--text-secondary)]">{[where, date && `event ${date}`, ev.theme && `theme "${ev.theme}"`].filter(Boolean).join(" · ")}</p>
        <p className="t-compact">Speaker call status listed: <strong>{String(ev.application_status ?? "unknown").replace(/_/g, " ")}</strong>{eventUrl && <> · <a className="underline" href={eventUrl} target="_blank" rel="noopener noreferrer">event directory page</a></>}</p>
      </header>
      <Card className="flex flex-col gap-3">
        <h2 className="t-section">Organizing this event? Suggest an update</h2>
        <p className="t-compact text-[var(--text-secondary)]">Tell us what is out of date, such as your call status, deadline or application form. We list independently organized TEDx events so speakers can find the right ones.</p>
        <OrganizerClaimForm eventId={ev.id} eventName={ev.name} />
      </Card>
    </main>
  );
}
