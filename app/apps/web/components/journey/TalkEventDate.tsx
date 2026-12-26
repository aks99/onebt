"use client";
import { useState, useTransition } from "react";
import { useRouter } from "next/navigation";
import { Button, Card } from "@onebigtalk/ui";
import { setTalkEventDate } from "@/app/(app)/journey/actions";
import { SaveStatus, type SaveState } from "@/components/ui/SaveStatus";
import { ErrorNote } from "@/components/ui/ErrorNote";

// P2-M3: the one place a member whose talk has an event (but no application to edit) sets the date of the talk.
// Step 6, the countdown on Today and the "add your link" prompt all read this date.
export function TalkEventDate({ talkId, date }: { talkId: string; date: string | null }) {
  const [value, setValue] = useState(date ?? "");
  const [saved, setSaved] = useState(date ?? "");
  const [state, setState] = useState<SaveState>("idle");
  const [error, setError] = useState<string | null>(null);
  const [pending, start] = useTransition();
  const router = useRouter();
  const dirty = value !== saved;
  const save = () => start(async () => {
    setError(null); setState("saving");
    const r = await setTalkEventDate(talkId, value || null);
    if (!r.ok) { setState("error"); setError(r.message ?? "Could not save the date."); return; }
    setSaved(value); setState("saved"); router.refresh();
  });
  return (
    <Card className="flex flex-col gap-2" data-panel="talk-date">
      <h2 className="t-section">Date of your talk</h2>
      <p className="t-compact text-[var(--text-secondary)]">Step 6, the countdown on Today and the reminder to add your link all follow this date. Change it if the organizer moves it.</p>
      <label className="flex flex-col gap-1 t-compact">Date of your talk
        <input type="date" value={value} onChange={(e) => { setValue(e.target.value); setState("idle"); }} className="h-11 w-full max-w-xs rounded-[var(--radius)] border border-[var(--input)] bg-[var(--surface)] px-3 t-body" />
      </label>
      {error && <ErrorNote>{error}</ErrorNote>}
      <div className="flex flex-wrap items-center gap-3">
        <Button size="sm" variant="secondary" disabled={!dirty} loading={pending} onClick={save}>Save the date</Button>
        <SaveStatus state={state} />
      </div>
    </Card>
  );
}
