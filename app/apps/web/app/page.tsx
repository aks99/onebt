import Link from "next/link";
import { Card } from "@onebigtalk/ui";
import { Wordmark } from "@/components/brand/Wordmark";
import { STAGE_PLAIN } from "@/lib/journey/progress";
import { CREDENTIAL, PRICING, PRODUCT_NAME, THE_PROMISE } from "@/lib/product";
import { currentUser, supabaseServer } from "@/lib/supabase/server";

export const dynamic = "force-dynamic";

// S0.1 Landing page (screen inventory): what the product is in one line, the four pillars, the journey,
// honest numbers, the founding prices with the real seat count, the one promise, questions, and the
// independence disclaimer (in the root layout footer, on every page).
//
// Every number on this page is traced:
//  * prices, seats, trial length and limits: lib/product.ts (blueprint 10.2, owner decisions of 31 Oct and 1 Nov 2026);
//  * seats left and open calls: the public_counts view, read live; a count is hidden when it cannot be read
//    or is zero, never shown as a zero;
//  * "786 applications" and "8 speakers from more than 300": blueprint 2.2, "Odds", sources A16, A52, A53;
//  * "three to seven months": blueprint 2.2, "Timelines", sources A15, A17, A18, A127, A128;
//  * the credential line: lib/product.ts (owner decision, confirmed 16 Nov 2026).

const primaryLink = "inline-flex h-12 items-center justify-center rounded-[var(--radius)] bg-[var(--primary)] px-5 text-base font-medium text-[var(--primary-foreground)] hover:bg-[var(--primary-hover)] focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[var(--focus)]";
const secondaryLink = "inline-flex h-12 items-center justify-center rounded-[var(--radius)] border border-[var(--border-strong)] px-5 text-base font-medium text-[var(--text)] hover:bg-[var(--surface-2)] focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[var(--focus)]";
const navLink = "inline-flex min-h-11 items-center px-2 t-compact text-[var(--text-secondary)] hover:text-[var(--text)]";

const PILLARS: { name: string; line: string; points: string[] }[] = [
  { name: "Find", line: "One idea, then the events that fit it.", points: ["An idea scored against the standard organizers describe", "Independently organized TEDx events matched to it, with the reason for each match", "An application pipeline that keeps every deadline and follow-up in one place"] },
  { name: "Write", line: "Your words first. Always.", points: ["You write an Idea Brief of at least 500 characters", "It becomes an outline you edit and finalize", "The script is written only from that outline, section by section"] },
  { name: "Deliver", line: "Know it cold and finish under time.", points: ["A beat map of your locked script", "Four memorization drills on a spaced schedule", "A practice timer that learns your real pace"] },
  { name: "Amplify", line: "Launch the talk the week it goes live.", points: ["A launch plan dated from the day your talk is published", "Posts, emails and a bio in the right wording", "A check that keeps you inside the sharing rules"] },
];

// The seven steps in path order, in the same everyday words the app uses.
const JOURNEY = Object.values(STAGE_PLAIN);

const FAQ: { q: string; a: string }[] = [
  { q: "Will this get me chosen for a TEDx stage?", a: "Nobody can promise that, and we do not. Organizers choose ideas. What this does is help you prepare one idea properly, find the events it fits, and apply well, as many times as it takes." },
  { q: "Do you apply for me or contact organizers?", a: "No. You paste your answers into the organizer's own form and press submit there. We never submit an application, never contact an organizer, and never sell or broker a speaking slot." },
  { q: "Does your system write my talk?", a: "Not from nothing. You write the Idea Brief in your own words. Our system turns it into an outline, which you edit and finalize. Only then is a script drafted, from that outline alone, and you own and edit every word." },
  { q: "Do I have to record myself?", a: "No. The product is text only. Nothing asks for your camera or microphone, and nothing is recorded, uploaded or analyzed." },
  { q: "What happens when the trial ends?", a: `After ${PRICING.trial.days} days your account stays on the free plan. Your idea, its scorecard and your first application record stay with it. There is no card on file and nothing to cancel.` },
  { q: "Can I cancel?", a: "In two clicks, from your Plan page. Your first purchase has a 30-day money-back period, and what you wrote stays readable and exportable on the free plan." },
  { q: "Are you part of TED?", a: `No. ${PRODUCT_NAME} is an independent product. TEDx events are independently organized under license from TED, and each organizer runs its own selection.` },
];

async function counts(): Promise<{ seats: number | null; openCalls: number | null }> {
  try {
    const sb = await supabaseServer();
    const { data, error } = await sb.from("public_counts").select("*").maybeSingle();
    if (error || !data) return { seats: null, openCalls: null };
    const num = (v: unknown) => (v == null || !Number.isFinite(Number(v)) ? null : Number(v));
    return { seats: num(data.founding_seats_remaining), openCalls: num(data.open_calls) };
  } catch { return { seats: null, openCalls: null }; }
}

export default async function Home() {
  const [{ seats, openCalls }, user] = await Promise.all([counts(), currentUser().catch(() => null)]);
  const founding = seats === null || seats > 0;
  const start = user ? "/today" : "/login?next=/onboarding";
  return (
    <div className="mx-auto w-full max-w-5xl px-4">
      <header className="flex flex-wrap items-center justify-between gap-2 py-4">
        <Link href="/" className="t-title"><Wordmark /></Link>
        <nav aria-label="Main" className="flex flex-wrap items-center">
          <Link href="/open-calls" className={navLink}>Open calls</Link>
          <Link href="/pricing" className={navLink}>Pricing</Link>
          <Link href={user ? "/today" : "/login"} className={navLink}>{user ? "Your Today screen" : "Log in"}</Link>
        </nav>
      </header>

      <main className="flex flex-col gap-14 pb-16 pt-6">
        <section className="flex max-w-3xl flex-col gap-5">
          <h1 className="t-display">One idea. One stage. A system for getting there.</h1>
          <p className="t-lede text-[var(--text-secondary)]">Find the right independently organized TEDx events, write the application, write the talk, memorize it, and launch it. One place, one talk, in your own words.</p>
          <div className="flex flex-wrap gap-3">
            <Link href={start} className={primaryLink}>{user ? "Go to your Today screen" : `Start free for ${PRICING.trial.days} days`}</Link>
            <a href="#how" className={secondaryLink}>See how it works</a>
          </div>
          <p className="t-compact text-[var(--text-secondary)]">No card. No recording. Nobody can promise you a stage.</p>
        </section>

        <section id="how" aria-labelledby="how-title" className="flex flex-col gap-4">
          <h2 id="how-title" className="t-page-title">Four parts, one talk</h2>
          <div className="grid gap-4 sm:grid-cols-2">
            {PILLARS.map((p) => (
              <Card key={p.name} className="flex flex-col gap-2">
                <h3 className="t-label text-[var(--accent-text)]">{p.name.toUpperCase()}</h3>
                <p className="t-title">{p.line}</p>
                <ul className="mt-1 flex list-disc flex-col gap-1 pl-5 t-body text-[var(--text-secondary)]">{p.points.map((x) => <li key={x}>{x}</li>)}</ul>
                {p.name === "Find" && openCalls !== null && openCalls > 0 && <p className="t-compact tabular">{openCalls} verified open calls in the catalogue today.</p>}
              </Card>
            ))}
          </div>
        </section>

        <section aria-labelledby="journey-title" className="flex flex-col gap-3">
          <h2 id="journey-title" className="t-page-title">The journey</h2>
          <ol className="flex flex-wrap gap-2">
            {JOURNEY.map((s, i) => (
              <li key={s} className="inline-flex min-h-11 items-center gap-2 rounded-[var(--radius)] border border-[var(--border-subtle)] bg-[var(--surface)] px-3 t-compact">
                <span className="tabular text-[var(--text-muted)]">{i + 1}</span>{s}
              </li>
            ))}
          </ol>
          <p className="t-body text-[var(--text-secondary)]">You always see the one next step. Most people start at step 1, Choose your idea. It is three questions about what you know, one idea chosen from what comes back, and three events that fit it.</p>
        </section>

        <section aria-labelledby="honest-title" className="flex flex-col gap-3">
          <h2 id="honest-title" className="t-page-title">Honest numbers</h2>
          <div className="grid gap-4 md:grid-cols-3">
            <Card><p className="t-display tabular">786</p><p className="t-body mt-1 text-[var(--text-secondary)]">applications reached one city event for its 2026 edition. Few events publish their numbers. The ones that do show how selective this is.</p></Card>
            <Card><p className="t-display tabular">8 of 300+</p><p className="t-body mt-1 text-[var(--text-secondary)]">speakers chosen at another. Plan to apply to several events, and expect to hear no more often than yes.</p></Card>
            <Card><p className="t-display tabular">3 to 7 months</p><p className="t-body mt-1 text-[var(--text-secondary)]">is how far ahead of the event most application windows close. The work starts well before the stage.</p></Card>
          </div>
          <p className="t-compact text-[var(--text-secondary)]">We will not tell you a talk brings a set number of views or clients. Nobody can know that.</p>
        </section>

        <section aria-labelledby="never-title" className="flex flex-col gap-3">
          <h2 id="never-title" className="t-page-title">What we never do</h2>
          <ul className="grid gap-3 sm:grid-cols-2 t-body">
            <li className="rounded-[var(--radius)] border border-[var(--border-subtle)] p-3">Promise that an organizer will choose you.</li>
            <li className="rounded-[var(--radius)] border border-[var(--border-subtle)] p-3">Charge for, sell or broker a speaking slot.</li>
            <li className="rounded-[var(--radius)] border border-[var(--border-subtle)] p-3">Submit an application or contact an organizer for you.</li>
            <li className="rounded-[var(--radius)] border border-[var(--border-subtle)] p-3">Record you, or ask for your camera or microphone.</li>
          </ul>
        </section>

        <section aria-labelledby="price-title" className="flex flex-col gap-3">
          <h2 id="price-title" className="t-page-title">Pricing</h2>
          <Card milestone className="flex flex-col gap-2">
            {founding ? (
              <>
                <h3 className="t-title">Founding Member</h3>
                <p className="t-body">${PRICING.founding.monthly} a month, ${PRICING.founding.sixMonth} for six months or ${PRICING.founding.twelveMonth} for twelve months. The price stays yours for as long as the membership is active.</p>
                <p className="t-compact tabular text-[var(--text-secondary)]">{seats !== null ? `${seats} of the ${PRICING.founding.seats} founding seats are left. ` : `Limited to the first ${PRICING.founding.seats} members. `}After that, membership is ${PRICING.regular.monthly} a month.</p>
              </>
            ) : (
              <>
                <h3 className="t-title">Member</h3>
                <p className="t-body">${PRICING.regular.monthly} a month. The {PRICING.founding.seats} founding seats are taken.</p>
              </>
            )}
            <p className="t-compact text-[var(--text-secondary)]">The free plan has no end date: one idea with its scorecard, three matched events, one application record and the drills on a sample script.</p>
            <div className="mt-2 flex flex-wrap gap-3">
              <Link href={start} className={primaryLink}>{user ? "Go to your Today screen" : `Start free for ${PRICING.trial.days} days`}</Link>
              <Link href="/pricing" className={secondaryLink}>See the plans</Link>
            </div>
          </Card>
          <Card className="flex flex-col gap-2">
            <h3 className="t-title">Our only promise</h3>
            <p className="t-body">{THE_PROMISE}</p>
          </Card>
        </section>

        <section aria-labelledby="faq-title" className="flex flex-col gap-3">
          <h2 id="faq-title" className="t-page-title">Questions</h2>
          <div className="flex flex-col gap-2">
            {FAQ.map((f) => (
              <details key={f.q} className="rounded-[var(--radius)] border border-[var(--border-subtle)] bg-[var(--surface)] px-4">
                <summary className="flex min-h-11 cursor-pointer items-center t-section">{f.q}</summary>
                <p className="pb-4 t-body text-[var(--text-secondary)]">{f.a}</p>
              </details>
            ))}
          </div>
        </section>

        <section aria-labelledby="who-title" className="flex flex-col gap-2">
          <h2 id="who-title" className="t-page-title">Who makes this</h2>
          <p className="t-body text-[var(--text-secondary)]">{PRODUCT_NAME} is made by Global Book Publishing. Its hosts, Sush Dutta and Ash Goel, are {CREDENTIAL.joint}.</p>
          <div className="flex flex-wrap gap-3">
            <Link href="/open-calls" className={secondaryLink}>See open calls this week</Link>
          </div>
        </section>
      </main>
    </div>
  );
}
