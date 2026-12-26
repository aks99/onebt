import { describe, expect, it } from "vitest";
import { slaBadge } from "@/lib/reviews-ui";
import { phase2MasterFlag } from "@/lib/phase2-gate";

describe("review SLA badge", () => {
  it("does not start the SLA clock for a paid review awaiting submission", () => {
    expect(slaBadge({ status: "purchased", due_at: "2026-01-01", sla_status: "overdue", business_days_remaining: -4 }, new Date("2026-01-20")))
      .toEqual({ label: "Awaiting your submission", tone: "idle" });
  });
  it("words the awaiting label for the admin, who is not the one submitting", () => {
    expect(slaBadge({ status: "purchased", due_at: "2026-01-01", sla_status: "overdue", business_days_remaining: -4 }, new Date("2026-01-20"), "admin"))
      .toEqual({ label: "Awaiting member submission", tone: "idle" });
  });
});

describe("Phase 2 master switch for AI actions", () => {
  it("puts every Amplify action, clip_plan included, behind phase2_amplify", () => {
    for (const a of ["clip_plan", "quote_carousel", "article_pitches"]) expect(phase2MasterFlag(a)).toBe("phase2_amplify");
  });
  it("puts the four Phase 2B actions behind phase2b", () => {
    for (const a of ["story_extract", "title_workshop", "interview_feedback", "stage_ladder"]) expect(phase2MasterFlag(a)).toBe("phase2b");
  });
  it("leaves other actions alone", () => { expect(phase2MasterFlag("idea_test")).toBeNull(); });
});
