"use client";
import * as React from "react";
import { GateNotice } from "@onebigtalk/ui";
import { PLAN_PAUSED, RESUME_HREF, nextResetText, pausedSentence, type PlanState } from "@/lib/access";

// The one upgrade sheet (S7.4), inline and never a wall. Seats are read once from /api/public-counts.
// The trial starts at sign-up (3 days, no card), so there is never a "start trial" button here.
type GatePeriod = "monthly" | "six_month" | "twelve_month" | "regular_monthly";

// Pure helper so the checkout double-submit lock can be unit tested cleanly.
export function createGateCheckoutLock() {
  let active = false;
  return {
    tryAcquire() {
      if (active) return false;
      active = true;
      return true;
    },
    release() {
      active = false;
    },
  };
}

// One lock for the page, not one per Gate on screen (Codex audit, finding 46). A Gate that is dismissed and shown
// again is a new component; a lock kept in the component let that second Gate start a second checkout while the
// first request was still on its way.
const checkoutLock = createGateCheckoutLock();

// The member's plan state, read once by a Gate that was not told it (P1-M1). undefined: not answered yet.
// null: could not be read, so the sheet links to the plans and shows no price.
function usePlanState(needed: boolean): PlanState | null | undefined {
  const [state, setState] = React.useState<PlanState | null | undefined>(undefined);
  React.useEffect(() => {
    if (!needed) return;
    let live = true;
    fetch("/api/me/plan-state", { cache: "no-store" }).then((r) => (r.ok ? r.json() : null)).then((j) => { if (live) setState(j && typeof j.paused === "boolean" ? (j as PlanState) : null); }).catch(() => { if (live) setState(null); });
    return () => { live = false; };
  }, [needed]);
  return state;
}

export function Gate({ what, reason, onNotNow, exhausted, paused, limit }: { what: string; reason: string; onNotNow?: () => void; exhausted?: { used: number; allowed: number; resetsOn: string }; paused?: boolean; limit?: { resetsOn: string } }) {
  // The upgrade sheet is for a member who has no plan. A paused member has one, and a usage limit is the same on every
  // plan, so neither of those asks the server and neither shows a price. Every other Gate asks once and waits for the
  // answer before it shows any price button.
  const needsState = !exhausted && !limit && !paused;
  const plan = usePlanState(needsState);
  // null until the count is read, and when it cannot be read: the notice then links to the plans
  // instead of showing a price that might not be the one charged.
  const [seats, setSeats] = React.useState<number | null>(null);
  const [busyPlan, setBusyPlan] = React.useState<GatePeriod | null>(null);
  const [error, setError] = React.useState<string | null>(null);
  // Whether this Gate is still on screen, and the checkout request it has in flight. A Gate that has gone (the
  // member chose "Not now", or the page moved on) cancels its request and never sends the member to checkout.
  const shown = React.useRef(true);
  const request = React.useRef<AbortController | null>(null);
  React.useEffect(() => {
    shown.current = true;
    // Back from the checkout page through the browser's page cache: the buttons work again.
    const restored = (e: PageTransitionEvent) => { if (e.persisted) { checkoutLock.release(); setBusyPlan(null); } };
    window.addEventListener("pageshow", restored);
    return () => { shown.current = false; request.current?.abort(); window.removeEventListener("pageshow", restored); };
  }, []);
  React.useEffect(() => {
    fetch("/api/public-counts").then((r) => r.json()).then((j) => setSeats(j.founding_seats_remaining == null || !Number.isFinite(Number(j.founding_seats_remaining)) ? null : Number(j.founding_seats_remaining))).catch(() => setSeats(null));
  }, []);
  async function choose(period: GatePeriod) {
    if (!checkoutLock.tryAcquire()) return;
    const ctl = new AbortController();
    request.current = ctl;
    setBusyPlan(period);
    setError(null);
    let leaving = false;
    try {
      const r = await fetch("/api/billing/checkout", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ period: period === "regular_monthly" ? "monthly" : period, tier: period === "regular_monthly" ? "regular" : "founding" }), signal: ctl.signal });
      const j = await r.json().catch(() => ({}));
      // Dismissed while the request ran: stay on the page. Nothing was charged; a checkout page was never opened.
      if (!shown.current || ctl.signal.aborted) return;
      if (j.url) { leaving = true; window.location.href = j.url; return; }
      // The founding price is gone. Nothing was held or opened: say so, and show the price that is on offer now. The public
      // count is cached for a minute and could still say there is a seat, so the server's word is taken here.
      if (j.error === "TERMS_CHANGED") { setError(j.message ?? "The plans changed while you were looking. Nothing was charged. Please choose again."); setSeats(0); return; }
      setError(j.message ?? "Checkout did not start. Nothing was charged. Please try again.");
    } catch {
      if (shown.current && !ctl.signal.aborted) setError("We couldn't reach checkout. Nothing was charged. Please try again.");
    } finally {
      // The lock is kept only while the browser is on its way to the checkout page.
      if (!leaving) { checkoutLock.release(); if (shown.current) setBusyPlan(null); }
      if (request.current === ctl) request.current = null;
    }
  }
  // "Not now" is disabled while a checkout request runs (GateNotice); this also covers a click that was already on its way.
  const notNow = onNotNow ? () => { if (!busyPlan) onNotNow(); } : undefined;
  const pausedState = paused ? { until: null as string | null } : plan?.paused ? { until: plan.pausedUntil } : null;
  if (pausedState) {
    // The server's own sentence when it sent one (it carries the date); otherwise built from the state read here.
    const text = paused && /paused/i.test(reason) ? reason : pausedSentence(pausedState.until);
    return <GateNotice what={what} reason={reason} seatsRemaining={null} trialAvailable={false} onNotNow={notNow} paused={{ text, resumeHref: RESUME_HREF }} />;
  }
  return <div><GateNotice what={what} reason={reason} seatsRemaining={plan === null ? null : seats} trialAvailable={false} busyPlan={busyPlan} onChoosePlan={choose} onNotNow={notNow} exhausted={exhausted} limit={limit} checking={needsState && plan === undefined} />{error && <p role="alert" className="mt-2 t-compact text-[var(--danger-text)]">{error}</p>}</div>;
}

// Maps an AI action error to the gate copy the screen shows (10.3 plain-language allowances).
export function gateFor(code: string, message: string, what: string) {
  if (code === "ALLOWANCE_EXHAUSTED") {
    const m = message.match(/used this month's (\d+)/);
    const reset = message.match(/Resets (.+?)\./);
    return { what, reason: message, exhausted: { used: Number(m?.[1] ?? 0), allowed: Number(m?.[1] ?? 0), resetsOn: reset?.[1] ?? "next month" } };
  }
  // A paused plan (P1-M1): the date and the way back, never prices. The message is the server's sentence with the date.
  if (code === PLAN_PAUSED) return { what, reason: message || "Your plan is paused.", paused: true };
  if (code === "PLAN_REQUIRED" || code === "MEMBERSHIP_REQUIRED") return { what, reason: message || "This is a member tool." };
  if (code === "TRIAL_LIMIT") return { what, reason: message || "Your trial covers one idea and three events." };
  // The same limit on every plan, so a plan would not lift it: a neutral notice with the reset date (P2-M8).
  if (code === "FAIR_USE_REACHED" || code === "COST_CAP_REACHED") return { what, reason: message, limit: { resetsOn: nextResetText() } };
  // The free plan's one Pitch Pack, and a paid feature the database refused to a member whose plan has ended.
  if (code === "SPARK_PACK_LIMIT" || code === "SPARK_BIO_LIMIT" || code === "MEMBERSHIP_REQUIRED") return { what, reason: message || "This is part of membership." };
  // Not plan limits: a draft the content guidelines check refused, or something we could not read. Nothing was
  // charged, a plan would not change it, so the screen shows the message and never the upgrade sheet.
  if (code === "COMPLIANCE_BLOCKED" || code === "TRY_AGAIN") return null;
  return null;
}
