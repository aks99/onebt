"use client";
import { useEffect } from "react";

// While there are unsaved edits, the browser asks before the tab is closed, reloaded or sent to another site.
// In-app links are covered by the visible "Unsaved edits" note next to the Save button.
export function useUnsavedWarning(dirty: boolean) {
  useEffect(() => {
    if (!dirty) return;
    const warn = (e: BeforeUnloadEvent) => { e.preventDefault(); e.returnValue = ""; };
    window.addEventListener("beforeunload", warn);
    return () => window.removeEventListener("beforeunload", warn);
  }, [dirty]);
}
