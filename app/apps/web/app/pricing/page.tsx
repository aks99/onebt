import Link from "next/link";
import { Card } from "@onebigtalk/ui";
import { Wordmark } from "@/components/brand/Wordmark";
import { PRICING, THE_PROMISE } from "@/lib/product";
import { supabaseServer, currentUser } from "@/lib/supabase/server";
import { PlanButtons } from "@/components/PlanButtons";
import { isFoundingGrace } from "@/lib/billing/subscription-selection";

export const dynamic = "force-dynamic";

const navLink = "inline-flex min-h-11 items-center px-2 t-compact text-[var(--text-secondary)] hover:text-[var(--text)]";

// S0.2 Pricing: three plans, one decision, the promise in full. The seats count is the real number.
export default async function PricingPage({ searchParams }: { searchParams: Promise<{ canceled?: string }> }) {
  const sp = await searchParams;
  // The seat count is null when it cannot be read. It is never treated as zero: this page then says
  // what the landing page says (founding prices, limited seats) and holds the buy buttons, so nobody
  // is shown one price here and another one there or at checkout.
  let seats: number | null = null;
  let user: Awaited<ReturnType<typeof currentUser>> = null;
  let foundingGrace = false;
  let alreadyMember = false;
  try {
    const sb = await supabaseServer();
    const { data: counts, error } = await sb.from("public_counts").select("*").maybeSingle();
    if (!error && counts?.founding_seats_remaining != null && Number.isFinite(Number(counts.founding_seats_remaining))) seats = Number(counts.founding_seats_remaining);
    user = await currentUser();
    if (user) {
      const [{ data: membership }, { data: paid }] = await Promise.all([
        sb.from("memberships").select("founding_price,plan_ends_at").eq("user_id", user.id).maybeSingle(),
        sb.rpc("has_paid_plan", { p_user: user.id }),
      ]);
      // A member with a running plan is not offered the plan again (checkout would refuse it anyway).
      alreadyMember = paid === true;
      foundingGrace = isFoundingGrace(!!membership?.founding_price, membership?.plan_ends_at ?? null);
    }
  } catch { /* counts stay unknown */ }
  const seatsUnknown = seats === null && !foundingGrace;
  const foundingAvailable = seats === null || seats > 0 || foundingGrace;
  return (
    <div className="mx-auto w-full max-w-5xl px-4">
      <header className="flex flex-wrap items-center justify-between gap-2 py-4">
        <Link href="/" className="t-title" style={{ fontFamily: "var(--font-display)" }}><Wordmark /></Link>
        <nav aria-label="Main" className="flex flex-wrap items-center">
          <Link href="/open-calls" className={navLink}>Open calls</Link>
          <Link href="/pricing" aria-current="page" className={`${navLink} font-medium text-[var(--text)]`}>Pricing</Link>
          <Link href={user ? "/today" : "/login"} className={navLink}>{user ? "Your Today screen" : "Log in"}</Link>
        </nav>
      </header>
    <main className="pb-12 pt-6">
      <h1 className="t-page-title mb-8">Pricing</h1>
      {sp.canceled === "1" && <p role="status" className="mb-6 rounded-[var(--radius)] border border-[var(--border-subtle)] bg-[var(--surface)] p-3 t-compact">Checkout was cancelled. Nothing was charged. You can pick a plan again whenever you are ready.</p>}
      <div className="grid gap-6 md:grid-cols-2">
        <Card>
          <h2 className="t-title">Free</h2>
          <p className="t-display mt-2">$0</p>
          <ul className="mt-4 space-y-1 t-body text-[var(--text-secondary)]">
            <li>1 idea batch and scorecard</li><li>Top 3 events, dates hidden</li><li>1 application record</li><li>Idea Brief and structure picker</li><li>Drills on a sample script</li>
            <li>3-day trial of the member tools: one idea, three events</li>
          </ul>
          <div className="mt-6">
            <Link href={user ? "/today" : "/login?next=/onboarding"} className="inline-flex h-10 items-center justify-center rounded-[var(--radius)] border border-[var(--border-strong)] px-4 text-[16px] font-medium text-[var(--text)] hover:bg-[var(--surface-2)]">{user ? "Go to your Today screen" : `Start free for ${PRICING.trial.days} days`}</Link>
            {!user && <p className="mt-2 t-compact text-[var(--text-secondary)]">No card needed.</p>}
          </div>
        </Card>
        <Card milestone>
          <h2 className="t-title">{foundingAvailable ? "Founding Member" : "Member"}</h2>
          {foundingAvailable ? (
            <>
              <p className="t-display mt-2">${PRICING.founding.monthly}<span className="t-body text-[var(--text-secondary)]"> a month</span></p>
              <p className="t-compact text-[var(--text-secondary)]">${PRICING.founding.sixMonth} for six months (save 25%). ${PRICING.founding.twelveMonth} for twelve months (save 28%). Price kept for life while active.</p>
              {seats !== null && seats > 0 && <p className="t-label mt-2 tabular">{seats} of {PRICING.founding.seats} founding seats left. After that, membership is ${PRICING.regular.monthly} a month.</p>}
              {seatsUnknown && <p className="t-label mt-2 tabular">Limited to the first {PRICING.founding.seats} members. After that, membership is ${PRICING.regular.monthly} a month.</p>}
            </>
          ) : (
            <p className="t-display mt-2">${PRICING.regular.monthly}<span className="t-body text-[var(--text-secondary)]"> a month</span></p>
          )}
          <ul className="mt-4 space-y-1 t-body">
            <li>10 idea batches a month</li><li>Full catalogue, alerts, 50 targets, watch alerts</li><li>15 tailored applications a month</li>
            <li>5 outlines, 3 script drafts, 30 editing passes</li><li>Memorization system and practice timer</li><li>Launch kit</li>
          </ul>
          <div className="mt-6">
            {alreadyMember
              ? <p className="t-compact text-[var(--text-secondary)]">You already have a plan. <Link href="/me/plan" className="inline-flex min-h-11 items-center font-medium text-[var(--text)] underline">Change or cancel it under Me</Link></p>
              : seatsUnknown
              ? <p role="status" className="t-compact text-[var(--text-secondary)]">We cannot check how many founding seats are left right now, so the plan buttons are paused. <Link href="/pricing" className="underline">Try again</Link> in a minute.</p>
              : <PlanButtons seatsRemaining={seats ?? 0} foundingGrace={foundingGrace} signedIn={!!user} />}
          </div>
          {!user && !seatsUnknown && <p className="mt-2 t-compact text-[var(--text-secondary)]">You log in with your email first, then come back here to pay.</p>}
        </Card>
      </div>
      <Card className="mt-8">
        <h2 className="t-title">Our only promise</h2>
        <p className="t-body mt-2">{THE_PROMISE}</p>
        <p className="t-compact mt-3 text-[var(--text-secondary)]">30-day money-back on your first purchase. Cancel in two clicks. Pause for up to three months once a year.</p>
      </Card>
      <Card className="mt-8">
        <h2 className="t-title">Human help, when you want it</h2>
        <p className="t-body mt-2 text-[var(--text-secondary)]">Application review, ${PRICING.addons.applicationReview}. Script review, ${PRICING.addons.scriptReview}. Written notes against the rubric, returned within {PRICING.addons.slaBusinessDays} business days. Available inside the app once you are a member.</p>
      </Card>
    </main>
    </div>
  );
}
