"use client";
import { useCallback, useEffect, useRef, useState } from "react";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { Button } from "@onebigtalk/ui";
import { ErrorNote } from "@/components/ui/ErrorNote";
import { skipStep } from "@/lib/workspace/field-actions";
import { stepByKey, stepForPath } from "@/lib/workspace/steps";
import type { WorkspaceView } from "@/lib/workspace/types";
import { StageDrawer } from "./StageDrawer";

// The one line that says what to do next, under the header on every step screen. It comes from the same view as the
// rail, so the two cannot differ. It is not shown where the screen already opens with the same action (Today, Journey)
// or where it would be noise (staff screens, account, reviews, the printable sheets).

const NO_BAR = ["/today", "/journey"];                                     // exactly these two
const NO_BAR_UNDER = ["/admin", "/curate", "/me", "/reviews", "/deliver/print"];
const NO_ROW_UNDER = ["/admin", "/curate", "/deliver/print"];             // no "Steps" row on these either

const clean = (p: string) => p.split(/[?#]/)[0].replace(/\/+$/, "") || "/";
const under = (p: string, roots: string[]) => roots.some((r) => p === r || p.startsWith(r + "/"));
export const barHiddenOn = (path: string) => { const p = clean(path); return NO_BAR.includes(p) || under(p, NO_BAR_UNDER); };

const stepsButton = "flex h-11 shrink-0 items-center rounded-[var(--radius)] border border-[var(--border-strong)] px-4 t-compact font-medium hover:bg-[var(--surface-2)] md:hidden";

export function NextStepBar({ view, path }: { view: WorkspaceView; path: string }) {
  const router = useRouter();
  const [open, setOpen] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const opener = useRef<HTMLButtonElement>(null);
  const busyRef = useRef(false);
  const close = useCallback(() => setOpen(false), []);
  // A move to another screen closes the sheet.
  const lastPath = useRef(path);
  useEffect(() => { if (lastPath.current !== path) { lastPath.current = path; setOpen(false); setError(null); } }, [path]);

  const hidden = barHiddenOn(path);
  const drawer = <StageDrawer open={open} onClose={close} view={view} path={path} returnFocus={opener} />;
  const stepsToggle = <button ref={opener} type="button" onClick={() => setOpen(true)} aria-haspopup="dialog" aria-expanded={open} className={stepsButton}>Steps</button>;

  if (hidden) {
    // A phone has no rail, so the screens without the bar keep a small row that opens the same list.
    if (under(clean(path), NO_ROW_UNDER)) return null;
    return (
      <>
        <div data-steps-row className="flex justify-end px-4 pt-2 print:hidden md:hidden">{stepsToggle}</div>
        {drawer}
      </>
    );
  }

  const next = view.next;
  const here = stepForPath(path);
  const isHere = !!next?.step && here?.key === next.step;

  async function notNow() {
    if (!next?.step || busyRef.current) return;
    busyRef.current = true; setBusy(true); setError(null);
    try {
      const r = await skipStep(view.talkId, next.step, true);
      if (r.ok) router.refresh(); else setError(r.message);
    } catch { setError("Could not save that. Try again."); }
    finally { busyRef.current = false; setBusy(false); }
  }

  const primary = "inline-flex h-11 shrink-0 items-center gap-2 rounded-[var(--radius)] bg-[var(--primary)] px-5 font-medium text-[var(--primary-foreground)]";
  return (
    <>
      <nav aria-label="Your next step" data-next-bar
        className="z-20 border-b border-[var(--border-subtle)] bg-[var(--surface)] print:hidden sm:sticky sm:top-14 md:pl-[var(--rail)]">
        <div className="flex flex-wrap items-center gap-x-4 gap-y-2 px-4 py-2">
          {next ? (
            <>
              <p className="t-label shrink-0 text-[var(--accent-text)]">{isHere ? "THIS STEP" : "NEXT STEP"} · {next.position} OF {view.total}</p>
              <p className="t-compact min-w-0 flex-1 basis-48 font-medium">{next.title}</p>
              {!isHere && <Link href={next.href} className={primary}>{next.step ? `Open ${next.label}` : "Start this step"}<span aria-hidden>→</span></Link>}
              {next.skippable && next.step && <Button type="button" variant="ghost" onClick={notNow} loading={busy} loadingLabel="Saving" disabled={busy}>Not now</Button>}
            </>
          ) : (
            <>
              <p className="t-label shrink-0 text-[var(--accent-text)]">ALL {view.total} DONE</p>
              <p className="t-compact min-w-0 flex-1 basis-48 font-medium">Every step is complete.</p>
              <Link href={stepByKey("whats_new").href} className={primary}>What&apos;s new<span aria-hidden>→</span></Link>
            </>
          )}
          {stepsToggle}
        </div>
        {error && <div className="px-4 pb-2"><ErrorNote>{error}</ErrorNote></div>}
      </nav>
      {drawer}
    </>
  );
}
