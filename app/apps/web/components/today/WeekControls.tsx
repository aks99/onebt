"use client";
import { useState, useTransition } from "react";
import { WeekDots } from "@onebigtalk/ui";
import { pauseWeek, setWeekTarget } from "@/app/(app)/today/actions";

export function WeekControls({ completed, target, paused, message }: { completed: number; target: number; paused: boolean; message: string }) {
  const [pending, start] = useTransition();
  const [error, setError] = useState<string | null>(null);
  const run = (fn: () => Promise<{ ok: boolean; message?: string }>) => { setError(null); start(async () => { const r = await fn(); if (!r.ok) setError(r.message ?? "Could not change the week. Try again."); }); };
  return (
    <div className="flex flex-col gap-2" aria-busy={pending || undefined}>
      <WeekDots completed={completed} target={target} paused={paused}
        onPause={() => run(() => pauseWeek(true))}
        onResume={() => run(() => pauseWeek(false))} />
      <div className="flex flex-wrap items-center gap-3">
        <p className="t-compact text-[var(--text-secondary)]">{message}</p>
        <label className="t-metadata flex items-center gap-2 text-[var(--text-muted)]">Target
          <select className="h-9 rounded-[var(--radius)] border border-[var(--border)] bg-[var(--surface)] px-2 t-compact" defaultValue={target}
            onChange={(e) => { const n = Number(e.target.value); run(() => setWeekTarget(n)); }} aria-label="Weekly target">
            {[1, 2, 3, 4, 5, 6, 7].map((n) => <option key={n} value={n}>{n} a week</option>)}
          </select>
        </label>
      </div>
      {error && <p role="alert" className="t-compact text-[var(--danger-text)]">{error}</p>}
    </div>
  );
}
