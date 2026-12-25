"use client";
import { useState } from "react";
import { Button } from "@onebigtalk/ui";
import { ErrorNote } from "@/components/ui/ErrorNote";
import { inputClass, taClass } from "@/components/amplify/shared";

// Decision 6A: public claim / update form. No account. Posts to the public claim API; a curator verifies the domain email.
const STATUSES = [["", "No change"], ["open", "Open"], ["announced", "Announced"], ["rolling", "Rolling"], ["closed", "Closed"], ["nomination", "Nomination only"], ["invitation_only", "Invitation only"]] as const;
const SUPPORT = "support@globalbookpublishing.com";

const CLAIM_ERROR_MESSAGES: Record<string, string> = {
  DUPLICATE_PENDING_CLAIM: "A pending update request from this email already exists for this event. A curator will review it shortly.",
  RATE_LIMITED: "Too many requests. Please try again later.",
  INVALID_ID: "This event link is not valid.",
  NOT_FOUND: "This event could not be found or is no longer open for updates.",
  INVALID: "Please check your details and try again. Use a valid email and an http or https application URL.",
  LOAD_FAILED: "We couldn't check existing requests right now. Please try again shortly.",
  CREATE_FAILED: "We couldn't save your request right now. Please try again shortly.",
};

export function OrganizerClaimForm({ eventId, eventName }: { eventId: string; eventName: string }) {
  const [v, setV] = useState({ claimant_name: "", claimant_email: "", role: "", call_status: "", application_deadline: "", application_form_url: "", public_contact_email: "", notes: "" });
  const [busy, setBusy] = useState(false); const [err, setErr] = useState<string | null>(null); const [sent, setSent] = useState(false);
  const set = (k: keyof typeof v) => (e: React.ChangeEvent<HTMLInputElement | HTMLTextAreaElement | HTMLSelectElement>) => setV((x) => ({ ...x, [k]: e.target.value }));

  const submit = async (e: React.FormEvent) => {
    e.preventDefault(); setErr(null);
    const updates = Object.fromEntries(Object.entries({ call_status: v.call_status, application_deadline: v.application_deadline, application_url: v.application_form_url.trim(), public_contact_email: v.public_contact_email.trim(), notes: v.notes.trim() }).filter(([, x]) => x));
    if (!v.claimant_name.trim() || !v.claimant_email.trim() || !v.role.trim()) { setErr("Please add your name, your official organization email and your role."); return; }
    if (Object.keys(updates).length === 0) { setErr("Add at least one update you would like us to make."); return; }
    setBusy(true);
    try {
      const r = await fetch(`/api/public/events/${eventId}/claim`, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ claimant_name: v.claimant_name.trim(), claimant_email: v.claimant_email.trim(), claimant_role: v.role.trim(), proposed_updates: updates }) });
      if (!r.ok) {
        const j = await r.json().catch(() => ({}));
        const code = typeof j?.error === "string" ? j.error : "";
        setErr(j?.message ?? CLAIM_ERROR_MESSAGES[code] ?? (r.status === 429 ? CLAIM_ERROR_MESSAGES.RATE_LIMITED : "We couldn't send that. Please check the form and try again."));
      }
      else setSent(true);
    } catch { setErr("We couldn't reach the server. Please try again."); } finally { setBusy(false); }
  };

  if (sent) return <p role="status" className="t-body">Thank you. A curator will verify your official domain email before anything is published. We'll only use your details to check this claim.</p>;
  return (
    <form onSubmit={submit} className="flex flex-col gap-3" aria-label={`Suggest an update for ${eventName}`}>
      <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
        <label className="flex flex-col t-metadata">Your name<input required value={v.claimant_name} onChange={set("claimant_name")} className={inputClass} autoComplete="name" /></label>
        <label className="flex flex-col t-metadata">Official organization email<input required type="email" value={v.claimant_email} onChange={set("claimant_email")} className={inputClass} autoComplete="email" placeholder="you@your-event-domain.org" /></label>
        <label className="flex flex-col t-metadata sm:col-span-2">Your role<input required value={v.role} onChange={set("role")} className={inputClass} placeholder="e.g. Licensee, Lead organizer, Curator" /></label>
      </div>
      <fieldset className="flex flex-col gap-3"><legend className="t-label text-[var(--text-muted)]">Proposed updates</legend>
        <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
          <label className="flex flex-col t-metadata">Speaker call status
            <select value={v.call_status} onChange={set("call_status")} className={inputClass}>{STATUSES.map(([k, l]) => <option key={k} value={k}>{l}</option>)}</select></label>
          <label className="flex flex-col t-metadata">Application deadline<input type="date" value={v.application_deadline} onChange={set("application_deadline")} className={inputClass} /></label>
          <label className="flex flex-col t-metadata sm:col-span-2">Application form URL<input type="url" value={v.application_form_url} onChange={set("application_form_url")} className={inputClass} placeholder="https://" /></label>
          <label className="flex flex-col t-metadata sm:col-span-2">Public contact email<input type="email" value={v.public_contact_email} onChange={set("public_contact_email")} className={inputClass} /></label>
          <label className="flex flex-col t-metadata sm:col-span-2">Notes<textarea value={v.notes} onChange={set("notes")} rows={4} className={taClass} placeholder="Anything else speakers should know" /></label>
        </div>
      </fieldset>
      {err && <ErrorNote>{err}</ErrorNote>}
      <div><Button type="submit" loading={busy}>Send for verification</Button></div>
      <p className="t-metadata text-[var(--text-muted)]">No account required. A curator verifies your official domain email before publishing updates. To remove organizer contact details, email {SUPPORT}.</p>
    </form>
  );
}
