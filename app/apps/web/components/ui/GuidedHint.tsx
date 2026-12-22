"use client";
import { createContext, useContext, useState } from "react";

// P8: Guided shows full hints; Expert tucks them behind a 44px toggle. Compliance reminders never collapse.
export type UiMode = "guided" | "expert";
const Ctx = createContext<UiMode>("guided");
export function UiModeProvider({ mode, children }: { mode: UiMode; children: React.ReactNode }) { return <Ctx.Provider value={mode}>{children}</Ctx.Provider>; }
export function useUiMode(): UiMode { return useContext(Ctx); }

export function GuidedHint({ title, compliance = false, children }: { title?: string; compliance?: boolean; children: React.ReactNode }) {
  const mode = useUiMode();
  const [open, setOpen] = useState(false);
  const visible = mode === "guided" || compliance || open;
  if (!visible) {
    return <button type="button" onClick={() => setOpen(true)} className="flex h-11 items-center self-start rounded-[var(--radius)] px-3 t-compact text-[var(--text-secondary)] underline-offset-2 hover:bg-[var(--surface-2)] hover:underline">Show guide</button>;
  }
  return (
    <aside role={compliance ? "note" : undefined} className="rounded-[var(--radius)] bg-[var(--surface-2)] p-3 t-compact text-[var(--text-secondary)]">
      {title && <p className="t-label mb-1 text-[var(--text-muted)]">{title}</p>}
      <div>{children}</div>
      {mode === "expert" && !compliance && <button type="button" onClick={() => setOpen(false)} className="mt-1 flex h-11 items-center underline">Hide guide</button>}
    </aside>
  );
}
