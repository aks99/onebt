"use client";
import { useEffect, useRef, type RefObject } from "react";

// Keyboard and screen reader behaviour for a full-screen dialog that is drawn in place of the page content
// (the practice timer). While it is open:
//  * focus moves into it, and Tab and Shift+Tab go round inside it instead of out to the page behind;
//  * everything outside it is inert, so it cannot be reached by keyboard, pointer or a screen reader's cursor;
//  * the page behind does not scroll.
// When it closes, focus goes to `returnFocus`: the control that opens it, as it is on screen after closing. The
// opener that was clicked is usually gone by then, because the dialog replaced the part of the page it was in, so
// remembering the element that had focus would return focus to nothing (Codex audit, finding 49).

const FOCUSABLE = 'a[href], button:not([disabled]), input:not([disabled]):not([type="hidden"]), select:not([disabled]), textarea:not([disabled]), [tabindex]:not([tabindex="-1"])';

export function focusableIn(root: HTMLElement): HTMLElement[] {
  return Array.from(root.querySelectorAll<HTMLElement>(FOCUSABLE)).filter((el) => !el.hasAttribute("inert") && el.getAttribute("aria-hidden") !== "true");
}

/** Makes everything outside `node` inert. Returns the undo, which leaves alone what was inert already. */
export function makeOutsideInert(node: HTMLElement): () => void {
  const changed: Element[] = [];
  let el: Element = node;
  while (el.parentElement && el !== document.body) {
    for (const sibling of Array.from(el.parentElement.children)) {
      if (sibling === el || sibling.hasAttribute("inert")) continue;
      sibling.setAttribute("inert", "");
      changed.push(sibling);
    }
    el = el.parentElement;
  }
  return () => { for (const c of changed) c.removeAttribute("inert"); };
}

export function useModalDialog(open: boolean, dialogRef: RefObject<HTMLElement | null>, returnFocus: RefObject<HTMLElement | null>): void {
  const wasOpen = useRef(false);
  useEffect(() => {
    const dialog = dialogRef.current;
    if (!open || !dialog) {
      // Closed: the page is back, so the opener exists again and takes focus.
      if (wasOpen.current) { wasOpen.current = false; returnFocus.current?.focus(); }
      return;
    }
    wasOpen.current = true;
    const overflow = document.body.style.overflow;
    document.body.style.overflow = "hidden";
    const undoInert = makeOutsideInert(dialog);
    const first = () => focusableIn(dialog)[0] ?? dialog;
    first().focus();
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key !== "Tab") return;
      const items = focusableIn(dialog);
      if (items.length === 0) { e.preventDefault(); dialog.focus(); return; }
      const start = items[0], end = items[items.length - 1], active = document.activeElement;
      if (!dialog.contains(active)) { e.preventDefault(); (e.shiftKey ? end : start).focus(); }
      else if (e.shiftKey && (active === start || active === dialog)) { e.preventDefault(); end.focus(); }
      else if (!e.shiftKey && active === end) { e.preventDefault(); start.focus(); }
    };
    // Focus that still lands outside (a browser shortcut, a script) is brought back.
    const onFocusIn = (e: FocusEvent) => { if (e.target instanceof Node && !dialog.contains(e.target)) first().focus(); };
    document.addEventListener("keydown", onKeyDown, true);
    document.addEventListener("focusin", onFocusIn);
    return () => {
      document.removeEventListener("keydown", onKeyDown, true);
      document.removeEventListener("focusin", onFocusIn);
      undoInert();
      document.body.style.overflow = overflow;
    };
  }, [open, dialogRef, returnFocus]);
}
