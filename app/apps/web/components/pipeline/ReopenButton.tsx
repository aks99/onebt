"use client";
import { useState, useTransition } from "react";
import { useRouter } from "next/navigation";
import { Button } from "@onebigtalk/ui";
import { reopenApplication } from "@/app/(app)/find/applications/actions";
import { ErrorNote } from "@/components/ui/ErrorNote";

// P2-M1: "Reopen" for an application that was parked and never sent. When the 5 draft places are full the action
// says so, in words that point at the Park control.
export function ReopenButton({ appId, name }: { appId: string; name: string }) {
  const [msg, setMsg] = useState<string | null>(null);
  const [pending, start] = useTransition();
  const router = useRouter();
  return (
    <div className="flex flex-col gap-2">
      <Button variant="secondary" loading={pending} onClick={() => start(async () => { setMsg(null); const r = await reopenApplication(appId); if (!r.ok) { setMsg(r.message ?? "Could not reopen it."); if (r.code === "MOVE_CONFLICT") router.refresh(); } else router.refresh(); })}>Reopen<span className="sr-only"> {name}</span></Button>
      {msg && <ErrorNote>{msg}</ErrorNote>}
    </div>
  );
}
