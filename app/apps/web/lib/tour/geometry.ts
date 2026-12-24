import type { Insets, Measure, Rect, Side, Size, SpotlightLayout } from "@/lib/tour/types";

// Pure spotlight geometry. Zero DOM access; coordinate system is visualViewport client rects.
// Constants match Section 2.6 of the v3 build plan.

export const PAD = 6;
export const RING_OUTSET = 4;
export const GAP = 12;
export const MARGIN = 16;
export const CARD_COMFORT = 200;
export const CARD_MIN = 148;
export const CARD_MAX_WIDTH = 370;
export const DESKTOP_BREAKPOINT_PX = 768;

// Compact phone tab bar / header items stay at most 56px tall.
// Desktop left-rail "pillars" is four stacked 44px links with 4px gaps (~188px tall),
// where `right` placement gets the full viewport height (Review #8).
export const PHONE_CHROME_MAX_HEIGHT = 56;
export const DESKTOP_RAIL_PILLARS_HEIGHT = 188;

export function rectRight(r: Rect): number {
  return r.left + r.width;
}

export function rectBottom(r: Rect): number {
  return r.top + r.height;
}

export function rectsIntersect(a: Rect, b: Rect): boolean {
  return (
    a.left < rectRight(b) &&
    rectRight(a) > b.left &&
    a.top < rectBottom(b) &&
    rectBottom(a) > b.top
  );
}

export function unionRect(rects: Rect[]): Rect | null {
  const valid = rects.filter((r) => r.width > 0 && r.height > 0);
  if (valid.length === 0) return null;
  let left = valid[0].left;
  let top = valid[0].top;
  let right = rectRight(valid[0]);
  let bottom = rectBottom(valid[0]);
  for (let i = 1; i < valid.length; i++) {
    left = Math.min(left, valid[i].left);
    top = Math.min(top, valid[i].top);
    right = Math.max(right, rectRight(valid[i]));
    bottom = Math.max(bottom, rectBottom(valid[i]));
  }
  return { left, top, width: right - left, height: bottom - top };
}

export function clipToBand(rect: Rect, viewport: Rect, insets: Insets): Rect | null {
  const bandTop = viewport.top + insets.top;
  const bandBottom = rectBottom(viewport) - insets.bottom;
  const left = Math.max(rect.left, viewport.left);
  const right = Math.min(rectRight(rect), rectRight(viewport));
  const top = Math.max(rect.top, bandTop);
  const bottom = Math.min(rectBottom(rect), bandBottom);
  if (right <= left || bottom <= top) return null;
  return { left, top, width: right - left, height: bottom - top };
}

export function holeFor(subject: Rect, viewport: Rect): Rect {
  const minLeft = viewport.left + RING_OUTSET;
  const minTop = viewport.top + RING_OUTSET;
  const maxRight = Math.max(minLeft, rectRight(viewport) - RING_OUTSET);
  const maxBottom = Math.max(minTop, rectBottom(viewport) - RING_OUTSET);
  const left = Math.max(minLeft, subject.left - PAD);
  const top = Math.max(minTop, subject.top - PAD);
  const right = Math.min(maxRight, rectRight(subject) + PAD);
  const bottom = Math.min(maxBottom, rectBottom(subject) + PAD);
  return {
    left,
    top,
    width: Math.max(0, right - left),
    height: Math.max(0, bottom - top),
  };
}

// Review #2: clamp card maxWidth and maxHeight strictly to visualViewport V (not 100vw/100dvh).
export function cardMaxBounds(viewport: Rect): Size {
  return {
    width: Math.max(0, Math.min(CARD_MAX_WIDTH, viewport.width - 2 * MARGIN)),
    height: Math.max(0, viewport.height - 2 * MARGIN),
  };
}

// Review #8: distinguish desktop vertical rail pillars (~188px stacked links on the left edge)
// from phone horizontal strip (<= 56px tall). On desktop, `right` placement has full V height.
export function isDesktopRailPillars(target: Rect, viewport: Rect): boolean {
  return (
    viewport.width >= DESKTOP_BREAKPOINT_PX &&
    target.height > PHONE_CHROME_MAX_HEIGHT &&
    target.left - viewport.left <= 64
  );
}

function clamp(value: number, min: number, max: number): number {
  if (max < min) return min;
  return Math.max(min, Math.min(max, value));
}

function centerCardLayout(
  viewport: Rect,
  card: Size,
  reason: "no-target" | "below-minimum",
): SpotlightLayout {
  const bounds = cardMaxBounds(viewport);
  const effW = Math.min(card.width > 0 ? card.width : bounds.width, bounds.width);
  const effH = Math.min(card.height > 0 ? card.height : bounds.height, bounds.height);
  const left = clamp(
    viewport.left + (viewport.width - effW) / 2,
    viewport.left + Math.min(MARGIN, Math.max(0, (viewport.width - effW) / 2)),
    rectRight(viewport) - effW,
  );
  const top = clamp(
    viewport.top + (viewport.height - effH) / 2,
    viewport.top + Math.min(MARGIN, Math.max(0, (viewport.height - effH) / 2)),
    rectBottom(viewport) - effH,
  );
  return {
    mode: "center",
    reason,
    subject: null,
    hole: null,
    card: {
      placement: "center",
      top,
      left,
      maxWidth: bounds.width,
      maxHeight: bounds.height,
    },
  };
}

function availableHeightOnSide(side: Side, hole: Rect, viewport: Rect): number {
  const vTop = viewport.top + MARGIN;
  const vBottom = rectBottom(viewport) - MARGIN;
  if (side === "bottom") return vBottom - (rectBottom(hole) + GAP);
  if (side === "top") return hole.top - GAP - vTop;
  // For left/right sides, the card gets the full clamped viewport height (crucial for desktop pillars on 768x320 / 1024x320).
  return vBottom - vTop;
}

function availableWidthOnSide(side: Side, hole: Rect, viewport: Rect): number {
  const vLeft = viewport.left + MARGIN;
  const vRight = rectRight(viewport) - MARGIN;
  if (side === "right") return vRight - (rectRight(hole) + GAP);
  if (side === "left") return hole.left - GAP - vLeft;
  return vRight - vLeft;
}

function orderedSides(prefer: Side[]): Side[] {
  const fallback: Side[] = ["bottom", "top", "right", "left"];
  const seen = new Set<Side>();
  const out: Side[] = [];
  for (const s of [...prefer, ...fallback]) {
    if (!seen.has(s)) {
      seen.add(s);
      out.push(s);
    }
  }
  return out;
}

export interface CardPlacement {
  side: Side;
  top: number;
  left: number;
  maxWidth: number;
  maxHeight: number;
  constrained: boolean;
}

export function placeCard(
  hole: Rect,
  subject: Rect,
  viewport: Rect,
  card: Size,
  prefer: Side[],
  minHeight: number,
  allowConstrained: boolean,
): CardPlacement | null {
  const bounds = cardMaxBounds(viewport);
  const vLeft = viewport.left + MARGIN;
  const vTop = viewport.top + MARGIN;
  const vRight = rectRight(viewport) - MARGIN;
  const vBottom = rectBottom(viewport) - MARGIN;
  const sides = orderedSides(prefer);

  if (bounds.width <= 0 || bounds.height <= 0) return null;

  for (const side of sides) {
    const availW = availableWidthOnSide(side, hole, viewport);
    const availH = availableHeightOnSide(side, hole, viewport);
    const cardW = Math.min(card.width, bounds.width);
    const fitsWidth = availW >= cardW;
    if (!fitsWidth) continue;

    const fitsNaturalH = availH >= Math.min(card.height, bounds.height);
    if (!fitsNaturalH && (!allowConstrained || availH < minHeight)) continue;

    const maxH = Math.min(bounds.height, availH);
    const effH = fitsNaturalH ? Math.min(card.height, maxH) : maxH;

    let top: number;
    let left: number;
    if (side === "bottom") {
      top = rectBottom(hole) + GAP;
      const anchorLeft =
        subject.width > cardW
          ? hole.left
          : hole.left + (hole.width - cardW) / 2;
      left = clamp(anchorLeft, vLeft, vRight - cardW);
    } else if (side === "top") {
      top = hole.top - GAP - effH;
      const anchorLeft =
        subject.width > cardW
          ? hole.left
          : hole.left + (hole.width - cardW) / 2;
      left = clamp(anchorLeft, vLeft, vRight - cardW);
    } else if (side === "right") {
      left = rectRight(hole) + GAP;
      const anchorTop =
        subject.height > effH
          ? hole.top
          : hole.top + (hole.height - effH) / 2;
      top = clamp(anchorTop, vTop, vBottom - effH);
    } else {
      left = hole.left - GAP - cardW;
      const anchorTop =
        subject.height > effH
          ? hole.top
          : hole.top + (hole.height - effH) / 2;
      top = clamp(anchorTop, vTop, vBottom - effH);
    }

    const cardRect: Rect = { left, top, width: cardW, height: effH };
    if (
      cardRect.left < vLeft - 0.5 ||
      cardRect.top < vTop - 0.5 ||
      rectRight(cardRect) > vRight + 0.5 ||
      rectBottom(cardRect) > vBottom + 0.5
    ) {
      continue;
    }
    if (rectsIntersect(cardRect, hole) || rectsIntersect(cardRect, subject)) {
      continue;
    }

    return {
      side,
      top,
      left,
      maxWidth: Math.min(bounds.width, availW),
      maxHeight: maxH,
      constrained: !fitsNaturalH,
    };
  }

  return null;
}

function visibleEnough(original: Rect, clipped: Rect | null): clipped is Rect {
  if (!clipped) return false;
  return clipped.height >= Math.min(original.height, 44);
}

export function layoutSpotlight(
  measure: Measure,
  options: { prefer: Side[]; scroll: boolean },
): SpotlightLayout {
  const { viewport, insets, target, compact, card } = measure;
  if (!target || target.width <= 0 || target.height <= 0) {
    return centerCardLayout(viewport, card, "no-target");
  }

  const effectiveSubject = options.scroll
    ? clipToBand(target, viewport, insets)
    : target;
  if (!visibleEnough(target, effectiveSubject)) {
    return centerCardLayout(viewport, card, "no-target");
  }

  const targetHole = holeFor(effectiveSubject, viewport);
  const preferOrder: Side[] = isDesktopRailPillars(target, viewport)
    ? ["right", ...options.prefer.filter((s) => s !== "right")]
    : options.prefer;

  // Tier 1: full target, natural size
  const t1 = placeCard(targetHole, effectiveSubject, viewport, card, preferOrder, CARD_COMFORT, false);
  if (t1) {
    return {
      mode: "spotlight",
      reason: "placed",
      subject: target,
      hole: targetHole,
      card: { placement: t1.side, top: t1.top, left: t1.left, maxWidth: t1.maxWidth, maxHeight: t1.maxHeight },
    };
  }

  // Tier 2: full target, height-constrained >= CARD_COMFORT
  const t2 = placeCard(targetHole, effectiveSubject, viewport, card, preferOrder, CARD_COMFORT, true);
  if (t2) {
    return {
      mode: "spotlight",
      reason: "constrained",
      subject: target,
      hole: targetHole,
      card: { placement: t2.side, top: t2.top, left: t2.left, maxWidth: t2.maxWidth, maxHeight: t2.maxHeight },
    };
  }

  // Tiers 3 & 4: compact sub-target
  if (compact && compact.width > 0 && compact.height > 0) {
    const compactClipped = options.scroll ? clipToBand(compact, viewport, insets) : compact;
    if (visibleEnough(compact, compactClipped)) {
      const compactHole = holeFor(compactClipped, viewport);
      const t3 = placeCard(compactHole, compactClipped, viewport, card, preferOrder, CARD_MIN, false);
      if (t3) {
        return {
          mode: "compact",
          reason: "compact",
          subject: compact,
          hole: compactHole,
          card: { placement: t3.side, top: t3.top, left: t3.left, maxWidth: t3.maxWidth, maxHeight: t3.maxHeight },
        };
      }
      const t4 = placeCard(compactHole, compactClipped, viewport, card, preferOrder, CARD_MIN, true);
      if (t4) {
        return {
          mode: "compact",
          reason: "compact",
          subject: compact,
          hole: compactHole,
          card: { placement: t4.side, top: t4.top, left: t4.left, maxWidth: t4.maxWidth, maxHeight: t4.maxHeight },
        };
      }
    }
  }

  // Tier 5: full target, height-constrained >= CARD_MIN
  const t5 = placeCard(targetHole, effectiveSubject, viewport, card, preferOrder, CARD_MIN, true);
  if (t5) {
    return {
      mode: "spotlight",
      reason: "constrained",
      subject: target,
      hole: targetHole,
      card: { placement: t5.side, top: t5.top, left: t5.left, maxWidth: t5.maxWidth, maxHeight: t5.maxHeight },
    };
  }

  // Tier 6: below minimum viewport
  return centerCardLayout(viewport, card, "below-minimum");
}

export function scrollDeltaFor(
  subject: Rect,
  viewport: Rect,
  insets: Insets,
  card: Size,
  prefer: Side[],
): number {
  const bandTop = viewport.top + insets.top;
  const bandBottom = rectBottom(viewport) - insets.bottom;
  const inBand = subject.top >= bandTop && rectBottom(subject) <= bandBottom;
  if (inBand) {
    const hole = holeFor(subject, viewport);
    const fitsNatural = placeCard(hole, subject, viewport, card, prefer, CARD_COMFORT, false);
    if (fitsNatural) return 0;
  }
  return Math.round(subject.top - (bandTop + 14));
}
