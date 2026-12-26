"use client";
import { useCallback, useEffect, useState } from "react";
import { Button, Card, cx } from "@onebigtalk/ui";
import { readableValue } from "@/lib/dates";
import { shortDate } from "@/lib/phase2-client";
import { extractEmailDomain } from "@/lib/claims/validate";
import { inputClass } from "@/components/amplify/shared";
import { ErrorNote } from "@/components/ui/ErrorNote";
import { safeHttpUrl } from "@/lib/security/safeUrl";
import { waitingText } from "@/lib/catalogue/organizers";

// Decision 6A: curator queue for organizer claims. The API computes whether the claimant's email domain matches the
// event's official domain; the curator decides. Approving applies the proposed updates (server side).
export interface Claim {
  id: string; event_id?: string | null; events?: { id?: string; ted_event_url?: string | null; name?: string | null; city?: string | null; country_code?: string | null; event_date?: string | null } | null; status?: string | null; created_at?: string | null;
  claimant_name?: string | null; claimant_email?: string | null; claimant_role?: string | null; review_note?: string | null; email_domain?: string | null; official_domain?: string | null;
  domain_matches_event?: boolean | null; proposed_updates?: Record<string, unknown> | null;
}
const LABELS: Record<string, string> = { call_status: "Call status", application_deadline: "Application deadline", application_url: "Application form URL", application_form_url: "Application form URL", public_contact_email: "Public contact email", notes: "Notes" };

const PAGE_SIZE = 25;
// What approving does to the live event. Notes are the one field that is kept for reference and never applied.
const APPLIED = ["call_status", "application_deadline", "application_url", "application_form_url", "public_contact_email"];
export function appliedSummary(updates: Record<string, unknown> | null | undefined): string[] {
  return Object.entries(updates ?? {}).filter(([k, v]) => APPLIED.includes(k) && v !== "" && v != null).map(([k, v]) => `${LABELS[k] ?? k}: ${readableValue(v)}`);
}

export function ClaimsQueue() {
  const [claims, setClaims] = useState<Claim[] | null>(null);
  const [total, setTotal] = useState(0);
  const [page, setPage] = useState(1);
  const [q, setQ] = useState(""); const [search, setSearch] = useState("");
  const [err, setErr] = useState<string | null>(null);
  // Said after an approval: what changed on the live event, and when it went to another event because of a merge (A2-M28).
  const [notice, setNotice] = useState<string | null>(null);
  const load = useCallback(async () => {
    try {
      const r = await fetch(`/api/curate/claims?page=${page}${search ? `&q=${encodeURIComponent(search)}` : ""}`, { cache: "no-store" }); if (!r.ok) throw new Error("load");
      const j = await r.json(); const list: Claim[] = Array.isArray(j) ? j : j?.claims ?? j?.data ?? [];
      const pending = list.filter((c) => !c.status || c.status === "pending");
      // The last claim of the last page was decided: show the page before it, not an empty one.
      if (!pending.length && page > 1) { setPage(page - 1); return; }
      setClaims(pending); setTotal(Array.isArray(j) ? pending.length : Number(j?.total ?? pending.length)); setErr(null);
    } catch { setErr("We couldn't load the claims. Refresh to try again."); }
  }, [page, search]);
  useEffect(() => { void load(); }, [load]);
  const last = Math.max(1, Math.ceil(total / PAGE_SIZE));
  const first = total === 0 ? 0 : (page - 1) * PAGE_SIZE + 1;
  return (
    <section className="flex flex-col gap-3" aria-label="Organizer claims">
      <h2 className="t-section">Organizer claims</h2>
      <p className="t-compact text-[var(--text-secondary)]">Public updates from organizers. Approve only when the email domain matches the event's official domain, or you have checked it another way. Approving changes the event here. The weekly sheet sync will not undo it, but please update the Google Sheet as well so that both say the same.</p>
      <form role="search" className="flex flex-wrap items-end gap-2" onSubmit={(e) => { e.preventDefault(); setPage(1); setSearch(q.trim()); }}>
        <label className="flex min-w-0 flex-1 flex-col gap-1 t-metadata text-[var(--text-muted)]">Search by event, claimant name, email or role<input value={q} onChange={(e) => setQ(e.target.value)} className={inputClass} /></label>
        <Button type="submit" variant="secondary">Search</Button>
        {search && <Button type="button" variant="ghost" onClick={() => { setQ(""); setSearch(""); setPage(1); }}>Clear</Button>}
      </form>
      {err && <ErrorNote>{err}</ErrorNote>}
      {notice && <p role="status" className="rounded-[var(--radius)] border border-[var(--border-strong)] p-3 t-compact">{notice}</p>}
      {claims === null && !err && <p className="t-compact text-[var(--text-secondary)]">Loading…</p>}
      {claims?.length === 0 && <Card><p className="t-compact text-[var(--text-secondary)]">{search ? "No pending claim matches that search." : "No pending claims."}</p></Card>}
      {claims && claims.length > 0 && <p role="status" className="t-compact text-[var(--text-secondary)]">Showing {first} to {first + claims.length - 1} of {total}. The claims that have waited longest are first.</p>}
      {claims?.map((c) => <ClaimItem key={c.id} claim={c} onDone={(message) => { setNotice(message ?? null); void load(); }} />)}
      {last > 1 && (
        <nav aria-label="Claim pages" className="flex flex-wrap items-center gap-3 t-compact">
          {page > 1 && <Button variant="ghost" onClick={() => setPage(page - 1)}>Previous page</Button>}
          <span className="tabular">Page {page} of {last}</span>
          {page < last && <Button variant="ghost" onClick={() => setPage(page + 1)}>Next page</Button>}
        </nav>
      )}
    </section>
  );
}

function ClaimItem({ claim: c, onDone }: { claim: Claim; onDone: (message?: string) => void }) {
  const [note, setNote] = useState(""); const [busy, setBusy] = useState<"approved" | "rejected" | null>(null); const [err, setErr] = useState<string | null>(null);
  const entries = Object.entries(c.proposed_updates ?? {}).filter(([, v]) => v !== "" && v != null);
  const decide = async (decision: "approved" | "rejected") => {
    setBusy(decision); setErr(null);
    try {
      const r = await fetch(`/api/curate/claims/${c.id}/decide`, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ decision, review_note: note.trim() || undefined }) });
      const j = await r.json().catch(() => ({}));
      if (!r.ok) { setErr(j?.message ?? "That didn't work. Please try again."); return; }
      if (decision === "rejected") { onDone("Rejected. Nothing on the live event was changed."); return; }
      const applied = appliedSummary(c.proposed_updates);
      const keys = entries.map(([k]) => k);
      const parts = [
        j?.movedToEvent ? j.message : "Approved.",
        applied.length ? `The live event now has these values. ${applied.join("; ")}.` : "No field of the live event was changed.",
        keys.includes("call_status") || keys.includes("application_deadline") ? "The event now shows as checked today." : "",
        keys.includes("notes") ? "The notes were stored for reference only." : "",
      ];
      onDone(parts.filter(Boolean).join(" "));
    } catch { setErr("We couldn't reach the server. Please try again."); } finally { setBusy(null); }
  };
  const match = c.domain_matches_event;
  const place = [c.events?.city, c.events?.country_code].filter(Boolean).join(", ");
  const about = [place, c.events?.event_date ? shortDate(c.events.event_date) : "date not known"].filter(Boolean).join(" · ");
  const claimantDomain = c.claimant_email ? extractEmailDomain(c.claimant_email) : "";
  return (
    <Card className="flex flex-col gap-3">
      <div className="flex flex-wrap items-start justify-between gap-2">
        {/* min-w-0 lets this column shrink inside the row, and the text may break anywhere: an email address can be 254
            characters with no space, which otherwise pushed the card wider than a phone screen (Codex audit, finding 50). */}
        <div className="min-w-0 max-w-full"><h3 className="t-title [overflow-wrap:anywhere]">{c.events?.name ?? "Event"}</h3>{c.events && <p className="t-compact [overflow-wrap:anywhere]">{about}</p>}{c.events && <p className="t-metadata text-[var(--text-muted)]">Event id {String(c.events.id ?? c.event_id ?? "").slice(0, 8)}{safeHttpUrl(c.events.ted_event_url) && <> · <a className="underline" href={safeHttpUrl(c.events.ted_event_url)!} target="_blank" rel="noreferrer">event page</a></>}</p>}<p className="t-compact font-medium">{c.created_at ? `Sent ${shortDate(c.created_at)}, ${waitingText(c.created_at)}` : "Date sent not known"}</p><p className="t-compact text-[var(--text-secondary)] [overflow-wrap:anywhere]">{c.claimant_name} · {c.claimant_role} · {c.claimant_email}</p></div>
        <span className={cx("t-metadata min-w-0 max-w-full rounded-[var(--radius)] bg-[var(--surface-2)] px-2 py-1 [overflow-wrap:anywhere]", "text-[var(--warning-text)]")}>
          {match == null ? "Domain not checked" : match ? "Claimant email domain appears to match (unverified)" : c.official_domain ? "Claimant email domain does not match" : "No official domain to compare with"}
        </span>
      </div>
      <dl className="grid grid-cols-1 gap-y-1 t-compact sm:grid-cols-[160px_minmax(0,1fr)]">
        <dt className="min-w-0 text-[var(--text-muted)]">Claimant domain</dt><dd className="min-w-0 [overflow-wrap:anywhere]">{claimantDomain || "not given"}</dd>
        <dt className="min-w-0 text-[var(--text-muted)]">Official event domain</dt><dd className="min-w-0 [overflow-wrap:anywhere]">{c.official_domain ?? "none on file for this event"}</dd>
      </dl>
      <p className="t-metadata text-[var(--text-muted)]">The domain match is advisory only. Verify the claimant yourself before approving.</p>
      {c.review_note && <p className="t-compact [overflow-wrap:anywhere]"><strong>Review note:</strong> {c.review_note}</p>}
      <dl className="grid grid-cols-1 gap-y-1 t-compact sm:grid-cols-[160px_minmax(0,1fr)]">
        {entries.length === 0 && <dd className="col-span-2 text-[var(--text-secondary)]">No updates proposed.</dd>}
        {entries.map(([k, v]) => (<div key={k} className="contents"><dt className="min-w-0 text-[var(--text-muted)] [overflow-wrap:anywhere]">{LABELS[k] ?? k}</dt><dd className="min-w-0 [overflow-wrap:anywhere]">{readableValue(v)}{k === "notes" && <span className="block t-metadata text-[var(--text-muted)]">Stored for reference. Not applied to the event when you approve.</span>}</dd></div>))}
      </dl>
      <label className="flex flex-col t-metadata">Review note<input value={note} onChange={(e) => setNote(e.target.value)} className={inputClass} placeholder="What you checked, or why you are rejecting" /></label>
      {err && <ErrorNote>{err}</ErrorNote>}
      <div className="flex flex-wrap gap-2">
        <Button loading={busy === "approved"} disabled={busy !== null} onClick={() => decide("approved")}>Approve</Button>
        <Button variant="secondary" loading={busy === "rejected"} disabled={busy !== null} onClick={() => decide("rejected")}>Reject</Button>
      </div>
    </Card>
  );
}
