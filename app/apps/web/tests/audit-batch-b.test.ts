import { beforeEach, describe, expect, it, vi } from "vitest";
import type { SupabaseClient } from "@supabase/supabase-js";
import { requestRemoval, suggestTags } from "@/app/(app)/curate/actions";
import { checkReadiness } from "@/app/(app)/find/applications/actions";
import { GET as listReviews } from "@/app/api/admin/reviews/route";
import { POST as submitReview } from "@/app/api/reviews/[reviewId]/submit/route";
import { decideDiff, runImport } from "@/lib/catalogue/import";
import { loadFinder } from "@/lib/catalogue/load";
import { loadJourneyInput, type Talk } from "@/lib/talks";
import { createPlanCheckoutWith, realCheckoutDeps } from "@/lib/billing/checkout";

const mocked = vi.hoisted(() => ({
  from: vi.fn(), rpc: vi.fn(), ai: vi.fn(), stripeCreate: vi.fn(),
}));
vi.mock("next/cache", () => ({ revalidatePath: vi.fn() }));
vi.mock("@/lib/analytics/server", () => ({ trackLater: vi.fn() }));
vi.mock("@/lib/supabase/server", () => ({
  currentUser: async () => ({ id: "member" }),
  supabaseServer: async () => ({ from: mocked.from, rpc: mocked.rpc }),
}));
vi.mock("@/lib/supabase/admin", () => ({ supabaseAdmin: () => ({ from: mocked.from, rpc: mocked.rpc }) }));
vi.mock("@/lib/ai/server", () => ({ runActionForUser: mocked.ai, profileText: () => "profile", complianceNotice: () => null, attemptToken: (parts: unknown[]) => JSON.stringify(parts) }));
vi.mock("@/lib/roles", () => ({ assertCurator: async () => ({ userId: "curator" }), currentRole: async () => ({ role: "admin" }) }));
vi.mock("@/lib/billing/deps", () => ({
  stripe: () => ({ checkout: { sessions: { create: mocked.stripeCreate } } }),
  priceIdFor: () => "price_founding",
  verifyPrice: async () => {},
}));

function query(data: unknown, error: { message: string; code?: string } | null = null) {
  const result = { data, error };
  return {
    select: vi.fn().mockReturnThis(), eq: vi.fn().mockReturnThis(), in: vi.fn().mockReturnThis(),
    gte: vi.fn().mockReturnThis(), lt: vi.fn().mockReturnThis(), neq: vi.fn().mockReturnThis(),
    not: vi.fn().mockReturnThis(), is: vi.fn().mockReturnThis(), or: vi.fn().mockReturnThis(),
    order: vi.fn().mockReturnThis(), limit: vi.fn().mockReturnThis(),
    update: vi.fn().mockReturnThis(), insert: vi.fn().mockReturnThis(), upsert: vi.fn().mockReturnThis(),
    single: vi.fn().mockResolvedValue(result), maybeSingle: vi.fn().mockResolvedValue(result),
    then: (resolve: (value: typeof result) => unknown) => Promise.resolve(result).then(resolve),
  };
}

const db = { from: mocked.from, rpc: mocked.rpc } as unknown as SupabaseClient;
const opts = { kind: "csv_upload" as const, sourceId: null, label: "test", actorId: "curator" };

beforeEach(() => {
  vi.resetAllMocks();
  mocked.rpc.mockResolvedValue({ data: null, error: null });
});

it("BUG-3 sends Stripe a buffered expiry that fits inside the Founding hold", async () => {
  const now = Date.parse("2026-12-23T12:00:00.850Z");
  const clock = vi.spyOn(Date, "now").mockReturnValue(now);
  try {
    mocked.from.mockImplementation((table: string) => table === "memberships" ? query(null) : query([]));
    const rpcResults: Record<string, unknown> = { has_paid_plan: false, claim_plan_checkout: "pending:one", claim_founding_seat: "founding", record_plan_checkout: true };
    mocked.rpc.mockImplementation(async (name: string) => ({ data: rpcResults[name], error: null }));
    mocked.stripeCreate.mockImplementation(async ({ expires_at }) => {
      const stripeReceipt = Math.floor((now + 25_000) / 1000);
      expect(expires_at - stripeReceipt).toBeGreaterThan(30 * 60);
      // Even the claimed reservation (which predates the hold) lasts through Stripe expiry.
      expect(expires_at - Math.floor((now - 120_000) / 1000)).toBeLessThan(45 * 60);
      return { id: "cs_test", url: "https://example.com/checkout", expires_at };
    });
    expect(await createPlanCheckoutWith(realCheckoutDeps(), "member", "member@example.com", "monthly", "https://example.com"))
      .toMatchObject({ tier: "founding" });
    expect(mocked.rpc).toHaveBeenCalledWith("record_plan_checkout", expect.objectContaining({ p_session: "cs_test", p_seat_held: true, p_expires_at: "2026-12-23T12:35:00.000Z" }));
  } finally {
    clock.mockRestore();
  }
});

it("BUG-6 rejects a second checkout when the database says a dunning plan still counts", async () => {
  mocked.rpc.mockResolvedValue({ data: true, error: null });
  await expect(createPlanCheckoutWith(realCheckoutDeps(), "member", "member@example.com", "monthly", "https://example.com"))
    .rejects.toMatchObject({ code: "ALREADY_MEMBER" });
  expect(mocked.rpc).toHaveBeenCalledExactlyOnceWith("has_paid_plan", { p_user: "member" });
  expect(mocked.stripeCreate).not.toHaveBeenCalled();
});

const originalCall = {
  id: "call-row", event_id: "event", call_id: "call", call_status: "open", confidence: 0.4, needs_review: false,
  application_form_url: "https://example.com/old", form_type: "form", ai_policy: "prohibited", ai_policy_snippet: "Existing policy.",
};
const eventRow = {
  id: "event", application_status: "open", form_url: originalCall.application_form_url, form_type: originalCall.form_type,
  ai_policy: originalCall.ai_policy, ai_policy_snippet: originalCall.ai_policy_snippet, curator_verified: true,
};
const callRow = { call_id: "call", tedx_event_id: "tedx", call_status: "", application_form_url: "", form_type: "", ai_policy: "", confidence: "0.4" };
function mockCallImport(current: unknown = [originalCall]) {
  const calls = query(current);
  const events = query(eventRow);
  const diffs = query(null);
  mocked.from.mockImplementation((table: string) => ({ application_calls: calls, events, import_diffs: diffs }[table] ?? query({ id: "run" })));
  return { calls, events, diffs, run: (patch: Partial<typeof callRow> = {}) => runImport(db, {
    events: null, organizers: null, calls: { headers: Object.keys(callRow), rows: [{ ...callRow, ...patch }] },
  }, opts) };
}

describe("BUG-9 curator call fields", () => {
  it("queues low-confidence form and AI changes, and publishes each only on approval", async () => {
    const { calls, events, diffs, run } = mockCallImport();
    const patch = { application_form_url: "https://example.com/new", ai_policy: "allowed" };
    await run(patch);
    expect(events.update).not.toHaveBeenCalled();
    expect(calls.update).not.toHaveBeenCalled();
    expect(diffs.insert).toHaveBeenCalledWith(expect.arrayContaining([
      expect.objectContaining({ field: "application_form_url", status: "pending", after: patch.application_form_url }),
      expect.objectContaining({ field: "ai_policy", status: "pending", after: patch.ai_policy }),
    ]));
    mocked.rpc.mockResolvedValue({ data: "ok", error: null });
    expect(await decideDiff(db, 1, true, "curator")).toEqual({ ok: true });
    expect(mocked.rpc).toHaveBeenLastCalledWith("decide_import_diff", { p_diff: 1, p_accept: true, p_actor: "curator" });
    // The decision, the event and the call are written only by that one database transaction.
    expect(events.update).not.toHaveBeenCalled();
    expect(calls.update).not.toHaveBeenCalled();
    expect(diffs.update).not.toHaveBeenCalled();
  });

  it("queues what the live event and the call row held, and reports a stale approval as a conflict", async () => {
    const { diffs, run } = mockCallImport([{ ...originalCall, application_form_url: "https://example.com/call-only" }]);
    await run({ application_form_url: "https://example.com/new" });
    expect(diffs.insert).toHaveBeenCalledWith([expect.objectContaining({
      field: "application_form_url", before: originalCall.application_form_url, call_before: ["https://example.com/call-only"],
    })]);
    for (const [data, message] of [["conflict", /catalogue changed/], ["already_decided", /already decided/]] as const) {
      mocked.rpc.mockResolvedValue({ data, error: null });
      expect(await decideDiff(db, 1, true, "curator")).toEqual({ ok: false, message: expect.stringMatching(message) });
    }
    mocked.rpc.mockResolvedValue({ data: null, error: { message: "down" } });
    expect(await decideDiff(db, 1, true, "curator")).toMatchObject({ ok: false });
  });

  it("preserves existing form, policy and status when cells are blank", async () => {
    const { calls, events, diffs, run } = mockCallImport();
    expect((await run()).pending).toBe(0);
    expect(events.update).not.toHaveBeenCalled();
    expect(calls.update).not.toHaveBeenCalled();
    expect(diffs.insert).not.toHaveBeenCalled();
  });

  it("queues a low-confidence new call’s change to an already published event", async () => {
    const { calls, events, diffs, run } = mockCallImport([]);
    mocked.rpc.mockImplementation(async (name: string) => ({ data: name === "apply_call_import" ? "ok" : null, error: null }));
    await run({ application_form_url: "https://example.com/new" });
    // The new call is seeded from what the event already publishes, in the one database step that writes calls
    // (ASTRA-26). The unapproved form link is not in it, and the event is not patched.
    expect(events.update).not.toHaveBeenCalled();
    expect(calls.insert).not.toHaveBeenCalled();
    expect(mocked.rpc).toHaveBeenCalledWith("apply_call_import", expect.objectContaining({
      p_call_id: "call", p_event: "event", p_insert: true, p_event_patch: {},
      p_call_patch: expect.objectContaining({ application_form_url: originalCall.application_form_url }),
    }));
    expect(diffs.insert).toHaveBeenCalledWith(expect.arrayContaining([expect.objectContaining({ field: "application_form_url", status: "pending" })]));
  });
});

it("BUG-10 organizer re-import never sends a removal timestamp and removal uses one database call", async () => {
  const organizers = query([{ id: "organizer", external_id: "org-1", name: "Old name", removal_requested_at: "2026-12-19" }]);
  organizers.single.mockResolvedValue({ data: { id: "organizer" }, error: null });
  const contacts = query(null); // The database trigger skips contact writes for this organizer.
  mocked.from.mockImplementation((table: string) => ({ organizers, organizer_contacts: contacts }[table] ?? query({ id: "run" })));
  const row = { organizer_id: "org-1", organizer_name: "Organizer", removal_requested_at: "2025-01-01", public_contact_email: "contact@example.com" };
  await runImport(db, { events: null, calls: null, organizers: { headers: Object.keys(row), rows: [row] } }, opts);
  // A known organizer is changed only in the columns the file supplies (ASTRA-8); the removal date is never one of them.
  expect(organizers.upsert).not.toHaveBeenCalled();
  expect(organizers.update.mock.calls[0][0]).toMatchObject({ name: "Organizer" });
  expect(organizers.update.mock.calls[0][0]).not.toHaveProperty("removal_requested_at");
  mocked.rpc.mockResolvedValue({ data: true, error: null });
  expect(await requestRemoval("organizer", true)).toEqual({ ok: true });
  expect(mocked.rpc).toHaveBeenCalledWith("set_organizer_removal", { p_organizer: "organizer", p_requested: true });
});

it("BUG-11 saves exactly the snapshot sent to AI and asks for another review if the write conflicts", async () => {
  const application = { talk_id: "talk", answers: { opening: "Original answer" } };
  mocked.from.mockImplementation((table: string) => query(table === "applications" ? application : null));
  mocked.ai.mockImplementation(async () => {
    application.answers = { opening: "Concurrent edit" };
    return { ok: true, result: { output: { scores: [] } } };
  });
  mocked.rpc.mockImplementation(async (name: string) => ({ data: name === "application_readiness_context" ? "event-and-form-v1" : false, error: null }));
  expect(await checkReadiness("app")).toMatchObject({ ok: false, code: "ANSWERS_CHANGED" });
  expect(mocked.ai).toHaveBeenCalledWith("readiness_review", expect.objectContaining({
    vars: expect.objectContaining({ answers_json: '{"opening":"Original answer"}' }),
  }));
  expect(mocked.rpc).toHaveBeenCalledWith("save_application_readiness", expect.objectContaining({
    p_application: "app", p_user: "member", p_answers: { opening: "Original answer" }, p_context: "event-and-form-v1",
  }));
});

it("NEW-5 reads the requirements revision before the event it evaluates, and stops if it cannot", async () => {
  const order: string[] = [];
  mocked.from.mockImplementation((table: string) => { order.push(table); return query(table === "applications" ? { talk_id: "talk", answers: {} } : null); });
  mocked.rpc.mockImplementation(async (name: string) => { order.push(name); return { data: name === "application_readiness_context" ? "v1" : true, error: null }; });
  mocked.ai.mockImplementation(async () => { order.push("model"); return { ok: true, result: { output: { scores: [] } } }; });
  expect(await checkReadiness("app")).toMatchObject({ ok: true });
  expect(order[0]).toBe("application_readiness_context");
  expect(order.indexOf("applications")).toBeLessThan(order.indexOf("model"));
  expect(order.at(-1)).toBe("save_application_readiness");
  mocked.ai.mockClear();
  mocked.rpc.mockResolvedValue({ data: null, error: { message: "down" } });
  expect(await checkReadiness("app")).toMatchObject({ ok: false, code: "CHECK_FAILED" });
  expect(mocked.ai).not.toHaveBeenCalled();
});

it("BUG-19 Today loads the same follow-up inputs as the application detail", async () => {
  const applications = query([{
    id: "app", status: "applied", applied_at: "2026-11-10", follow_up_at: "2026-11-24",
    follow_up_sent_at: "2026-11-25", decision_date: "2026-11-23", no_enquiries: true,
    events: { name: "TEDx", form_url: "https://example.com/form" },
  }]);
  mocked.from.mockImplementation((table) => table === "applications" ? applications : query(null));
  mocked.rpc.mockReturnValue(query(null));
  const talk = { id: "talk", path: "apply", stage: "apply", slot_minutes: 10 } as Talk;
  const journey = await loadJourneyInput("member", talk);
  expect(applications.select).toHaveBeenCalledWith(expect.stringContaining("follow_up_sent_at, decision_date, no_enquiries"));
  expect(journey.applications[0]).toMatchObject({
    status: "applied", followUpSentAt: "2026-11-25", decisionDate: "2026-11-23", noEnquiries: true, hasPublicForm: true,
  });
});

it("BUG-20 keeps the database's Spark order and ignores member-only filters carried in the URL", async () => {
  const rows = ["best", "second", "weak"].map((id) => ({ id, name: id, application_status: "open", application_deadline: null, deadline_time: null, theme_history: [] }));
  mocked.from.mockImplementation(() => query(null));
  mocked.rpc.mockImplementation(async (name: string) => ({ data: name === "spark_event_preview" ? rows : false, error: null }));
  const finder = await loadFinder("member", "talk", { deadlineWithin: 14, slot: 18, local: true, country: "US" }, new Date("2026-12-23"));
  expect(finder.apply.map((match) => match.eventId)).toEqual(["best", "second", "weak"]);
  expect(finder.events.map((row) => row.id)).toEqual(["best", "second", "weak"]);
  expect(finder.events.every((event) => event.application_deadline === null && event.deadline_time === null)).toBe(true);
  expect(finder.matches.size).toBe(0);   // no score or deadline-derived explanation reaches a Spark card
});

const reviewId = "12345678-abcd-4000-8000-123456789012";
const applicationId = "abcdefab-abcd-4000-8000-123456789012";
it("BUG-21 starts a reference-only review and displays the stored snapshot even after the draft disappears", async () => {
  const review = { id: reviewId, status: "in_progress", due_at: "2026-12-30", submission_reference_text: "opening: frozen draft" };
  const existing = query({ status: "purchased" });
  const submit = query(review);
  const adminList = query([review]);
  mocked.from.mockReturnValueOnce(existing).mockReturnValueOnce(submit).mockReturnValueOnce(adminList);
  const request = new Request("https://example.com", { method: "POST", body: JSON.stringify({ application_id: applicationId }) });
  const response = await submitReview(request, { params: Promise.resolve({ reviewId }) });
  expect(response.status).toBe(200);
  expect(submit.update).toHaveBeenCalledWith(expect.objectContaining({ application_id: applicationId, status: "in_progress", submission_text: "" }));
  expect(submit.eq).toHaveBeenCalledWith("status", "purchased");
  const result = await (await listReviews()).json();
  expect(result.reviews[0].submission_reference_text).toBe("opening: frozen draft");
  expect(adminList.select).toHaveBeenCalledExactlyOnceWith("*");
  expect(mocked.from.mock.calls.every(([table]) => table === "reviews")).toBe(true);
});

it("NEW-6 explains an empty reference instead of starting the review", async () => {
  mocked.from.mockReturnValueOnce(query({ status: "purchased" })).mockReturnValueOnce(query(null, { message: "SUBMISSION_EMPTY", code: "23514" }));
  const request = new Request("https://example.com", { method: "POST", body: JSON.stringify({ application_id: applicationId }) });
  const response = await submitReview(request, { params: Promise.resolve({ reviewId }) });
  expect(response.status).toBe(400);
  expect(await response.json()).toMatchObject({ error: "SUBMISSION_REQUIRED", message: expect.stringContaining("nothing to read yet") });
});

it("BUG-27 requests a deterministic page of untagged events directly, including beyond the first 200 catalogue rows", async () => {
  const ids = Array.from({ length: 230 }, (_, i) => `event-${String(i).padStart(3, "0")}`);
  const untagged = ids.slice(200);
  const selection = query(null);
  selection.limit.mockImplementation((limit: number) => query(
    (selection.is.mock.calls.some(([field, value]) => field === "event_topics" && value === null) ? untagged : ids)
      .slice(0, limit).map((id) => ({ id, name: id, theme: "health" })),
  ));
  const tags = query(null);
  mocked.from.mockImplementation((table: string) => table === "events" ? selection : tags);
  mocked.ai.mockResolvedValue({ ok: true, result: { output: { tags: ["health"] } } });
  expect(await suggestTags(2)).toMatchObject({ ok: true, data: { tagged: 2, tried: 2, failed: 0 } });
  expect(selection.select).toHaveBeenCalledWith(expect.stringContaining("event_topics()"));
  expect(selection.order).toHaveBeenCalledWith("id");
  expect(selection.limit).toHaveBeenCalledWith(2);
  expect(tags.select).not.toHaveBeenCalled();
  expect(tags.upsert.mock.calls.map(([rows]) => rows[0].event_id)).toEqual(untagged.slice(0, 2));
});

it("BUG-27 records an unusable suggestion so the event leaves the queue, and keeps failures retryable", async () => {
  const selection = query([
    { id: "no-match", name: "A", theme: "Unknown", theme_history: [] },
    { id: "ai-down", name: "B", theme: "Health", theme_history: [] },
    { id: "match", name: "C", theme: "Health", theme_history: [] },
  ]);
  const tags = query(null);
  mocked.from.mockImplementation((table: string) => table === "events" ? selection : tags);
  mocked.ai.mockResolvedValueOnce({ ok: true, result: { output: { tags: ["not in the list"] } } })
    .mockResolvedValueOnce({ ok: false, code: "MODEL_FAILED" })
    .mockResolvedValueOnce({ ok: true, result: { output: { tags: ["Health"] } } });
  mocked.rpc.mockResolvedValue({ data: true, error: null });
  expect(await suggestTags(3)).toMatchObject({ ok: true, data: { tagged: 1, tried: 3, failed: 1 } });
  expect(selection.is).toHaveBeenCalledWith("tag_no_match_input", null);
  expect(mocked.rpc).toHaveBeenCalledExactlyOnceWith("record_event_tag_no_match", { p_event: "no-match", p_theme: "Unknown", p_history: [] });
});
