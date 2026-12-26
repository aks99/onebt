"use client";
import { useEffect, useRef } from "react";
import { cardMaxBounds, rectBottom, rectRight, unionRect } from "@/lib/tour/geometry";
import type { Insets, Measure, Rect, ResolvedStep, TourTargetId } from "@/lib/tour/types";

// DOM measurement helpers and alignment observers for the Quick Tour spotlight.

export function readVisualViewport(doc: Document): Rect {
  const win = doc.defaultView;
  const vv = win?.visualViewport;
  if (vv && vv.width > 0 && vv.height > 0) {
    return {
      left: vv.offsetLeft,
      top: vv.offsetTop,
      width: vv.width,
      height: vv.height,
    };
  }
  return {
    left: 0,
    top: 0,
    width: doc.documentElement?.clientWidth || win?.innerWidth || 0,
    height: win?.innerHeight || doc.documentElement?.clientHeight || 0,
  };
}

export function isElementVisible(el: Element): boolean {
  if (!(el instanceof HTMLElement)) return false;
  if (el.hidden || el.getAttribute("aria-hidden") === "true") return false;
  const view = el.ownerDocument?.defaultView;
  if (view && typeof view.getComputedStyle === "function") {
    let cur: Element | null = el;
    while (cur) {
      const style = view.getComputedStyle(cur);
      if (style.display === "none" || style.visibility === "hidden" || style.visibility === "collapse") {
        return false;
      }
      cur = cur.parentElement;
    }
  }
  const r = el.getBoundingClientRect();
  if (r.width <= 0 || r.height <= 0) return false;
  const rects = typeof el.getClientRects === "function" ? el.getClientRects() : null;
  if (rects && rects.length === 0) return false;
  return true;
}

export function queryVisibleTargetElements(doc: Document, targetId: TourTargetId): HTMLElement[] {
  const nodes = Array.from(doc.querySelectorAll<HTMLElement>(`[data-tour="${targetId}"]`));
  return nodes.filter((el) => isElementVisible(el));
}

export function queryVisibleTargetRect(doc: Document, targetId: TourTargetId | null): Rect | null {
  if (!targetId) return null;
  const els = queryVisibleTargetElements(doc, targetId);
  if (els.length === 0) return null;
  const rects = els.map((el) => {
    const r = el.getBoundingClientRect();
    return { top: r.top, left: r.left, width: r.width, height: r.height };
  });
  return unionRect(rects);
}

export function readChromeInsets(doc: Document, viewport: Rect): Insets {
  let top = 0;
  let bottom = 0;

  const topChrome = doc.querySelector<HTMLElement>('[data-tour-chrome="top"]');
  if (topChrome && isElementVisible(topChrome)) {
    const r = topChrome.getBoundingClientRect();
    top = Math.max(0, rectBottom({ top: r.top, left: r.left, width: r.width, height: r.height }) - viewport.top);
  }

  const bottomChrome = doc.querySelector<HTMLElement>('[data-tour-chrome="bottom"]');
  if (bottomChrome && isElementVisible(bottomChrome)) {
    const r = bottomChrome.getBoundingClientRect();
    bottom = Math.max(0, rectBottom(viewport) - r.top);
  }

  return { top, bottom };
}

// The stage list scrolls inside the rail, so a step row can sit out of sight there while the page itself has nowhere to
// scroll. The row is brought into view inside that box before it is measured. A row already in view is left alone, so
// measuring again (a resize, a new text size) does not move the list.
export function revealInScrollBox(doc: Document, targetId: TourTargetId | null): void {
  if (!targetId) return;
  for (const el of queryVisibleTargetElements(doc, targetId)) {
    const box = el.closest<HTMLElement>("[data-stage-scroll]");
    if (!box || box === el) continue;
    const b = box.getBoundingClientRect(), r = el.getBoundingClientRect();
    if (r.top >= b.top && r.bottom <= b.bottom) continue;
    box.scrollTop += r.top - b.top - (b.height - r.height) / 2;
  }
}

// Review #2: clamp card width to visualViewport during measurement, then re-measure natural wrapped height.
export function measureTourDom(step: ResolvedStep, card: HTMLElement | null): Measure {
  const doc = card?.ownerDocument ?? document;
  const viewport = readVisualViewport(doc);
  const insets = readChromeInsets(doc, viewport);
  revealInScrollBox(doc, step.target);
  const target = queryVisibleTargetRect(doc, step.target);
  const compact = queryVisibleTargetRect(doc, step.compactTarget);
  const bounds = cardMaxBounds(viewport);

  let cardWidth = Math.min(370, bounds.width);
  let cardHeight = Math.min(180, bounds.height);

  if (card) {
    const prevWidth = card.style.width;
    const prevMaxWidth = card.style.maxWidth;
    const prevMaxHeight = card.style.maxHeight;

    card.style.width = `${Math.min(370, bounds.width)}px`;
    card.style.maxWidth = `${bounds.width}px`;
    card.style.maxHeight = "none";

    const rect = card.getBoundingClientRect();
    const measuredW = rect.width > 0 ? Math.ceil(rect.width) : Math.min(370, bounds.width);
    const naturalH = rect.height > 0 ? Math.ceil(rect.height) : card.scrollHeight || 0;
    cardWidth = Math.min(measuredW, bounds.width);
    cardHeight = naturalH > 0 ? naturalH : Math.min(180, bounds.height);

    card.style.width = prevWidth;
    card.style.maxWidth = prevMaxWidth;
    card.style.maxHeight = prevMaxHeight;
  }

  // Keep right/bottom references clean for strict type hygiene
  void rectRight;

  return {
    viewport,
    insets,
    target,
    compact,
    card: { width: cardWidth, height: cardHeight },
  };
}

interface UseSpotlightSyncOptions {
  active: boolean;
  step: ResolvedStep;
  cardRef: React.RefObject<HTMLDivElement | null>;
  onRemeasure: () => void;
}

export function useSpotlightSync({
  active,
  step,
  cardRef,
  onRemeasure,
}: UseSpotlightSyncOptions): void {
  const onRemeasureRef = useRef(onRemeasure);
  onRemeasureRef.current = onRemeasure;

  useEffect(() => {
    if (!active || typeof window === "undefined" || typeof document === "undefined") return;

    let rafId: number | null = null;
    const schedule = () => {
      if (rafId !== null) return;
      rafId = window.requestAnimationFrame(() => {
        rafId = null;
        onRemeasureRef.current();
      });
    };

    const vv = window.visualViewport;
    window.addEventListener("resize", schedule, { passive: true });
    window.addEventListener("scroll", schedule, { capture: true, passive: true });
    vv?.addEventListener("resize", schedule, { passive: true });
    vv?.addEventListener("scroll", schedule, { passive: true });

    let ro: ResizeObserver | null = null;
    if (typeof ResizeObserver === "function") {
      ro = new ResizeObserver(schedule);
      ro.observe(document.documentElement);
      if (cardRef.current) ro.observe(cardRef.current);
      if (step.target) {
        for (const el of queryVisibleTargetElements(document, step.target)) ro.observe(el);
      }
      if (step.compactTarget) {
        for (const el of queryVisibleTargetElements(document, step.compactTarget)) ro.observe(el);
      }
    }

    return () => {
      if (rafId !== null) window.cancelAnimationFrame(rafId);
      window.removeEventListener("resize", schedule);
      window.removeEventListener("scroll", schedule, true);
      vv?.removeEventListener("resize", schedule);
      vv?.removeEventListener("scroll", schedule);
      ro?.disconnect();
    };
  }, [active, step.id, step.target, step.compactTarget, cardRef]);
}
