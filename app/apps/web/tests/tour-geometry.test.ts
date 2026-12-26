import { describe, expect, it } from "vitest";
import {
  cardMaxBounds,
  clipToBand,
  DESKTOP_RAIL_PILLARS_HEIGHT,
  holeFor,
  layoutSpotlight,
  MARGIN,
  rectsIntersect,
  scrollDeltaFor,
  unionRect,
} from "@/lib/tour/geometry";
import type { Rect, Side, Size } from "@/lib/tour/types";

function rectInside(inner: Rect, outer: Rect): boolean {
  return (
    inner.left >= outer.left - 0.5 &&
    inner.top >= outer.top - 0.5 &&
    inner.left + inner.width <= outer.left + outer.width + 0.5 &&
    inner.top + inner.height <= outer.top + outer.height + 0.5
  );
}

describe("tour geometry", () => {
  it("unions multiple visible tab rects and clips to band", () => {
    const u = unionRect([
      { left: 100, top: 611, width: 60, height: 56 },
      { left: 160, top: 611, width: 60, height: 56 },
      { left: 220, top: 611, width: 60, height: 56 },
      { left: 280, top: 611, width: 60, height: 56 },
      { left: 0, top: 0, width: 0, height: 0 },
    ]);
    expect(u).toEqual({ left: 100, top: 611, width: 240, height: 56 });

    const vp: Rect = { left: 0, top: 0, width: 375, height: 667 };
    const clipped = clipToBand({ left: 16, top: 20, width: 343, height: 140 }, vp, { top: 56, bottom: 56 });
    expect(clipped).toEqual({ left: 16, top: 56, width: 343, height: 104 });
  });

  it("holeFor clamps flush edges to RING_OUTSET (4px) without losing interior padding", () => {
    const vp: Rect = { left: 0, top: 0, width: 375, height: 667 };
    const hole = holeFor({ left: 0, top: 611, width: 120, height: 56 }, vp);
    expect(hole.left).toBe(4);
    expect(hole.top).toBe(605);
    expect(hole.left + hole.width).toBe(126);
    expect(hole.top + hole.height).toBe(663);
  });

  it("clamps card dimensions strictly to visualViewport under pinch zoom (Critical #2)", () => {
    const zoomed: Rect = { left: 80, top: 120, width: 187, height: 320 };
    const bounds = cardMaxBounds(zoomed);
    expect(bounds.width).toBe(Math.max(0, 187 - 2 * MARGIN));
    expect(bounds.height).toBe(Math.max(0, 320 - 2 * MARGIN));

    const layout = layoutSpotlight(
      {
        viewport: zoomed,
        insets: { top: 0, bottom: 0 },
        target: { left: 90, top: 130, width: 120, height: 44 },
        compact: null,
        card: { width: 370, height: 260 },
      },
      { prefer: ["bottom", "top", "right", "left"], scroll: false },
    );
    expect(layout.card.maxWidth).toBeLessThanOrEqual(zoomed.width - 2 * MARGIN);
    expect(layout.card.maxHeight).toBeLessThanOrEqual(zoomed.height - 2 * MARGIN);
    const cardW = Math.min(370, layout.card.maxWidth);
    const cardH = Math.min(260, layout.card.maxHeight);
    expect(rectInside({ left: layout.card.left, top: layout.card.top, width: cardW, height: cardH }, zoomed)).toBe(true);
  });

  it("sweeps G1-G4 including desktop ~188px rail pillars on short viewports 768x320 and 1024x320 (High #8)", () => {
    const shortViewports: Rect[] = [
      { left: 0, top: 0, width: 320, height: 320 },
      { left: 0, top: 0, width: 667, height: 375 },
      { left: 0, top: 0, width: 768, height: 320 },
      { left: 0, top: 0, width: 1024, height: 320 },
      { left: 0, top: 0, width: 768, height: 1024 },
      { left: 0, top: 0, width: 1440, height: 900 },
    ];
    const cards: Size[] = [
      { width: 280, height: 140 },
      { width: 370, height: 210 },
    ];

    for (const vp of shortViewports) {
      for (const card of cards) {
        // Desktop rail pillars fixture (~188px tall on >= 768px)
        const target: Rect =
          vp.width >= 768
            ? { left: 12, top: 96, width: 216, height: DESKTOP_RAIL_PILLARS_HEIGHT }
            : { left: 125, top: vp.height - 56, width: 195, height: 56 };
        const prefer: Side[] = ["right", "top", "bottom", "left"];

        const layout = layoutSpotlight(
          { viewport: vp, insets: { top: 56, bottom: vp.width < 768 ? 56 : 0 }, target, compact: null, card },
          { prefer, scroll: false },
        );

        // G4: never below-minimum at >= 320x320 (including 768x320 and 1024x320 desktop pillars)
        expect(layout.reason, `vp=${vp.width}x${vp.height} card=${card.width}x${card.height}`).not.toBe("below-minimum");

        // G1: card inside V
        const effW = Math.min(card.width, layout.card.maxWidth);
        const effH = Math.min(card.height, layout.card.maxHeight);
        const cardRect: Rect = { left: layout.card.left, top: layout.card.top, width: effW, height: effH };
        expect(rectInside(cardRect, vp), `G1 vp=${vp.width}x${vp.height}`).toBe(true);

        // G2: card intersects neither hole nor subject when hole shown
        if (layout.hole && layout.subject) {
          expect(rectsIntersect(cardRect, layout.hole)).toBe(false);
          expect(rectsIntersect(cardRect, layout.subject)).toBe(false);
        }

        // Desktop pillars prefers right side
        if (vp.width >= 768) {
          expect(layout.card.placement).toBe("right");
        }
      }
    }
  });

  it("returns no-target when target is absent or hidden", () => {
    const vp: Rect = { left: 0, top: 0, width: 375, height: 667 };
    const layout = layoutSpotlight(
      { viewport: vp, insets: { top: 56, bottom: 56 }, target: null, compact: null, card: { width: 343, height: 180 } },
      { prefer: ["bottom"], scroll: false },
    );
    expect(layout.mode).toBe("center");
    expect(layout.reason).toBe("no-target");
    expect(layout.hole).toBeNull();
  });

  it("scrollDeltaFor returns 0 when in band with tier 1 fit, positive delta when below fold", () => {
    const vp: Rect = { left: 0, top: 0, width: 1440, height: 900 };
    const insets = { top: 56, bottom: 0 };
    expect(
      scrollDeltaFor({ left: 264, top: 100, width: 520, height: 180 }, vp, insets, { width: 370, height: 180 }, ["bottom"]),
    ).toBe(0);
    expect(
      scrollDeltaFor({ left: 264, top: 820, width: 520, height: 180 }, vp, insets, { width: 370, height: 180 }, ["bottom"]),
    ).toBeGreaterThan(0);
  });
});
