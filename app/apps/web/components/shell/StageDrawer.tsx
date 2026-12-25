"use client";
import { useEffect, useRef, type RefObject } from "react";
import { Wordmark } from "@/components/brand/Wordmark";
import { useModalDialog } from "@/components/ui/useModalDialog";
import { StageRail } from "./StageRail";
import type { WorkspaceView } from "@/lib/workspace/types";

// The phone's way to the stage list: a sheet from the left with the same content as the desktop rail. It closes on
// Escape, on Close, on a press on the dimmed page and (the caller does this) after a move to another screen. Focus goes
// back to the button that opened it. It has no data-tour marks and no ids of its own, so it never doubles the rail's.
// The backdrop is the parent of the panel, not its sibling: the dialog hook makes siblings inert, which would also
// switch off presses on a sibling backdrop.
export function StageDrawer({ open, onClose, view, path, returnFocus }: { open: boolean; onClose: () => void; view: WorkspaceView; path: string; returnFocus: RefObject<HTMLElement | null> }) {
  const panel = useRef<HTMLDivElement>(null);
  useModalDialog(open, panel, returnFocus);
  useEffect(() => {
    if (!open) return;
    const onKey = (e: KeyboardEvent) => { if (e.key === "Escape") { e.preventDefault(); onClose(); } };
    document.addEventListener("keydown", onKey);
    return () => document.removeEventListener("keydown", onKey);
  }, [open, onClose]);
  // From tablet width up the sheet is hidden and the rail takes over. A phone or tablet turned on its side with the sheet
  // open must not leave the page behind it switched off, so the sheet closes.
  useEffect(() => {
    if (!open || typeof window.matchMedia !== "function") return;
    const wide = window.matchMedia("(min-width: 768px)");
    const onChange = () => { if (wide.matches) onClose(); };
    wide.addEventListener?.("change", onChange);
    return () => wide.removeEventListener?.("change", onChange);
  }, [open, onClose]);
  if (!open) return null;
  return (
    <div data-stage-drawer onClick={(e) => { if (e.target === e.currentTarget) onClose(); }}
      className="fixed inset-0 z-50 bg-[color-mix(in_srgb,var(--scrim)_60%,transparent)] print:hidden md:hidden">
      <div ref={panel} role="dialog" aria-modal="true" aria-label="Your steps" tabIndex={-1}
        className="flex h-full w-[min(22rem,90vw)] flex-col gap-3 border-r border-[var(--border-subtle)] bg-[var(--surface)] p-3 text-[var(--text)]">
        <div className="flex shrink-0 items-center justify-between">
          <span className="t-title px-2"><Wordmark /></span>
          <button type="button" onClick={onClose} className="flex h-11 min-w-11 items-center justify-center rounded-[var(--radius)] border border-[var(--border-strong)] px-3 t-compact hover:bg-[var(--surface-2)]">Close</button>
        </div>
        <StageRail view={view} path={path} onNavigate={onClose} inDrawer />
      </div>
    </div>
  );
}
