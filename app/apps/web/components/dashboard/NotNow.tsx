"use client";
import { useRef, useState } from "react";
import { useRouter } from "next/navigation";
import { Button } from "@onebigtalk/ui";
import { ErrorNote } from "@/components/ui/ErrorNote";
import { skipStep } from "@/lib/workspace/field-actions";
import type { StepKey } from "@/lib/workspace/types";

// The shell's next-step bar is hidden on Today and Journey, so an inserted step is put off from here. Same call and same
// wording as the bar. One press sends one request.
export interface NotNowTarget { talkId: string; step: StepKey }

export function NotNow({ talkId, step }: NotNowTarget) {
  const router = useRouter();
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const busyRef = useRef(false);
  async function press() {
    if (busyRef.current) return;
    busyRef.current = true; setBusy(true); setError(null);
    try {
      const r = await skipStep(talkId, step, true);
      if (r.ok) router.refresh(); else setError(r.message);
    } catch { setError("Could not save that. Try again."); }
    finally { busyRef.current = false; setBusy(false); }
  }
  return (
    <div className="flex flex-col gap-2">
      <Button type="button" variant="ghost" size="lg" onClick={press} loading={busy} loadingLabel="Saving" disabled={busy}>Not now</Button>
      {error && <ErrorNote>{error}</ErrorNote>}
    </div>
  );
}
