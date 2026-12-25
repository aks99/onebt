import { beforeEach, describe, expect, it, vi } from "vitest";
import { POST as fulfillReview } from "@/app/api/admin/reviews/[reviewId]/fulfill/route";
import { POST as submitReview } from "@/app/api/reviews/[reviewId]/submit/route";
import { REVIEW_LIMITS, firstTooLong, nearLimit, tooLong } from "@/lib/reviews/limits";
import { classifySla, dueDay, isOverdue, validateFulfillmentPayload } from "@/lib/reviews/sla";
import { slaBadge } from "@/lib/reviews-ui";
import { dueDayLabel } from "@/lib/dates";

// A39: A2-L7 (one set of limits, and answers that name the field) and A2-L8 (a due date is a date).

const mocks = vi.hoisted(() => ({ from: vi.fn(), rpc: vi.fn(), adminFrom: vi.fn(), adminRpc: vi.fn(), role: { current: "admin" as string | null } }));
vi.mock("@/lib/supabase/server", () => ({ currentUser: async () => ({ id: "11111111-1111-4111-8111-111111111111" }), supabaseServer: async () => ({ from: mocks.from, rpc: mocks.rpc }) }));
vi.mock("@/lib/supabase/admin", () => ({ supabaseAdmin: () => ({ from: mocks.adminFrom, rpc: mocks.adminRpc }) }));
vi.mock("@/lib/roles", () => ({ currentRole: async () => ({ role: mocks.role.current }) }));
vi.mock("@/lib/errors/report", () => ({ reportError: vi.fn() }));
vi.mock("@/lib/email/notify", async (load) => ({ ...await load<typeof import("@/lib/email/notify")>(), notifyMember: vi.fn(), notifyReviewReady: vi.fn() }));

const reviewId = "12345678-abcd-4000-8000-123456789012";
const post = (body: unknown) => new Request("https://example.com", { method: "POST", body: JSON.stringify(body) });
const params = { params: Promise.resolve({ reviewId }) };
beforeEach(() => { vi.resetAllMocks(); mocks.role.current = "admin"; });

describe("A2-L7 limits", () => {
  it("the limits are the ones the routes always had", () => {
    expect(REVIEW_LIMITS).toEqual({ submission_text: 40000, submission_notes: 4000, organizer_eyes: 4000, next_step: 1000 });
  });
  it("tooLong names the field, the limit and what to do", () => {
    const t = tooLong("next_step", "x".repeat(1001))!;
    expect(t).toMatchObject({ error: "TOO_LONG", field: "next_step", limit: 1000 });
    expect(t.message).toContain("next step");
    expect(t.message).toContain("1,001");
    expect(tooLong("next_step", "x".repeat(1000))).toBeNull();
    expect(firstTooLong({ organizer_eyes: "ok", next_step: "x".repeat(2000) })?.field).toBe("next_step");
  });
  it("the counter shows from 90 percent", () => {
    expect(nearLimit("submission_notes", 3500)).toBe(false);
    expect(nearLimit("submission_notes", 3600)).toBe(true);
  });
  it("the member route answers TOO_LONG with the field and the limit", async () => {
    const r = await submitReview(post({ submission_text: "x".repeat(40001) }), params);
    expect(r.status).toBe(400);
    expect(await r.json()).toMatchObject({ error: "TOO_LONG", field: "submission_text", limit: 40000, message: expect.stringContaining("40,000") });
    const n = await submitReview(post({ submission_text: "fine", submission_notes: "n".repeat(4001) }), params);
    expect(await n.json()).toMatchObject({ error: "TOO_LONG", field: "submission_notes", limit: 4000 });
  });
  it("the coach route answers TOO_LONG with the field and the limit", async () => {
    const body = { organizer_eyes: "x".repeat(4001), edits: [], next_step: "Do it." };
    const r = await fulfillReview(post(body), params);
    expect(r.status).toBe(400);
    expect(await r.json()).toMatchObject({ error: "TOO_LONG", field: "organizer_eyes", limit: 4000 });
    const s = await fulfillReview(post({ ...body, organizer_eyes: "Fine.", next_step: "x".repeat(1001) }), params);
    expect(await s.json()).toMatchObject({ error: "TOO_LONG", field: "next_step", limit: 1000 });
  });
  it("the payload check uses the same limits", () => {
    expect(validateFulfillmentPayload({ organizer_eyes: "x".repeat(4000), edits: [], next_step: "x".repeat(1000) })).not.toBeNull();
    expect(validateFulfillmentPayload({ organizer_eyes: "x".repeat(4001), edits: [], next_step: "a" })).toBeNull();
  });
});

describe("A2-L8 due dates are dates", () => {
  const due = "2027-01-04T00:00:00+00:00";   // a Monday
  it("shows a day without a time", () => {
    expect(dueDayLabel(due)).toBe("Mon, Jan 4");
    expect(dueDayLabel("2027-01-04")).toBe("Mon, Jan 4");
  });
  it("is overdue only after the end of the due day, in the member's fallback badge as on the server", () => {
    const onTheDay = new Date("2027-01-04T15:00:00Z"), nextDay = new Date("2027-01-05T00:00:01Z");
    expect(dueDay(due)).toBe("2027-01-04");
    expect(isOverdue(due, onTheDay)).toBe(false);
    expect(isOverdue(due, nextDay)).toBe(true);
    expect(slaBadge({ status: "in_progress", due_at: due }, onTheDay).label).not.toBe("Overdue");
    expect(slaBadge({ status: "in_progress", due_at: due }, nextDay).label).toBe("Overdue");
    expect(classifySla("in_progress", due, onTheDay)).not.toBe("overdue");
    expect(classifySla("in_progress", due, nextDay)).toBe("overdue");
  });
});
