"use client";
import { useEffect } from "react";
import { leavesPage } from "@/lib/ui/leavesPage";

export const UNSAVED_QUESTION = "You have unsaved edits. Leave this page without saving them?";

// While there are unsaved edits:
//  * the browser asks before the tab is closed, reloaded or sent to another site;
//  * a click on any in-app link (rail, tabs, header, links in the page) asks first, and staying keeps the edits.
// The visible "Unsaved edits" note next to the Save button stays as the standing reminder.
export function useUnsavedWarning(dirty: boolean) {
  useEffect(() => {
    if (!dirty) return;
    const warn = (e: BeforeUnloadEvent) => { e.preventDefault(); e.returnValue = ""; };
    // Capture phase on the document: this runs before the router handles the click.
    const onClick = (e: MouseEvent) => {
      if (e.defaultPrevented || e.button !== 0 || e.metaKey || e.ctrlKey || e.shiftKey || e.altKey) return;
      const a = (e.target as Element | null)?.closest?.("a[href]") as HTMLAnchorElement | null;
      if (!a || !leavesPage({ href: a.href, target: a.target, download: a.hasAttribute("download") }, window.location.href)) return;
      if (window.confirm(UNSAVED_QUESTION)) {
        // Leaving was chosen: a full-page link must not be asked a second time by the browser.
        window.removeEventListener("beforeunload", warn);
        return;
      }
      e.preventDefault();
      e.stopPropagation();
    };
    window.addEventListener("beforeunload", warn);
    document.addEventListener("click", onClick, true);
    return () => { window.removeEventListener("beforeunload", warn); document.removeEventListener("click", onClick, true); };
  }, [dirty]);
}
