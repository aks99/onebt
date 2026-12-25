import Link from "next/link";
import { Card } from "@onebigtalk/ui";
import { PublicDataUnavailable, isBuildPrerender, supabasePublic } from "@/lib/supabase/public";
import { PRODUCT_NAME } from "@/lib/product";

export const revalidate = 3600;

interface OpenCall { id: string; name: string; city: string | null; country_code: string | null; theme: string | null; event_date: string | null; last_verified_at: string | null }

// S0.3 / F1.2.9 Open calls this week: three verified open calls, no deadline dates, call to action for the full list in the app.
// Decision 15B: no email delivery of open calls is built, so the page promises none.
// Facts only, in the curator's words; the independence disclaimer is in the site footer on every page.
export default async function OpenCallsPage() {
  const sb = supabasePublic();
  const [callsRes, countsRes] = sb
    ? await Promise.all([
        // Three rows at most, soonest first. The limit is in the database function (migration 0037): the list itself is
        // not readable without logging in. A GET, like the read beside it: the function only reads.
        sb.rpc("public_open_calls_preview", {}, { get: true }),
        sb.from("public_counts").select("*").maybeSingle(),
      ])
    : [
        { data: null, error: { message: "Missing public Supabase configuration" } },
        { data: null, error: { message: "Missing public Supabase configuration" } },
      ];
  const { data: calls, error: callsError } = callsRes;
  const { data: counts, error: countsError } = countsRes;
  // This page is regenerated hourly. A database read that fails during a regeneration must not be stored as the
  // page: throwing keeps the last good page in the cache and retries on the next visit (Codex audit, finding 20).
  // Missing configuration (an env-less build) and the build's own prerender still render the fallback below.
  if (sb && (callsError || countsError) && !isBuildPrerender()) throw new PublicDataUnavailable("open calls", callsError ?? countsError);
  const total = !countsError && counts?.open_calls != null ? Number(counts.open_calls) : 0;
  return (
    <main className="mx-auto flex w-full max-w-2xl flex-col gap-6 px-4 py-10">
      <header className="flex flex-col gap-2">
        <Link href="/" className="inline-flex min-h-11 items-center self-start t-compact text-[var(--text-secondary)] hover:text-[var(--text)]">← {PRODUCT_NAME}</Link>
        <h1 className="t-page-title">Open calls this week</h1>
        <p className="t-body text-[var(--text-secondary)]">Three independently organized TEDx events whose speaker application is open right now, verified by our curators. Members see {total > 0 ? `all ${total} open calls` : "every open call"} with deadlines, match reasons and the organizer's form.</p>
      </header>
      <ul className="flex flex-col gap-3">
        {callsError && <Card><p role="alert" className="t-compact text-[var(--danger-text)]">Open calls could not be loaded right now. Please try again shortly.</p></Card>}
        {!callsError && (calls ?? []).length === 0 && <Card><p className="t-compact text-[var(--text-secondary)]">No verified open calls this week. New events arrive every week.</p></Card>}
        {!callsError && ((calls ?? []) as OpenCall[]).map((c) => (
          <li key={c.id}><Card className="flex flex-col gap-1">
            <h2 className="t-section">{c.name}</h2>
            <p className="t-compact text-[var(--text-secondary)]">{[c.city, c.country_code].filter(Boolean).join(", ")}{c.event_date ? ` · event ${new Date(c.event_date + "T00:00:00Z").toLocaleDateString("en-GB", { month: "long", year: "numeric", timeZone: "UTC" })}` : ""}{c.theme ? ` · theme "${c.theme}"` : ""}</p>
            <p className="t-compact">Call open · deadline shown to members · verified {c.last_verified_at ? new Date(c.last_verified_at).toLocaleDateString("en-GB", { day: "numeric", month: "short" }) : "recently"}</p>
            <p className="t-metadata"><Link href={`/events/${c.id}`} className="underline">Organizer of this event? Suggest an update</Link></p>
          </Card></li>
        ))}
      </ul>
      <Card className="flex flex-col gap-2">
        <h2 className="t-section">{total > 0 ? `See all ${total} verified open calls` : "See every verified open call"}</h2>
        <p className="t-compact text-[var(--text-secondary)]">Start the 3-day trial, no card needed, to see every verified open call inside the app with its deadline and why it matches you. No selection promise, no hype.</p>
        <div className="flex flex-wrap gap-x-4 t-compact">
          <Link href="/login?next=/onboarding" className="inline-flex min-h-11 items-center underline">Start the free trial</Link>
          <Link href="/pricing" className="inline-flex min-h-11 items-center underline">See pricing</Link>
          <Link href="/login" className="inline-flex min-h-11 items-center underline">Log in</Link>
        </div>
      </Card>
    </main>
  );
}
