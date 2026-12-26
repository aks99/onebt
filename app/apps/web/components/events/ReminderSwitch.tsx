"use client";
import { useState, useTransition } from "react";
import { useRouter } from "next/navigation";
import { Card } from "@onebigtalk/ui";
import { setReminderEmails } from "@/app/(app)/find/events/actions";
import { ErrorNote } from "@/components/ui/ErrorNote";

// P2-H1: the switch for reminder emails. Watching an event ("Tell me when it opens") sends one email when the call
// opens, and only while this is on. The same switch covers deadline and re-apply reminders.
export function ReminderSwitch({ on, member = true }: { on: boolean; member?: boolean }) {
  const [value, setValue] = useState(on);
  const [error, setError] = useState<string | null>(null);
  const [pending, start] = useTransition();
  const router = useRouter();
  return (
    <Card id="reminder-emails" className="flex flex-col gap-1">
      <label className="flex items-start gap-3 t-compact">
        <input type="checkbox" className="mt-0.5 h-6 w-6 shrink-0" checked={value} disabled={pending} onChange={(e) => {
          const next = e.target.checked; setError(null); setValue(next);
          start(async () => { const r = await setReminderEmails(next); if (!r.ok) { setValue(!next); setError(r.message ?? "Could not change this."); } else router.refresh(); });
        }} />
        <span><span className="font-medium">Send me reminder emails</span><span className="block text-[var(--text-secondary)]">Application deadlines, re-apply dates, and one email when an event you are watching opens its call.</span></span>
      </label>
      <p role="status" className="t-metadata text-[var(--text-muted)]">{!member ? "Reminder emails are sent to members. This setting is kept for when you join." : value ? "Reminder emails are on." : "Reminder emails are off. Nothing will be emailed, including events you are watching."}</p>
      {error && <ErrorNote>{error}</ErrorNote>}
    </Card>
  );
}
