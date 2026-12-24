"use client";
import { useEffect, useRef } from "react";
import { keyToAction } from "@/lib/tour/state";
import type { TourState } from "@/lib/tour/types";

interface UseFocusTrapOptions {
  active: boolean;
  // False from the instant the tour starts closing. `active` follows one render later, and in that gap the trap
  // must already have let go: focus is handed back to the page before the dialog leaves it (finding 38).
  liveRef: React.RefObject<boolean>;
  state: TourState;
  cardRef: React.RefObject<HTMLDivElement | null>;
  scrollerRef: React.RefObject<HTMLDivElement | null>;
  primaryRef: React.RefObject<HTMLButtonElement | null>;
  onNext: () => void;
  onBack: () => void;
  onPrimary: () => void;
  onEscape: () => void;
}

function getFocusableControls(container: HTMLElement | null): HTMLElement[] {
  if (!container) return [];
  const candidates = Array.from(
    container.querySelectorAll<HTMLElement>(
      'button:not([disabled]), a[href], [tabindex]:not([tabindex="-1"])',
    ),
  );
  return candidates.filter((el) => {
    if (el.hidden || el.getAttribute("aria-hidden") === "true") return false;
    const view = el.ownerDocument?.defaultView;
    if (view && typeof view.getComputedStyle === "function") {
      const style = view.getComputedStyle(el);
      if (style.display === "none" || style.visibility === "hidden") return false;
    }
    return true;
  });
}

function overflowsY(el: HTMLElement | null): el is HTMLElement {
  return !!el && el.scrollHeight > el.clientHeight + 1;
}

// The part of the card a key scrolls: the text while it still has somewhere to go that way, then the card
// around it, which scrolls when the controls do not fit the visible viewport (finding 40).
function pickScroller(text: HTMLElement | null, card: HTMLElement | null, down: boolean): HTMLElement | null {
  const candidates = [text, card].filter(overflowsY);
  const free = candidates.find((el) =>
    down ? el.scrollTop + el.clientHeight < el.scrollHeight - 1 : el.scrollTop > 1,
  );
  return free ?? candidates[0] ?? null;
}

// Focus moves with preventScroll so the page behind the tour never jumps. The card is scrolled by hand instead,
// just far enough to show the control that took focus.
export function revealInCard(card: HTMLElement | null, el: HTMLElement | null | undefined): void {
  if (!card || !el || !card.contains(el)) return;
  const c = card.getBoundingClientRect();
  const r = el.getBoundingClientRect();
  if (r.top < c.top) card.scrollTop -= c.top - r.top + 8;
  else if (r.bottom > c.bottom) card.scrollTop += r.bottom - c.bottom + 8;
  if (r.left < c.left) card.scrollLeft -= c.left - r.left + 8;
  else if (r.right > c.right) card.scrollLeft += r.right - c.right + 8;
}

function scrollCardBy(text: HTMLElement | null, card: HTMLElement | null, by: "line-up" | "line-down" | "page-up" | "page-down" | "start" | "end"): void {
  const scroller = pickScroller(text, card, by === "line-down" || by === "page-down" || by === "end");
  if (!scroller) return;
  const page = Math.max(40, scroller.clientHeight - 24);
  switch (by) {
    case "line-up":
      scroller.scrollTop -= 40;
      break;
    case "line-down":
      scroller.scrollTop += 40;
      break;
    case "page-up":
      scroller.scrollTop -= page;
      break;
    case "page-down":
      scroller.scrollTop += page;
      break;
    case "start":
      scroller.scrollTop = 0;
      break;
    case "end":
      scroller.scrollTop = scroller.scrollHeight;
      break;
  }
}

export function useFocusTrap(opts: UseFocusTrapOptions): void {
  const optsRef = useRef(opts);
  optsRef.current = opts;

  useEffect(() => {
    if (!opts.active || typeof document === "undefined") return;

    const onKeyDown = (e: KeyboardEvent) => {
      const cur = optsRef.current;
      if (!cur.liveRef.current) return;
      const card = cur.cardRef.current ?? cur.scrollerRef.current?.closest<HTMLDivElement>(".obt-tour-card") ?? null;
      const activeEl = document.activeElement;
      const onControl =
        activeEl instanceof HTMLElement &&
        !!card &&
        card.contains(activeEl) &&
        (activeEl.tagName === "BUTTON" || activeEl.tagName === "A");
      const scroller = cur.scrollerRef.current;
      const cardScrollable = overflowsY(scroller) || overflowsY(card);

      const result = keyToAction(
        {
          key: e.key,
          altKey: e.altKey,
          ctrlKey: e.ctrlKey,
          metaKey: e.metaKey,
          shiftKey: e.shiftKey,
          repeat: e.repeat,
          onControl,
          cardScrollable,
        },
        cur.state,
      );

      if (result.do === "native") return;
      e.preventDefault();
      e.stopPropagation();

      switch (result.do) {
        case "close":
          cur.onEscape();
          break;
        case "next":
          cur.onNext();
          break;
        case "back":
          cur.onBack();
          break;
        case "primary":
          cur.onPrimary();
          break;
        case "scroll":
          scrollCardBy(scroller, card, result.by);
          break;
        case "trap": {
          const controls = getFocusableControls(card);
          if (controls.length === 0) {
            cur.primaryRef.current?.focus({ preventScroll: true });
            break;
          }
          if (controls.length === 1) {
            controls[0].focus({ preventScroll: true });
            revealInCard(card, controls[0]);
            break;
          }
          const idx = activeEl instanceof HTMLElement ? controls.indexOf(activeEl) : -1;
          const nextIdx =
            result.direction === "forward"
              ? idx === -1 || idx >= controls.length - 1
                ? 0
                : idx + 1
              : idx <= 0
                ? controls.length - 1
                : idx - 1;
          controls[nextIdx].focus({ preventScroll: true });
          revealInCard(card, controls[nextIdx]);
          break;
        }
        case "block":
          break;
      }
    };

    const onFocusIn = (e: FocusEvent) => {
      const cur = optsRef.current;
      // The tour is closing: focus is on its way back to the control the member came from. Leave it there.
      if (!cur.liveRef.current) return;
      const card = cur.cardRef.current ?? cur.scrollerRef.current?.closest<HTMLDivElement>(".obt-tour-card") ?? null;
      if (!card) return;
      const target = e.target;
      if (target instanceof Node && !card.contains(target)) {
        cur.primaryRef.current?.focus({ preventScroll: true });
      }
    };

    document.addEventListener("keydown", onKeyDown, true);
    document.addEventListener("focusin", onFocusIn, true);
    return () => {
      document.removeEventListener("keydown", onKeyDown, true);
      document.removeEventListener("focusin", onFocusIn, true);
    };
  }, [opts.active]);
}
