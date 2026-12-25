"use client";
import { useEffect, useState, useTransition } from "react";
import { WeekDots } from "@onebigtalk/ui";
import { ErrorNote } from "@/components/ui/ErrorNote";
import { pauseWeek, setWeekTarget } from "@/app/(app)/today/actions";

export function WeekControls({ completed, target, paused, message }: { completed: number; target: number; paused: boolean; message: string }) {
  const [pending, start] = useTransition();
  const [error, setError] = useState<string | null>(null);
  const [selected, setSelected] = useState(target);
  useEffect(() => { setSelected(target); }, [target]);
  const run = (fn: () => Promise<{ ok: boolean; message?: string }>, onError?: () => void) => {
    setError(null);
    start(async () => {
      const r = await fn();
      if (!r.ok) {
        onError?.();
        setError(r.message ?? "Could not change the week. Try again.");
      }
    });
  };
  return (
    <div className="flex flex-col gap-2" aria-busy={pending || undefined}>
      <WeekDots completed={completed} target={target} paused={paused}
        onPause={() => run(() => pauseWeek(true))}
        onResume={() => run(() => pauseWeek(false))} />
      <div className="flex flex-wrap items-center gap-3">
        <p className="t-compact text-[var(--text-secondary)]">{message}</p>
        <label className="t-metadata flex items-center gap-2 text-[var(--text-muted)]">Weekly goal
          <select className="h-9 rounded-[var(--radius)] border border-[var(--border)] bg-[var(--surface)] px-2 t-compact" value={selected}
            onChange={(e) => {
              const prev = selected;
              const n = Number(e.target.value);
              setSelected(n);
              run(() => setWeekTarget(n), () => setSelected(prev));
            }} aria-label="Weekly goal">
            {Array.from({ length: 14 }, (_, i) => i + 1).map((n) => <option key={n} value={n}>{n} a week</option>)}
          </select>
        </label>
      </div>
      {error && <ErrorNote>{error}</ErrorNote>}
    </div>
  );
}
