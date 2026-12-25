"use client";
import * as React from "react";
import { Button } from "@onebigtalk/ui";
import { useRouter } from "next/navigation";
import { foundingPriceAvailable } from "@/lib/billing/subscription-selection";
import { PAUSE_MONTHS, pauseChoices, pauseDate } from "@/lib/billing/pause-rules";
import { ErrorNote } from "@/components/ui/ErrorNote";

const PLAN_CHOICES: Record<string, string> = { monthly: "the monthly plan", six_month: "the six-month plan", twelve_month: "the twelve-month plan" };

// Starts a Stripe Checkout for a plan or an add-on. Shows the fixed error text if anything fails.
export function PlanButtons({ seatsRemaining, foundingGrace = false, signedIn }: { seatsRemaining: number; foundingGrace?: boolean; signedIn: boolean }) {
  const router = useRouter();
  const [busy, setBusy] = React.useState<string | null>(null);
  const [error, setError] = React.useState<string | null>(null);
  // A1-M3. Set when the server says the founding price is gone, so the buttons show what is on offer now.
  const [seatTaken, setSeatTaken] = React.useState(false);
  const founding = foundingPriceAvailable(seatsRemaining, foundingGrace) && !seatTaken;
  // The plan chosen before logging in travels in the way back (?plan=), so it is not lost on the way through login.
  const back = (period?: string) => `/login?next=${encodeURIComponent(period ? `/pricing?plan=${period}` : "/pricing")}`;
  // Read after the page has loaded, so the server and the browser draw the same thing first.
  const [chosen, setChosen] = React.useState<string | undefined>(undefined);
  React.useEffect(() => { if (signedIn) setChosen(PLAN_CHOICES[new URLSearchParams(window.location.search).get("plan") ?? ""]); }, [signedIn]);
  async function go(body: Record<string, string>, key: string) {
    if (!signedIn) { window.location.href = back(body.period); return; }
    setBusy(key); setError(null);
    try {
      // The tier sent is the price the member was shown, so a change in between is told and not applied.
      const r = await fetch("/api/billing/checkout", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ ...body, tier: founding ? "founding" : "regular" }) });
      const j = await r.json().catch(() => ({}));
      // The session ran out while the member was deciding: log in again and come back to the same choice.
      if (r.status === 401) { window.location.href = back(body.period); return; }
      if (j.url) window.location.href = j.url;
      else {
        setError(j.message ?? "That did not work. Nothing was charged. Try again."); setBusy(null);
        if (j.error === "TERMS_CHANGED") { setSeatTaken(true); router.refresh(); }
      }
    } catch { setError("We couldn't reach checkout. Nothing was charged. Please try again."); setBusy(null); }
  }
  return (
    <div className="flex flex-col gap-3">
      {chosen && <p role="status" className="t-compact">You chose {chosen}. Press its button to go on to payment.</p>}
      <div className="flex flex-wrap gap-2">
        {founding ? (
          <>
            <Button onClick={() => go({ period: "monthly" }, "m")} loading={busy === "m"}>$17 a month</Button>
            <Button onClick={() => go({ period: "six_month" }, "6")} loading={busy === "6"} variant="secondary">$77 for six months</Button>
            <Button onClick={() => go({ period: "twelve_month" }, "12")} loading={busy === "12"} variant="secondary">$147 for twelve months</Button>
          </>
        ) : (
          <Button onClick={() => go({ period: "monthly" }, "r")} loading={busy === "r"}>$97 a month</Button>
        )}
      </div>
      {error && <ErrorNote>{error}</ErrorNote>}
    </div>
  );
}

export function AddonButtons() {
  const [busy, setBusy] = React.useState<string | null>(null);
  const [error, setError] = React.useState<string | null>(null);
  async function go(kind: string) {
    setBusy(kind); setError(null);
    try { const r = await fetch("/api/billing/checkout", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ kind }) });
      if (r.status === 401) { window.location.href = `/login?next=${encodeURIComponent("/reviews")}`; return; }
      const j = await r.json().catch(() => ({})); if (j.url) window.location.href = j.url; else { setError(j.message ?? "That did not work. Nothing was charged. Try again."); setBusy(null); }
    } catch { setError("We couldn't reach checkout. Nothing was charged. Please try again."); setBusy(null); }
  }
  return (
    <div className="flex flex-wrap gap-2">
      <Button variant="secondary" size="sm" loading={busy === "application_review"} onClick={() => go("application_review")}>Application review, $497</Button>
      <Button variant="secondary" size="sm" loading={busy === "script_review"} onClick={() => go("script_review")}>Script review, $497</Button>
      {error && <ErrorNote className="basis-full">{error}</ErrorNote>}
    </div>
  );
}

export function PortalButton({ label, variant = "secondary", task }: { label: string; variant?: "secondary" | "ghost"; task?: "card" }) {
  const [busy, setBusy] = React.useState(false);
  const [error, setError] = React.useState<string | null>(null);
  return <span className="inline-flex flex-col gap-2"><Button variant={variant} size="sm" loading={busy} onClick={async () => { setBusy(true); setError(null); try { const r = await fetch("/api/billing/portal", { method: "POST", ...(task ? { headers: { "content-type": "application/json" }, body: JSON.stringify({ task }) } : {}) }); const j = await r.json().catch(() => ({})); if (j.url) window.location.href = j.url; else { setError(j.message ?? (j.error === "NO_SUBSCRIPTION" ? "There is no Stripe subscription to manage for this plan." : "Could not open billing settings. Try again.")); setBusy(false); } } catch { setError("Couldn't reach billing settings. Please try again."); setBusy(false); } }}>{label}</Button>{error && <ErrorNote>{error}</ErrorNote>}</span>;
}

async function sendPause(body: Record<string, unknown>, fallback: string): Promise<string | null> {
  try {
    const r = await fetch("/api/billing/pause", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(body) });
    if (r.ok) return null;
    const j = await r.json().catch(() => ({}));
    return j.message ?? fallback;
  } catch { return "We couldn't reach billing. Please refresh the page, then try again."; }
}

const MONTH_LABEL: Record<(typeof PAUSE_MONTHS)[number], string> = { 1: "One month", 2: "Two months", 3: "Three months" };

// Pause (S7.3): one to three months, once a year. The button opens the choice, and nothing happens until it is
// confirmed. `nextPauseAt` is set when this year's pause has been used. A six- or twelve-month plan offers only the
// lengths that end before its renewal day (P1-H1), and says so when there are none.
export function PauseControl({ nextPauseAt, period = "monthly", renewsAt = null }: { nextPauseAt: string | null; period?: string | null; renewsAt?: string | null }) {
  const router = useRouter();
  const [open, setOpen] = React.useState(false);
  const [months, setMonths] = React.useState<(typeof PAUSE_MONTHS)[number]>(1);
  const [busy, setBusy] = React.useState(false);
  const [error, setError] = React.useState<string | null>(null);
  if (nextPauseAt) return <span className="inline-flex min-h-9 items-center t-metadata text-[var(--text-muted)]">You have used your pause for this year. You can pause again from {pauseDate(nextPauseAt)}.</span>;
  const choices = pauseChoices(period, renewsAt);
  const prepaid = period !== "monthly";
  if (!choices.length) return <span className="inline-flex min-h-9 items-center t-metadata text-[var(--text-muted)]">{renewsAt ? `Your plan renews on ${pauseDate(renewsAt)}. A plan paid ahead cannot be paused over its renewal day. You can pause after it.` : "Your plan cannot be paused right now."}</span>;
  if (!open) return <Button variant="secondary" size="sm" aria-expanded={false} onClick={() => { setError(null); setOpen(true); }}>Pause</Button>;
  const pause = async () => {
    setBusy(true); setError(null);
    const problem = await sendPause({ action: "pause", months }, "That did not work. Please try again.");
    setBusy(false);
    if (problem) setError(problem); else { setOpen(false); router.refresh(); }
  };
  return (
    <div role="group" aria-label="Pause your plan" className="flex basis-full flex-col gap-3 rounded-[var(--radius)] border border-[var(--border-subtle)] bg-[var(--surface-2)] p-3">
      <p className="t-compact">While your plan is paused, no payment is taken and the member tools are locked. Your work stays saved. The plan starts again by itself on the day the pause ends, or earlier if you resume it. A period you have already paid for keeps running. You can pause once a year.</p>
      {prepaid && renewsAt && <p className="t-compact">You have paid until {pauseDate(renewsAt)}. A pause does not move that day, and it has to end before it.</p>}
      <label className="flex flex-col gap-1 t-compact sm:w-56">How long
        <select value={months} disabled={busy} onChange={(e) => setMonths(PAUSE_MONTHS.find((m) => m === Number(e.target.value)) ?? 1)} className="h-11 rounded-[var(--radius)] border border-[var(--input)] bg-[var(--surface)] px-3 t-body">
          {choices.map((m) => <option key={m} value={m}>{MONTH_LABEL[m]}</option>)}
        </select>
      </label>
      <div className="flex flex-wrap gap-2">
        <Button size="sm" loading={busy} onClick={pause}>Pause my plan</Button>
        <Button size="sm" variant="ghost" disabled={busy} onClick={() => setOpen(false)}>Not now</Button>
      </div>
      {error && <ErrorNote>{error}</ErrorNote>}
    </div>
  );
}

export function ResumeButton() {
  const router = useRouter();
  const [busy, setBusy] = React.useState(false);
  const [error, setError] = React.useState<string | null>(null);
  return (
    <span className="inline-flex flex-col gap-2">
      <Button size="sm" loading={busy} onClick={async () => {
        setBusy(true); setError(null);
        const problem = await sendPause({ action: "resume" }, "That did not work. Please try again.");
        setBusy(false);
        if (problem) setError(problem); else router.refresh();
      }}>Resume now</Button>
      {error && <ErrorNote>{error}</ErrorNote>}
    </span>
  );
}
