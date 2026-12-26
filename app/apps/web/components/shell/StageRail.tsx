"use client";
import { useEffect, useId, useRef } from "react";
import Link from "next/link";
import { cx } from "@onebigtalk/ui";
import { ProgressBar } from "@/components/workspace/ProgressBar";
import { stepByKey, stepForPath } from "@/lib/workspace/steps";
import type { StepView, WorkspaceView } from "@/lib/workspace/types";

// The five stages and their steps, as one list. The same markup fills the desktop rail and the phone drawer. The rail
// is a fixed column and the list is about 1000px tall, so the list scrolls inside it (wordmark above, account links
// below stay reachable) and the open row is brought into view inside that box, never by moving the page.

const RAIL_ACTIVE = "bg-[var(--accent-soft)] font-medium shadow-[inset_3px_0_0_var(--accent-outline)]";

// Your journey and What's new are places to go, not work to finish: they carry no state.
const counted = (s: StepView) => stepByKey(s.key).counted;
const stateText = (s: StepView) => (s.auto ? "Not needed for your path" : s.state === "done" ? "done" : s.state === "partial" ? `${markPercent(s)}% done` : "not started");
const markPercent = (s: StepView) => Math.max(1, Math.min(99, Math.round(s.percent)));

/** The accessible name of a row: code, label, state, then the extras. Exported so the tests read the same words. */
export function rowName(s: StepView, memberAccess: boolean): string {
  const parts = [`${s.code} ${s.label}`, ...(counted(s) ? [stateText(s)] : [])];
  if (s.isNext) parts.push("next step");
  if (s.badge) parts.push(`${s.badge} new`);
  if (s.membersOnly && !memberAccess) parts.push("Members");
  return parts.join(", ");
}

function Mark({ s }: { s: StepView }) {
  if (s.state === "done" || s.auto) return <span aria-hidden className="grid h-5 w-5 shrink-0 place-items-center rounded-full bg-[var(--success-text)] t-metadata text-[var(--bg)]">✓</span>;
  if (s.state === "partial") return <span aria-hidden className="t-metadata tabular shrink-0 text-[var(--text-secondary)]">{markPercent(s)}%</span>;
  return <span aria-hidden className="h-5 w-5 shrink-0 rounded-full border-2 border-[var(--border-strong)]" />;
}

export function StageRail({ view, path, onNavigate, inDrawer = false }: { view: WorkspaceView; path: string; onNavigate?: () => void; inDrawer?: boolean }) {
  const current = stepForPath(path)?.key ?? null;
  const scroller = useRef<HTMLDivElement>(null);
  const uid = useId();
  // Only the box that holds the list is moved. scrollIntoView would also scroll the page.
  useEffect(() => {
    const box = scroller.current;
    const row = box?.querySelector<HTMLElement>('[aria-current="page"]');
    if (!box || !row || box.scrollHeight <= box.clientHeight) return;
    const want = Math.max(0, row.offsetTop - (box.clientHeight - row.offsetHeight) / 2);
    if (typeof box.scrollTo === "function") box.scrollTo({ top: want });
    else box.scrollTop = want;
  }, [path]);
  return (
    <div className="flex min-h-0 flex-1 flex-col gap-3">
      <div className="flex shrink-0 flex-col gap-3 px-1">
        <Link href="/today" onClick={onNavigate} aria-current={path === "/today" ? "page" : undefined}
          className={cx("flex h-11 items-center rounded-[var(--radius)] px-3 t-body", path === "/today" ? RAIL_ACTIVE : "hover:bg-[var(--surface-2)]")}>Home</Link>
        <ProgressBar percent={view.percent} done={view.done} total={view.total} />
      </div>
      <div ref={scroller} data-stage-scroll data-tour={inDrawer ? undefined : "pillars"}
        className="relative min-h-0 flex-1 overflow-y-auto overscroll-contain pr-1">
        {view.stages.map((stage) => {
          const headId = `${uid}-s${stage.number}`;
          return (
            <section key={stage.key} aria-labelledby={headId} className="mb-3">
              <div id={headId} role="heading" aria-level={2} className="flex items-center justify-between px-3 pb-1 pt-2 t-label text-[var(--text-secondary)]">
                <span>{stage.number}. {stage.label}</span>
                <span className="tabular">{stage.percent}%</span>
              </div>
              <ol>
                {stage.steps.map((s) => {
                  const active = current === s.key;
                  return (
                    <li key={s.key}>
                      <Link href={s.href} onClick={onNavigate} data-step={s.key} data-tour={!inDrawer && s.key === "journey" ? "journey" : undefined}
                        aria-current={active ? "page" : undefined} aria-label={rowName(s, view.memberAccess)}
                        className={cx("flex min-h-11 items-center gap-2 rounded-[var(--radius)] px-3 py-1 t-compact", active ? RAIL_ACTIVE : "hover:bg-[var(--surface-2)]")}>
                        <span aria-hidden className="t-metadata tabular w-6 shrink-0 text-[var(--text-muted)]">{s.code}</span>
                        <span aria-hidden className="flex min-w-0 flex-1 flex-col">
                          <span className="min-w-0">{s.label}</span>
                          {((s.membersOnly && !view.memberAccess) || s.isNext) && (
                            <span className="flex gap-2 t-metadata">
                              {s.isNext && <span className="text-[var(--accent-text)]">Next</span>}
                              {s.membersOnly && !view.memberAccess && <span className="text-[var(--text-muted)]">Members</span>}
                            </span>
                          )}
                        </span>
                        {s.badge ? <span aria-hidden className="t-metadata tabular shrink-0 rounded-full bg-[var(--surface-2)] px-2 text-[var(--text-secondary)]">{s.badge}</span> : null}
                        {counted(s) && <Mark s={s} />}
                      </Link>
                    </li>
                  );
                })}
              </ol>
            </section>
          );
        })}
      </div>
    </div>
  );
}
