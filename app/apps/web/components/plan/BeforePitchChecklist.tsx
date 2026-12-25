"use client";
import { useRef, useState } from "react";
import { Button } from "@onebigtalk/ui";
import { ErrorNote } from "@/components/ui/ErrorNote";
import { InlineConfirm } from "@/components/ui/InlineConfirm";
import { useServerState } from "@/components/ui/useServerState";
import { resetPitchCheck, savePitchCheck } from "@/app/(app)/journey/plan/actions";
import { BEFORE_PITCH_ITEMS } from "@/lib/workspace/plan";
import { GENERIC_ERROR } from "@/lib/ui/copy";

// "Before your next pitch": eight ticks that are saved. Each tick is sent on its own, one request at a time for each
// box, and the server merges it with the saved row, so quick ticks of several boxes all stay.

type Ticks = Record<string, boolean>;
const TOTAL = BEFORE_PITCH_ITEMS.length;

export function BeforePitchChecklist({ talkId, state }: { talkId: string; state: { ticks: Ticks; runs: number } | null }) {
  const [pending, setPending] = useState(0);
  const [saved, setSaved] = useServerState<{ ticks: Ticks; runs: number }>(state ?? { ticks: {}, runs: 0 }, null, { dirty: pending > 0 });
  const [error, setError] = useState<string | null>(null);
  const [confirm, setConfirm] = useState(false);
  const [resetting, setResetting] = useState(false);
  const chain = useRef(new Map<string, Promise<void>>());
  const wanted = useRef(new Map<string, number>());   // the newest press of each box, so an old failure does not undo a newer press

  // A server value that arrives while a tick is on its way must not undo that tick.
  const { ticks, runs } = saved;
  const count = BEFORE_PITCH_ITEMS.filter((i) => ticks[i.id]).length;

  function tick(id: string, done: boolean) {
    const n = (wanted.current.get(id) ?? 0) + 1;
    wanted.current.set(id, n);
    setError(null);
    setSaved((s) => ({ ...s, ticks: { ...s.ticks, [id]: done } }));
    setPending((p) => p + 1);
    const run = async () => {
      let ok = false, message = GENERIC_ERROR;
      try { const r = await savePitchCheck(talkId, id, done); ok = r.ok; if (!r.ok) message = r.message; } catch { ok = false; }
      if (!ok && wanted.current.get(id) === n) { setSaved((s) => ({ ...s, ticks: { ...s.ticks, [id]: !done } })); setError(message); }
      setPending((p) => Math.max(0, p - 1));
    };
    chain.current.set(id, (chain.current.get(id) ?? Promise.resolve()).then(run));
  }

  async function startFresh() {
    if (resetting) return;
    setResetting(true); setError(null);
    await Promise.all([...chain.current.values()]);   // ticks still on their way land first
    let r: Awaited<ReturnType<typeof resetPitchCheck>>;
    try { r = await resetPitchCheck(talkId); } catch { r = { ok: false, code: "TRY_AGAIN", message: GENERIC_ERROR }; }
    setResetting(false); setConfirm(false);
    if (!r.ok) { setError(r.message); return; }
    setSaved({ ticks: {}, runs: r.data?.runs ?? runs + 1 });
  }

  return (
    <section id="before-your-next-pitch" aria-labelledby="before-pitch-h" className="flex scroll-mt-24 flex-col gap-3 rounded-[var(--radius-card)] border border-[var(--border)] bg-[var(--surface)] p-4 sm:p-6">
      <h2 id="before-pitch-h" className="t-section">Before your next pitch</h2>
      <p className="t-compact text-[var(--text-secondary)]">Read each line against your pitch before you send it. Your ticks are saved.</p>
      {state === null ? (
        <ErrorNote>Your ticks could not be read just now. Reload the page to try again.</ErrorNote>
      ) : (
        <>
          <ul className="flex flex-col">
            {BEFORE_PITCH_ITEMS.map((i) => (
              <li key={i.id}>
                <label className="flex min-h-11 cursor-pointer items-start gap-3 py-2">
                  <input type="checkbox" checked={!!ticks[i.id]} onChange={(e) => tick(i.id, e.target.checked)} className="mt-0.5 h-6 w-6 shrink-0" />
                  <span className="t-body min-w-0 [overflow-wrap:anywhere]">{i.text}</span>
                </label>
              </li>
            ))}
          </ul>
          <p role="status" className="t-compact tabular">{count} of {TOTAL} ticked{count === TOTAL ? ". This one is ready." : ""}</p>
          {error && <ErrorNote>{error}</ErrorNote>}
          <p className="t-compact text-[var(--text-secondary)]">{runs === 0 ? "You have not finished a check before." : `You have finished ${runs} ${runs === 1 ? "check" : "checks"} before.`}</p>
          {confirm ? (
            <InlineConfirm question="Clear every tick and start a fresh check? The count of earlier checks goes up by one." yes="Clear and start fresh" no="Keep my ticks" busy={resetting} onYes={startFresh} onNo={() => setConfirm(false)} />
          ) : (
            <div>
              <Button size="lg" variant="secondary" loading={resetting} disabled={pending > 0} onClick={() => (count > 0 ? setConfirm(true) : void startFresh())}>Start a fresh check</Button>
            </div>
          )}
        </>
      )}
    </section>
  );
}
