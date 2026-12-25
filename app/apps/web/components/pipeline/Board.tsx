"use client";
import Link from "next/link";
import { useState, useTransition } from "react";
import { unstable_rethrow, useRouter } from "next/navigation";
import { Button, Card, daysLeftText, usDateShort, type PipelineStatus } from "@onebigtalk/ui";
import { ErrorNote } from "@/components/ui/ErrorNote";
import { InlineConfirm } from "@/components/ui/InlineConfirm";
import { GENERIC_ERROR } from "@/lib/ui/copy";
import { BOARD_MOVES, PARKABLE_STATUSES } from "@/lib/pipeline/rules";
import { archiveApplication, moveStatus, reopenApplication } from "@/app/(app)/find/applications/actions";

export interface BoardCard { id: string; status: PipelineStatus; name: string; city: string | null; deadline: string | null; appliedAt: string | null; followUpAt: string | null; followUpSent: boolean; outcomeAt: string | null; eventDate: string | null; readinessLevel: number | null; readinessPassed: boolean; counts: boolean; stale: boolean; expired: boolean; parked?: boolean; outcomeDone?: boolean; eventId?: string | null }

const COLUMNS: { key: PipelineStatus; label: string }[] = [
  { key: "planned", label: "Planned" }, { key: "researching", label: "Researching" }, { key: "drafting", label: "Drafting" }, { key: "ready", label: "Ready" },
  { key: "applied", label: "Applied" }, { key: "follow_up_due", label: "Follow-up" }, { key: "interview", label: "Interview" }, { key: "accepted", label: "Accepted" }, { key: "declined", label: "Declined" },
  // P2-M1: nothing may vanish from the board. Parked and withdrawn applications sit together; Reapply holds the ones set for next cycle.
  { key: "withdrawn", label: "Withdrawn" }, { key: "reapply", label: "Reapply" },
];

// Kanban with move buttons (keyboard-friendly; no drag needed). On phones the columns become stacked groups.
export function Board({ cards }: { cards: BoardCard[] }) {
  const [msg, setMsg] = useState<string | null>(null);
  const [confirm, setConfirm] = useState<{ id: string; to: PipelineStatus; text: string } | null>(null);
  // Which card's "I submitted the organizer form" box is ticked while its question is open.
  const [ticked, setTicked] = useState<string | null>(null);
  // Park asks first, in line. After a board decision the card says the details are still to add (P2-L5).
  const [parking, setParking] = useState<string | null>(null);
  const [decided, setDecided] = useState<{ id: string; to: PipelineStatus } | null>(null);
  const [pending, start] = useTransition();
  const router = useRouter();
  const days = (iso: string) => Math.ceil((new Date(iso + "T00:00:00Z").getTime() - Date.now()) / 86400000);
  const fmt = (iso: string) => usDateShort(iso);
  function move(id: string, to: PipelineStatus, confirmed = false) {
    setMsg(null);
    // A new move closes any open question, so a box is never ticked without its question, or asked about while unticked.
    if (!confirmed) { setConfirm(null); if (to !== "applied") setTicked(null); }
    // One tap must not log a decision by accident: these moves cannot be taken back from the board.
    if (!confirmed && (to === "interview" || to === "accepted" || to === "declined")) {
      const name = cards.find((k) => k.id === id)?.name ?? "this application";
      setConfirm({ id, to, text: to === "interview" ? `Move ${name} to Interview? It cannot be moved back from the board.` : `Mark ${name} as ${to}? It cannot be moved back from the board.` });
      return;
    }
    const d = new Date(); const appliedAt = `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-${String(d.getDate()).padStart(2, "0")}`;
    start(async () => {
      const r = await moveStatus(id, to, { confirmed, appliedAt })
        .catch((e: unknown) => { unstable_rethrow(e); return { ok: false as const, code: "MOVE_FAILED", message: GENERIC_ERROR }; });
      if (!r.ok) { setMsg(r.message); setTicked(null); if (to === "applied" || r.code === "MOVE_CONFLICT") setConfirm(null); if (r.code === "MOVE_CONFLICT") router.refresh(); }
      else if (r.data?.confirm) setConfirm({ id, to, text: r.data.confirm });
      else { setConfirm(null); if (to === "accepted" || to === "declined") setDecided({ id, to }); router.refresh(); }
    });
  }
  function park(id: string) {
    setMsg(null); setConfirm(null); setTicked(null);
    start(async () => { const r = await archiveApplication(id); if (!r.ok) { setMsg(r.message ?? "Could not park it."); if (r.code === "MOVE_CONFLICT") router.refresh(); } setParking(null); if (r.ok) router.refresh(); });
  }
  function reopen(id: string) {
    setMsg(null);
    start(async () => { const r = await reopenApplication(id); if (!r.ok) { setMsg(r.message ?? "Could not reopen it."); if (r.code === "MOVE_CONFLICT") router.refresh(); } else router.refresh(); });
  }
  const visible = COLUMNS.filter((c) => cards.some((k) => k.status === c.key) || ["planned", "drafting", "applied"].includes(c.key));
  return (
    <div className="flex flex-col gap-3" aria-busy={pending || undefined}>
      {msg && <ErrorNote>{msg}</ErrorNote>}
      <div className="flex flex-col gap-4 md:grid md:auto-cols-[minmax(220px,1fr)] md:grid-flow-col md:overflow-x-auto md:pb-2">
        {visible.map((col) => {
          const items = cards.filter((k) => k.status === col.key);
          return (
            <section key={col.key} aria-label={col.label} className="flex min-w-0 flex-col gap-2">
              <h2 className="t-label text-[var(--text-muted)]">{col.label.toUpperCase()} ({items.length})</h2>
              {items.length === 0 && <p className="t-metadata text-[var(--text-muted)]">Nothing here yet</p>}
              {items.map((k) => (
                <Card key={k.id} className="flex flex-col gap-1">
                  <Link href={`/find/applications/${k.id}`} className="t-body font-medium">{k.name}</Link>
                  {k.parked && <span className="t-metadata font-medium text-[var(--text-secondary)]">Parked: never sent</span>}
                  <div className="flex flex-wrap items-center gap-x-2 t-metadata text-[var(--text-secondary)]">
                    {k.city && <span>{k.city}</span>}
                    {k.expired && <span className="text-[var(--warning-text)]">event cancelled or past</span>}
                    {k.stale && <span className="text-[var(--warning-text)]">may be outdated</span>}
                    {k.deadline && ["planned", "researching", "drafting", "ready"].includes(k.status) && <span className="tabular">{days(k.deadline) >= 0 ? daysLeftText(days(k.deadline)) : "deadline passed"}</span>}
                    {k.readinessLevel != null && ["drafting", "ready"].includes(k.status) && <span className="tabular">Level {k.readinessLevel} of 4</span>}
                    {k.appliedAt && <span>applied {fmt(k.appliedAt)}</span>}
                    {k.followUpAt && k.status === "applied" && !k.followUpSent && <span>follow-up {fmt(k.followUpAt)}</span>}
                    {k.outcomeAt && <span>{fmt(k.outcomeAt)}</span>}
                    {k.counts && <span className="text-[var(--accent-text)]">counts toward your 100</span>}
                  </div>
                  <div className="flex flex-wrap gap-1">
                    {!k.parked && (BOARD_MOVES[k.status] ?? []).filter((to) => to !== "applied").map((to) => <Button key={to} size="sm" variant="ghost" onClick={() => move(k.id, to)}>{labelFor(to)}</Button>)}
                    {!k.parked && (BOARD_MOVES[k.status] ?? []).includes("applied") && (
                      <label className="flex min-h-11 w-full cursor-pointer items-center gap-2 t-compact">
                        <input type="checkbox" className="h-6 w-6 shrink-0" checked={ticked === k.id}
                          onChange={(e) => { if (pending) return; if (e.target.checked) { setTicked(k.id); move(k.id, "applied"); } else { setTicked(null); if (confirm?.id === k.id) setConfirm(null); } }} />
                        <span>I submitted the organizer form<span className="sr-only">: {k.name}</span></span>
                      </label>
                    )}
                    {k.parked && <Button size="sm" variant="secondary" loading={pending} onClick={() => reopen(k.id)}>Reopen<span className="sr-only"> {k.name}</span></Button>}
                    {!k.parked && PARKABLE_STATUSES.includes(k.status) && <Button size="sm" variant="ghost" aria-expanded={parking === k.id} onClick={() => setParking(parking === k.id ? null : k.id)}>Park this application<span className="sr-only">: {k.name}</span></Button>}
                  </div>
                  {parking === k.id && <InlineConfirm question={`Park ${k.name}? It leaves your drafts and frees a place. You can reopen it later.`} yes="Yes, park it" no="Not now" busy={pending} onYes={() => park(k.id)} onNo={() => setParking(null)} />}
                  {decided?.id === k.id && k.status === decided.to && !k.outcomeDone && (
                    <p role="status" className="t-compact">Marked as {decided.to}. <Link href={`/find/applications/${k.id}#outcome`} className="underline">Add the date, reason{decided.to === "accepted" ? " and event date" : ""}</Link>.</p>
                  )}
                  {confirm?.id === k.id && (
                    <div role="group" aria-label="Confirm" className="flex flex-wrap items-center gap-2 rounded-[var(--radius)] border border-[var(--border-strong)] bg-[var(--surface-2)] p-2 t-compact">
                      <span role="status">{confirm.text}</span><Button size="sm" loading={pending} onClick={() => move(confirm.id, confirm.to, true)}>Yes</Button><Button size="sm" variant="ghost" onClick={() => { setConfirm(null); setTicked(null); }}>Not yet</Button>
                    </div>
                  )}
                </Card>
              ))}
            </section>
          );
        })}
      </div>
    </div>
  );
}
function labelFor(s: PipelineStatus) { return ({ researching: "Move to Researching", drafting: "Move to Drafting", ready: "Move to Ready", interview: "Move to Interview", accepted: "Mark as accepted", declined: "Mark as declined" } as Record<string, string>)[s] ?? s; }
