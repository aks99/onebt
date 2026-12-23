"use client";
import { useCallback, useEffect, useState } from "react";
import { Button, Card, cx } from "@onebigtalk/ui";
import { inputClass } from "@/components/amplify/shared";

// Decision 6A: curator queue for organizer claims. The API computes whether the claimant's email domain matches the
// event's official domain; the curator decides. Approving applies the proposed updates (server side).
export interface Claim {
  id: string; event_id?: string | null; event_name?: string | null; status?: string | null; created_at?: string | null;
  claimant_name?: string | null; claimant_email?: string | null; role?: string | null; email_domain?: string | null; official_domain?: string | null;
  domain_match?: boolean | null; proposed_updates?: Record<string, unknown> | null;
}
const LABELS: Record<string, string> = { call_status: "Call status", application_deadline: "Application deadline", application_form_url: "Application form URL", public_contact_email: "Public contact email", notes: "Notes" };

export function ClaimsQueue() {
  const [claims, setClaims] = useState<Claim[] | null>(null);
  const [err, setErr] = useState<string | null>(null);
  const load = useCallback(async () => {
    try {
      const r = await fetch("/api/curate/claims", { cache: "no-store" }); if (!r.ok) throw new Error("load");
      const j = await r.json(); const list: Claim[] = Array.isArray(j) ? j : j?.claims ?? j?.data ?? [];
      setClaims(list.filter((c) => !c.status || c.status === "pending")); setErr(null);
    } catch { setErr("We couldn't load the claims. Refresh to try again."); }
  }, []);
  useEffect(() => { void load(); }, [load]);
  return (
    <section className="flex flex-col gap-3" aria-label="Organizer claims">
      <h2 className="t-section">Organizer claims</h2>
      <p className="t-compact text-[var(--text-secondary)]">Public updates from organizers. Approve only when the email domain matches the event's official domain, or you have checked it another way.</p>
      {err && <p role="alert" className="t-compact text-[var(--danger-text)]">{err}</p>}
      {claims === null && !err && <p className="t-compact text-[var(--text-secondary)]">Loading…</p>}
      {claims?.length === 0 && <Card><p className="t-compact text-[var(--text-secondary)]">No pending claims.</p></Card>}
      {claims?.map((c) => <ClaimItem key={c.id} claim={c} onDone={load} />)}
    </section>
  );
}

function ClaimItem({ claim: c, onDone }: { claim: Claim; onDone: () => void }) {
  const [note, setNote] = useState(""); const [busy, setBusy] = useState<"approve" | "reject" | null>(null); const [err, setErr] = useState<string | null>(null);
  const entries = Object.entries(c.proposed_updates ?? {}).filter(([, v]) => v !== "" && v != null);
  const decide = async (decision: "approve" | "reject") => {
    setBusy(decision); setErr(null);
    try {
      const r = await fetch(`/api/curate/claims/${c.id}/decide`, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ decision, note: note.trim() || undefined }) });
      if (!r.ok) { const j = await r.json().catch(() => ({})); setErr(j?.message ?? "That didn't work. Please try again."); } else onDone();
    } catch { setErr("We couldn't reach the server. Please try again."); } finally { setBusy(null); }
  };
  const match = c.domain_match;
  return (
    <Card className="flex flex-col gap-3">
      <div className="flex flex-wrap items-start justify-between gap-2">
        <div><h3 className="t-title">{c.event_name ?? "Event"}</h3><p className="t-compact text-[var(--text-secondary)]">{c.claimant_name} · {c.role} · {c.claimant_email}</p></div>
        <span className={cx("t-metadata rounded-full bg-[var(--surface-2)] px-2 py-1", match ? "text-[var(--success-text)]" : "text-[var(--warning-text)]")}>
          {match == null ? "Domain not checked" : match ? `Domain matches${c.official_domain ? ` (${c.official_domain})` : ""}` : `Domain does not match${c.official_domain ? ` (official: ${c.official_domain})` : ""}`}
        </span>
      </div>
      <dl className="grid grid-cols-[160px_1fr] gap-y-1 t-compact">
        {entries.length === 0 && <dd className="col-span-2 text-[var(--text-secondary)]">No updates proposed.</dd>}
        {entries.map(([k, v]) => (<div key={k} className="contents"><dt className="text-[var(--text-muted)]">{LABELS[k] ?? k}</dt><dd className="break-words">{String(v)}</dd></div>))}
      </dl>
      <label className="flex flex-col t-metadata">Review note<input value={note} onChange={(e) => setNote(e.target.value)} className={inputClass} placeholder="What you checked, or why you are rejecting" /></label>
      {err && <p role="alert" className="t-compact text-[var(--danger-text)]">{err}</p>}
      <div className="flex flex-wrap gap-2">
        <Button loading={busy === "approve"} disabled={busy !== null} onClick={() => decide("approve")}>Approve</Button>
        <Button variant="secondary" loading={busy === "reject"} disabled={busy !== null} onClick={() => decide("reject")}>Reject</Button>
      </div>
    </Card>
  );
}
