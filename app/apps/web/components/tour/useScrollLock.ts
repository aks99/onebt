"use client";
import { useCallback, useEffect, useRef } from "react";

// iOS-safe scroll lock (no touch-action, no overflow: hidden, no fixed body).
// Review #6: explicit programmatic-scroll handshake so useSpotlight's scrollBy never fights the guard.

export interface ScrollLockHandle {
  runProgrammaticScroll(delta: number): number;
  recordCurrentScroll(): void;
  getInitialScrollY(): number;
}

function canScrollInDirection(el: HTMLElement, deltaY: number): boolean {
  if (el.scrollHeight <= el.clientHeight + 1) return false;
  if (deltaY > 0) return el.scrollTop + el.clientHeight < el.scrollHeight - 1;
  if (deltaY < 0) return el.scrollTop > 1;
  return true;
}

function canScrollSideways(el: HTMLElement, deltaX: number): boolean {
  if (el.scrollWidth <= el.clientWidth + 1) return false;
  if (deltaX > 0) return el.scrollLeft + el.clientWidth < el.scrollWidth - 1;
  if (deltaX < 0) return el.scrollLeft > 1;
  return true;
}

// The parts of the tour card that may scroll under this pointer: the text, when the pointer is on it, and the
// card around it. The card scrolls when its controls do not fit the visible viewport (finding 40). Before, only
// the text could move, so a control pushed below the fold by pinch zoom could not be reached by touch at all.
export function tourScrollersFor(target: EventTarget | null, text: HTMLElement | null): HTMLElement[] {
  if (!text || !(target instanceof Node)) return [];
  const out: HTMLElement[] = [];
  if (text.contains(target)) out.push(text);
  const card = text.closest<HTMLElement>(".obt-tour-card");
  if (card && card.contains(target)) out.push(card);
  return out;
}

// Whether a move of (deltaX, deltaY) starting on target scrolls something inside the card. The larger axis decides.
export function tourCanScroll(target: EventTarget | null, text: HTMLElement | null, deltaX: number, deltaY: number): boolean {
  const sideways = Math.abs(deltaX) > Math.abs(deltaY);
  return tourScrollersFor(target, text).some((el) =>
    sideways ? canScrollSideways(el, deltaX) : canScrollInDirection(el, deltaY),
  );
}

export function useScrollLock(
  active: boolean,
  scrollerRef: React.RefObject<HTMLDivElement | null>,
): ScrollLockHandle {
  const initialYRef = useRef(0);
  const intendedYRef = useRef(0);
  const suppressGuardRef = useRef(false);
  const lastTouchRef = useRef<{ x: number; y: number } | null>(null);

  const recordCurrentScroll = useCallback(() => {
    if (typeof window === "undefined") return;
    const y = window.scrollY || 0;
    intendedYRef.current = y;
  }, []);

  const runProgrammaticScroll = useCallback((delta: number): number => {
    if (typeof window === "undefined") return 0;
    if (!Number.isFinite(delta) || Math.abs(delta) < 0.5) {
      const y = window.scrollY || 0;
      intendedYRef.current = y;
      return y;
    }
    suppressGuardRef.current = true;
    try {
      if (typeof window.scrollBy === "function") {
        window.scrollBy({ top: delta, behavior: "instant" as ScrollBehavior });
      }
      const clampedY = window.scrollY || 0;
      intendedYRef.current = clampedY;
      return clampedY;
    } finally {
      // Because intendedYRef is already updated to the clamped scrollY, releasing on the
      // next call stack prevents synchronous scroll events during scrollBy from snapping back.
      suppressGuardRef.current = false;
    }
  }, []);

  const getInitialScrollY = useCallback(() => initialYRef.current, []);

  useEffect(() => {
    if (!active || typeof window === "undefined" || typeof document === "undefined") return;
    const startY = window.scrollY || 0;
    initialYRef.current = startY;
    intendedYRef.current = startY;
    document.body.classList.add("touring");

    const onTouchStart = (e: TouchEvent) => {
      if (e.touches.length === 1) {
        lastTouchRef.current = { x: e.touches[0].clientX, y: e.touches[0].clientY };
      } else {
        lastTouchRef.current = null;
      }
    };

    const onTouchMove = (e: TouchEvent) => {
      // Allow multi-touch gestures (pinch zoom).
      if (e.touches.length >= 2) return;
      if (e.touches.length === 1) {
        const current = { x: e.touches[0].clientX, y: e.touches[0].clientY };
        const prev = lastTouchRef.current ?? current;
        lastTouchRef.current = current;
        // Finger moving up (prev.y > current.y) scrolls content down (+deltaY); the same holds sideways.
        if (tourCanScroll(e.target, scrollerRef.current, prev.x - current.x, prev.y - current.y)) return;
      }
      if (e.cancelable) e.preventDefault();
    };

    const onTouchEnd = () => {
      lastTouchRef.current = null;
    };

    const onWheel = (e: WheelEvent) => {
      // Allow browser zoom (Ctrl/Meta + wheel).
      if (e.ctrlKey || e.metaKey) return;
      if (tourCanScroll(e.target, scrollerRef.current, e.deltaX, e.deltaY)) return;
      if (e.cancelable) e.preventDefault();
    };

    const onScroll = () => {
      if (suppressGuardRef.current) return;
      const vvScale = window.visualViewport?.scale ?? 1;
      if (vvScale > 1.01) return;
      const currentY = window.scrollY || 0;
      if (Math.abs(currentY - intendedYRef.current) > 1) {
        if (typeof window.scrollTo === "function") {
          window.scrollTo({ top: intendedYRef.current, behavior: "instant" as ScrollBehavior });
        }
      }
    };

    document.addEventListener("touchstart", onTouchStart, { capture: true, passive: true });
    document.addEventListener("touchmove", onTouchMove, { capture: true, passive: false });
    document.addEventListener("touchend", onTouchEnd, { capture: true, passive: true });
    document.addEventListener("wheel", onWheel, { capture: true, passive: false });
    window.addEventListener("scroll", onScroll, { passive: true });

    return () => {
      document.removeEventListener("touchstart", onTouchStart, true);
      document.removeEventListener("touchmove", onTouchMove, true);
      document.removeEventListener("touchend", onTouchEnd, true);
      document.removeEventListener("wheel", onWheel, true);
      window.removeEventListener("scroll", onScroll);
      document.body.classList.remove("touring");
    };
  }, [active, scrollerRef]);

  return { runProgrammaticScroll, recordCurrentScroll, getInitialScrollY };
}
