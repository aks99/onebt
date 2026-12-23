import { describe, expect, it } from "vitest";
import { foundingPriceAvailable, isFoundingGrace, preferredSubscription } from "@/lib/billing/subscription-selection";

describe("billing row selection and founder pricing", () => {
  it("prefers a held subscription over a more recently updated canceled duplicate", () => {
    const rows = [{ id: "duplicate", status: "canceled" }, { id: "kept", status: "active" }];
    expect(preferredSubscription(rows)?.id).toBe("kept");
  });
  it("falls back to the latest row when no subscription still holds the plan", () => {
    expect(preferredSubscription([{ id: "latest", status: "canceled" }, { id: "old", status: "expired" }])?.id).toBe("latest");
  });
  it("offers founding periods during grace even when seats are sold out", () => {
    expect(foundingPriceAvailable(0, true)).toBe(true);
    expect(foundingPriceAvailable(0, false)).toBe(false);
  });
  it("recognizes only the 30 days after an ended founding plan", () => {
    const now = Date.parse("2026-12-23T00:00:00Z");
    expect(isFoundingGrace(true, "2026-12-01T00:00:00Z", now)).toBe(true);
    expect(isFoundingGrace(true, "2026-11-22T00:00:00Z", now)).toBe(false);
    expect(isFoundingGrace(false, "2026-12-20T00:00:00Z", now)).toBe(false);
  });
});
