"use client";
import * as React from "react";
import { GateNotice } from "@onebigtalk/ui";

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

export function Gate({ what, reason, onNotNow, exhausted }: { what: string; reason: string; onNotNow?: () => void; exhausted?: { used: number; allowed: number; resetsOn: string } }) {
  // null until the count is read, and when it cannot be read: the notice then links to the plans
  // instead of showing a price that might not be the one charged.
  const [seats, setSeats] = React.useState<number | null>(null);
  const [busyPlan, setBusyPlan] = React.useState<GatePeriod | null>(null);
  const [error, setError] = React.useState<string | null>(null);
  const lockRef = React.useRef(createGateCheckoutLock());
  React.useEffect(() => {
    fetch("/api/public-counts").then((r) => r.json()).then((j) => setSeats(j.founding_seats_remaining == null || !Number.isFinite(Number(j.founding_seats_remaining)) ? null : Number(j.founding_seats_remaining))).catch(() => setSeats(null));
  }, []);
  async function choose(period: GatePeriod) {
    if (!lockRef.current.tryAcquire()) return;
    setBusyPlan(period);
    setError(null);
    try {
      const r = await fetch("/api/billing/checkout", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ period: period === "regular_monthly" ? "monthly" : period }) });
      const j = await r.json().catch(() => ({}));
      if (j.url) window.location.href = j.url;
      else {
        setError(j.message ?? "Checkout did not start. Nothing was charged. Please try again.");
        lockRef.current.release();
        setBusyPlan(null);
      }
    } catch {
      setError("We couldn't reach checkout. Nothing was charged. Please try again.");
      lockRef.current.release();
      setBusyPlan(null);
    }
  }
  return <div><GateNotice what={what} reason={reason} seatsRemaining={seats} trialAvailable={false} busyPlan={busyPlan} onChoosePlan={choose} onNotNow={onNotNow} exhausted={exhausted} />{error && <p role="alert" className="mt-2 t-compact text-[var(--danger-text)]">{error}</p>}</div>;
}

// Maps an AI action error to the gate copy the screen shows (10.3 plain-language allowances).
export function gateFor(code: string, message: string, what: string) {
  if (code === "ALLOWANCE_EXHAUSTED") {
    const m = message.match(/used this month's (\d+)/);
    const reset = message.match(/Resets (.+?)\./);
    return { what, reason: message, exhausted: { used: Number(m?.[1] ?? 0), allowed: Number(m?.[1] ?? 0), resetsOn: reset?.[1] ?? "next month" } };
  }
  if (code === "PLAN_REQUIRED" || code === "MEMBERSHIP_REQUIRED") return { what, reason: message || "This is a member tool." };
  if (code === "TRIAL_LIMIT") return { what, reason: message || "Your trial covers one idea and three events." };
  if (code === "FAIR_USE_REACHED" || code === "COST_CAP_REACHED") return { what, reason: message };
  // The free plan's one Pitch Pack, and a paid feature the database refused to a member whose plan has ended.
  if (code === "SPARK_PACK_LIMIT" || code === "MEMBERSHIP_REQUIRED") return { what, reason: message || "This is part of membership." };
  // Not plan limits: a draft the content guidelines check refused, or something we could not read. Nothing was
  // charged, a plan would not change it, so the screen shows the message and never the upgrade sheet.
  if (code === "COMPLIANCE_BLOCKED" || code === "TRY_AGAIN") return null;
  return null;
}
