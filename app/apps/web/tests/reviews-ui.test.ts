import { describe, expect, it } from "vitest";
import { slaBadge } from "@/lib/reviews-ui";

describe("review SLA badge", () => {
  it("does not start the SLA clock for a paid review awaiting submission", () => {
    expect(slaBadge({ status: "purchased", due_at: "2026-01-01", sla_status: "overdue", business_days_remaining: -4 }, new Date("2026-01-20")))
      .toEqual({ label: "Awaiting your submission", tone: "idle" });
  });
});
