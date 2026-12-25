import { AllowanceMeter, Card, usDate, usDateShort } from "@onebigtalk/ui";
import { PRICING } from "@/lib/product";
import { currentUser, supabaseServer } from "@/lib/supabase/server";
import { readAllowances } from "@/lib/allowances";
import { AddonButtons, PauseControl, PlanButtons, PortalButton, ResumeButton } from "@/components/PlanButtons";
import { redirect } from "next/navigation";
import Link from "next/link";
import { UiModeToggle } from "@/components/me/UiModeToggle";
import { TextSizeControl } from "@/components/me/TextSizeControl";
import { currentTalk } from "@/lib/talks";
import { safeSelect } from "@/lib/phase2-server";
import { isFoundingGrace, preferredSubscription } from "@/lib/billing/subscription-selection";
import { moneyBackUntil } from "@/lib/billing/moneyBack";
import { isPaused, nextPauseAt, pausedUntilText } from "@/lib/billing/pause-rules";
import { isHeldSubscriptionStatus } from "@/lib/billing/webhook";
import { signOut } from "@/app/(auth)/login/actions";
import { Button } from "@onebigtalk/ui";
import { freeIdeasLine } from "@/lib/access";
import { SUPPORT_EMAIL } from "@/lib/legal/content";
import { TOUR_REPLAY_ACTION, TOUR_REPLAY_BODY, TOUR_REPLAY_HEADING } from "@/lib/tour/copy";

export const dynamic = "force-dynamic";

// S7.3 Me > Plan: plan, founding badge, renewal, change period, pause, cancel in two clicks,
// money-back status, the 100-applications counter, allowances with the reset date.
export default async function PlanPage({ searchParams }: { searchParams: Promise<{ purchased?: string; addon?: string }> }) {
  const sp = await searchParams;
  const user = await currentUser();
  if (!user) redirect("/login?next=/me/plan");
  const sb = await supabaseServer();
  const [{ data: m }, { data: subs }, { data: counts }, { data: ready }, { rows, resetsOn, freePlan }, { data: inv }, { data: hasPaidPlan }] = await Promise.all([
    sb.from("memberships").select("*").eq("user_id", user.id).single(),
    sb.from("subscriptions").select("*").eq("user_id", user.id).order("updated_at", { ascending: false }),
    sb.from("public_counts").select("*").maybeSingle(),
    sb.rpc("ready_applications_sent", { p_user: user.id }),
    readAllowances(user.id),
    // The first purchase: the earliest subscription invoice that was paid, including one refunded since. Refunds
    // are looked at afterwards (moneyBackUntil), so a refunded first purchase never hands the offer to a later one.
    sb.from("invoices").select("paid_at, refunded_cents, status")
      .eq("user_id", user.id)
      .not("subscription_id", "is", null)
      .not("paid_at", "is", null)
      .gt("amount_paid_cents", 0)
      .order("paid_at", { ascending: true })
      .limit(1)
      .maybeSingle(),
    sb.rpc("has_paid_plan", { p_user: user.id }),
  ]);
  // Phase 2A: profiles.ui_mode may not exist before the migration lands; default to guided.
  const prof = await safeSelect<any>(sb.from("profiles").select("ui_mode, expectation_acknowledged_at").eq("user_id", user.id).maybeSingle());
  const uiMode = prof?.ui_mode === "expert" ? "expert" : "guided";
  const talk = await currentTalk(user.id);
  const seats = counts?.founding_seats_remaining == null ? null : Number(counts.founding_seats_remaining);
  const sub = preferredSubscription(subs ?? []);
  const grace = isFoundingGrace(!!m?.founding_price, m?.plan_ends_at ?? null);
  const paid = !!m && hasPaidPlan === true;
  const extensionActive = !!m?.extension_active && (!m.extension_until || new Date(m.extension_until) > new Date());
  const trialActive = m?.plan === "spark" && m?.trial_ends_at && new Date(m.trial_ends_at) > new Date();
  const periodLabel = { monthly: "a month", six_month: "for six months", twelve_month: "for twelve months" } as const;
  const foundingPrices: Record<keyof typeof periodLabel, number> = {
    monthly: PRICING.founding.monthly,
    six_month: PRICING.founding.sixMonth,
    twelve_month: PRICING.founding.twelveMonth,
  };
  const billingPeriod = m?.billing_period as keyof typeof periodLabel | null | undefined;
  const periodText = billingPeriod && billingPeriod in periodLabel ? periodLabel[billingPeriod] : null;
  const price = m?.plan === "founding"
    ? (billingPeriod && billingPeriod in foundingPrices ? foundingPrices[billingPeriod] : null)
    : PRICING.regular.monthly;
  const moneyBackDeadline = moneyBackUntil(inv);
  const dunning = sub?.status === "past_due";
  // A cancellation made in Stripe keeps the plan until the period ends: the running subscription then carries the day
  // it ends (cancel_at), or at least the fact that it was canceled (canceled_at), and there is no renewal to announce.
  const running = !!sub && isHeldSubscriptionStatus(sub.status);
  const endsAt: string | null = running ? sub.cancel_at ?? (sub.canceled_at ? m?.plan_ends_at ?? null : null) : null;
  // A1-M1. The subscription still runs at Stripe, but its last prepaid renewal was not charged (a pause or a cancel there).
  // The member keeps the billing controls and is told, whatever the plan says.
  const unpaidRenewal = running && !!sub.unpaid_period_end;
  const coveredUntil: string | null = unpaidRenewal ? sub.covered_until ?? null : null;
  const coveredAhead = !!coveredUntil && new Date(coveredUntil) > new Date();
  const pausedUntil: string | null = paid && isPaused(m?.paused_until) ? m.paused_until : null;
  const longDate = (iso: string) => usDate(iso);
  const unpaidNotice = unpaidRenewal && (
    <div role="status" className="mt-2 rounded-[var(--radius)] border border-[var(--warning-text)] bg-[var(--surface-2)] p-3 t-compact">
      <p className="font-medium">Your last renewal was not charged.</p>
      <p>Nothing was taken for it. This can happen when a plan is paused over its renewal day. {coveredUntil ? (coveredAhead ? `Your access runs until ${longDate(coveredUntil)}.` : `Your access ended on ${longDate(coveredUntil)}.`) : ""}</p>
      <p>To go on, write to <a href={`mailto:${SUPPORT_EMAIL}`} className="underline">{SUPPORT_EMAIL}</a> and we will set it right with you. Or cancel the subscription below, so it does not run on.</p>
    </div>
  );
  return (
    <div className="mx-auto max-w-3xl">
      <h1 className="t-page-title mb-4">My account</h1>
      {talk && prof?.expectation_acknowledged_at && (
        <Card className="mb-4 flex flex-wrap items-center justify-between gap-3 p-3 sm:p-4" data-tour-replay-card>
          <div className="min-w-0">
            <h2 className="t-body font-medium">{TOUR_REPLAY_HEADING}</h2>
            <p className="t-compact text-[var(--text-secondary)]">{TOUR_REPLAY_BODY}</p>
          </div>
          <Link
            href="/today?tour=1"
            className="inline-flex min-h-11 shrink-0 items-center gap-2 rounded-[var(--radius)] border border-[var(--border-strong)] px-4 t-compact font-medium hover:bg-[var(--surface-2)]"
          >
            {TOUR_REPLAY_ACTION}
            <span aria-hidden="true">→</span>
          </Link>
        </Card>
      )}
      {/* Back from Stripe: say what happened. The plan itself is switched on by Stripe's confirmation, which can take a moment. */}
      {sp.purchased === "1" && (
        <div role="status" className="mb-4 rounded-[var(--radius)] border border-[var(--accent-outline)] bg-[var(--surface-2)] p-3 t-compact">
          {paid ? "Payment received. Your membership is active. Thank you." : "Payment received. Thank you. Your membership switches on as soon as Stripe confirms it, usually within a minute. Refresh this page if it still shows Free."}
          {" "}<Link href="/today" className="inline-flex min-h-11 items-center underline">Go to Today</Link>
        </div>
      )}
      {sp.addon === "1" && (
        <div role="status" className="mb-4 rounded-[var(--radius)] border border-[var(--accent-outline)] bg-[var(--surface-2)] p-3 t-compact">
          Review purchased. Thank you. Next, send us what you want reviewed. <Link href="/reviews" className="inline-flex min-h-11 items-center underline">Open your reviews</Link>
        </div>
      )}
      {dunning && (
        <div role="alert" className="mb-4 rounded-[var(--radius)] border border-[var(--warning-text)] bg-[var(--surface-2)] p-3 t-compact">
          Your last payment did not go through. Update your card to keep your plan and your founding price. <PortalButton label="Update card" variant="ghost" />
        </div>
      )}
      <Card>
        {paid ? (
          <>
            <h2 className="t-title">{m.plan === "founding" ? "Founding Member" : "Member"}{price != null && periodText ? <span className="t-compact text-[var(--text-secondary)]"> ${price} {periodText}</span> : null}</h2>
            {m.founding_price && <p className="t-compact text-[var(--accent-text)]">Price kept for life while active.</p>}
            {pausedUntil && (
              <div role="status" className="mt-2 flex flex-wrap items-center justify-between gap-3 rounded-[var(--radius)] border border-[var(--accent-outline)] bg-[var(--surface-2)] p-3 t-compact">
                <p>Your plan is paused {pausedUntilText(pausedUntil)}. No payment is taken and the member tools are locked while it is paused. Your work is saved.</p>
                {running && <ResumeButton />}
              </div>
            )}
            {!dunning && endsAt && <p className="t-compact text-[var(--text-secondary)]">Ends {longDate(endsAt)}. You will not be charged again.</p>}
            {!dunning && !endsAt && !pausedUntil && unpaidRenewal && coveredAhead && unpaidNotice}
            {!dunning && !endsAt && !pausedUntil && !unpaidRenewal && m.plan_ends_at && <p className="t-compact text-[var(--text-secondary)]">Renews {longDate(m.plan_ends_at)}.</p>}
            <div className="mt-4 flex flex-wrap gap-2">
              {unpaidRenewal ? <PortalButton label="Update card" task="card" /> : pausedUntil ? <p className="t-compact basis-full text-[var(--text-secondary)]">To change your billing period, resume your plan first.</p> : <PortalButton label="Change period" />}
              {running && !dunning && !endsAt && !pausedUntil && !unpaidRenewal && <PauseControl nextPauseAt={nextPauseAt(m.last_paused_at)?.toISOString() ?? null} period={sub?.billing_period ?? m.billing_period} renewsAt={sub?.current_period_end ?? m.plan_ends_at} />}
              {!(pausedUntil && (endsAt || dunning)) && <PortalButton label="Cancel" variant="ghost" />}
            </div>
            {moneyBackDeadline && moneyBackDeadline > new Date() && <p className="t-metadata mt-2 text-[var(--text-muted)]">Money-back until {usDateShort(moneyBackDeadline)}. Write to us and it is done.</p>}
          </>
        ) : unpaidRenewal ? (
          <>
            <h2 className="t-title">Billing needs your attention</h2>
            {unpaidNotice}
            <div className="mt-4 flex flex-wrap gap-2">
              <PortalButton label="Update card" task="card" />
              <PortalButton label="Cancel" variant="ghost" />
            </div>
          </>
        ) : extensionActive ? (
          <>
            <h2 className="t-title">100-Application Extension</h2>
            <p className="t-compact text-[var(--text-secondary)]">
              Your free access extension is active while you keep applying with ready applications every week.
              {m.extension_until ? ` Currently active until ${usDate(m.extension_until)}.` : ""}
            </p>
          </>
        ) : (
          <>
            <h2 className="t-title">Free{trialActive ? ", trial active" : ""}</h2>
            {trialActive && <p className="t-compact text-[var(--text-secondary)]">Member tools are open for one idea and three events until {usDateShort(m.trial_ends_at)}.</p>}
            <div className="mt-4">{seats == null ? <p className="t-compact text-[var(--text-secondary)]">Plan availability is temporarily unavailable. Please try again shortly.</p> : <PlanButtons seatsRemaining={seats} foundingGrace={grace} signedIn />}</div>
          </>
        )}
      </Card>
      <Card className="mt-6">
        <h2 className="t-section">Ready applications sent</h2>
        <p className="t-display tabular">{Number(ready ?? 0)} <span className="t-body text-[var(--text-secondary)]">of 100</span></p>
        <p className="t-compact text-[var(--text-secondary)]">If you reach 100 and are not chosen, send us the proof and we extend your access free while you keep applying every week.</p>
        {/* Parked under decision 16C: the "Request the extension" link (to /me/extension) stays hidden until that page is built. */}
      </Card>
      <Card className="mt-6">
        <h2 className="t-section mb-3">Allowances {resetsOn && !freePlan && <span className="t-compact text-[var(--text-secondary)]">(reset {resetsOn})</span>}</h2>
        {!paid && !trialActive && !m?.extension_active && <p className="t-compact mb-3 text-[var(--text-secondary)]">These are a member's monthly allowances. On the free plan the tools they count stay locked, apart from what the free plan includes; they open again with a membership.</p>}
        <div className="grid gap-4 sm:grid-cols-2">
          {rows.map((r) => {
            // A1-M7. The free plan's one set of ideas is for good and never resets. A locked tool has no reset date either.
            const lifetime = freePlan && r.key === "idea_batch";
            return <AllowanceMeter key={r.key} label={r.label} used={r.used} allowed={r.allowed} resetsOn={lifetime || r.allowed === 0 ? "" : resetsOn}
              {...(lifetime ? { note: `${freeIdeasLine(r.used >= 1)} It is one set in all. It does not reset.` } : {})} />;
          })}
        </div>
      </Card>
      <Card className="mt-6">
        <h2 className="t-section mb-1">Workspace mode</h2>
        <p className="t-compact mb-3 text-[var(--text-secondary)]">Switch any time. Your work is the same in both.</p>
        <UiModeToggle talkId={talk?.id ?? null} initial={uiMode} />
      </Card>
      <Card className="mt-6">
        <h2 className="t-section mb-1">Text size</h2>
        <p className="t-compact mb-3 text-[var(--text-secondary)]">Choose the size that is comfortable to read. It changes every screen on this device.</p>
        <TextSizeControl />
      </Card>
      <Card className="mt-6 flex flex-wrap items-center justify-between gap-3">
        <div className="min-w-0">
          <h2 className="t-section">My checklist</h2>
          <p className="t-compact text-[var(--text-secondary)]">One page with your 7 steps and a box to tick for each. You can print it.</p>
        </div>
        <Link
          href="/journey/checklist"
          className="inline-flex min-h-11 shrink-0 items-center gap-2 rounded-[var(--radius)] border border-[var(--border-strong)] px-4 t-compact font-medium hover:bg-[var(--surface-2)]"
        >
          Open my checklist
          <span aria-hidden="true">→</span>
        </Link>
      </Card>
      {paid && (
        <Card className="mt-6">
          <h2 className="t-section">Human review</h2>
          <p className="t-compact text-[var(--text-secondary)] mb-3">Written notes against the rubric within {PRICING.addons.slaBusinessDays} business days.</p>
          <AddonButtons />
          <p className="t-compact mt-3"><Link href="/reviews" className="underline">Your human reviews: buy, submit and read them</Link></p>
        </Card>
      )}
      <Card className="mt-6 flex flex-wrap items-center justify-between gap-3">
        <div>
          <h2 className="t-section">Account</h2>
          <p className="t-compact text-[var(--text-secondary)]">Signed in as <span className="break-all">{user.email}</span>. You log in with an emailed link, so there is no password to change.</p>
        </div>
        <form action={signOut}><Button type="submit" variant="secondary" size="sm">Log out</Button></form>
      </Card>
    </div>
  );
}
