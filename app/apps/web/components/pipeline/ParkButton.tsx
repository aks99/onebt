"use client";
import { useState, useTransition } from "react";
import { useRouter } from "next/navigation";
import { Button } from "@onebigtalk/ui";
import { archiveApplication } from "@/app/(app)/find/applications/actions";
import { ErrorNote } from "@/components/ui/ErrorNote";
import { InlineConfirm } from "@/components/ui/InlineConfirm";

// "Park this application" in the list view. The notices about the five draft places tell the member to press it, so the
// list needs the same control the board and the detail page have. It asks first, like they do.
export function ParkButton({ appId, name }: { appId: string; name: string }) {
  const [asking, setAsking] = useState(false);
  const [msg, setMsg] = useState<string | null>(null);
  const [pending, start] = useTransition();
  const router = useRouter();
  const park = () => start(async () => { setMsg(null); const r = await archiveApplication(appId); setAsking(false); if (!r.ok) { setMsg(r.message ?? "Could not park it."); if (r.code === "MOVE_CONFLICT") router.refresh(); } else router.refresh(); });
  return (
    <div className="flex flex-col gap-2">
      <Button size="sm" variant="ghost" aria-expanded={asking} onClick={() => setAsking((v) => !v)}>Park this application<span className="sr-only">: {name}</span></Button>
      {asking && <InlineConfirm question={`Park ${name}? It leaves your drafts and frees a place. You can reopen it later.`} yes="Yes, park it" no="Not now" busy={pending} onYes={park} onNo={() => setAsking(false)} />}
      {msg && <ErrorNote>{msg}</ErrorNote>}
    </div>
  );
}
