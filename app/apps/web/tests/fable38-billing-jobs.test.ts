import { beforeEach, describe, expect, it, vi } from "vitest";
import type { SupabaseClient } from "@supabase/supabase-js";

// Fable 5.2 Max audit: P1-H1 (a pause and a prepaid renewal), P2-H1 (the watch emails), P2-M5 (the sheet and what a person
// set) and P2-M6 (a returned review is announced). The database side is in packages/db/tests/fable_audit_0038_checks.sql.

const mocks = vi.hoisted(() => ({
  user: { current: { id: "admin-1", email: "admin@example.org" } as { id: string; email: string } | null },
  role: { current: "admin" }, from: vi.fn(), rpc: vi.fn(), reportError: vi.fn(), portal: vi.fn(),
  sent: [] as { to: string; subject: string; text: string; kind: string; userId: string; idempotencyKey: string }[], sendOk: true,
}));
vi.mock("stripe", () => ({ default: class { billingPortal = { sessions: { create: mocks.portal } }; } }));
vi.mock("@/lib/supabase/admin", () => ({ supabaseAdmin: () => ({ from: mocks.from, rpc: mocks.rpc }) }));
vi.mock("@/lib/supabase/server", () => ({ currentUser: async () => mocks.user.current }));
vi.mock("@/lib/roles", () => ({ currentRole: async () => ({ role: mocks.role.current }) }));
vi.mock("@/lib/errors/report", () => ({ reportError: mocks.reportError }));
vi.mock("@/lib/analytics/server", () => ({ track: vi.fn(), trackLater: vi.fn() }));
vi.mock("@/lib/security/cron", () => ({ cronAuthorized: () => true }));
vi.mock("@/lib/email/recipient", () => ({ memberEmail: async (_db: unknown, id: string) => (id === "gone" ? null : `${id}@example.org`), alreadySent: async () => true }));
vi.mock("@/lib/email/send", async (load) => ({ ...await load<typeof import("@/lib/email/send")>(), sendMail: async (_db: unknown, m: never) => { if (!mocks.sendOk) return { ok: false }; mocks.sent.push(m); return { ok: true }; } }));

import { POST as openPortal } from "@/app/api/billing/portal/route";
import { GET as runReminders } from "@/app/api/cron/reminders/route";
import { POST as fulfil } from "@/app/api/admin/reviews/[reviewId]/fulfill/route";
import { createPlanCheckoutWith, type CheckoutDeps } from "@/lib/billing/checkout";
import { PauseError, pausePlanWith, type PauseDeps } from "@/lib/billing/pause";
import { addMonths, pauseChoices, pauseCoversRenewal } from "@/lib/billing/pause-rules";
import type { SubscriptionMirror } from "@/lib/billing/webhook";
import { diffCall, type KeptField } from "@/lib/catalogue/diff";
import { runImport } from "@/lib/catalogue/import";
import type { CallRecord } from "@/lib/catalogue/normalize";
import { eventOpenText } from "@/lib/email/send";

const now = new Date("2026-12-24T12:00:00Z");
beforeEach(() => {
  for (const m of [mocks.from, mocks.rpc, mocks.reportError, mocks.portal]) m.mockReset();
  mocks.sent = []; mocks.sendOk = true; mocks.role.current = "admin";
  process.env.NEXT_PUBLIC_SITE_URL = "https://onebigtalk.test";
});

describe("P1-H1: a pause never covers a six- or twelve-month renewal", () => {
  const live = (over: Partial<SubscriptionMirror>): SubscriptionMirror => ({ id: "sub_1", user_id: "u1", stripe_customer_id: "cus_1", status: "active", plan: "founding", billing_period: "twelve_month", founding_price: true,
    price_id: "p", amount_cents: 14700, current_period_end: "2027-01-10T00:00:00.000Z", cancel_at: null, canceled_at: null, last_event_created: null, paused_until: null, ...over });
  const deps = (sub: SubscriptionMirror, claim: { status: string; renews_at?: string } = { status: "ok" }) => {
    const calls: string[] = [];
    const d: PauseDeps = { storedSubscription: async () => ({ id: "sub_1", founding: true }), readSubscription: async () => sub, claimPause: async () => { calls.push("claim"); return claim; }, releaseClaim: async () => {},
      setPause: async (s, at) => { calls.push("set"); return { ...s, paused_until: at?.toISOString() ?? null }; }, project: async () => { calls.push("store"); }, reportProblem: () => {} };
    return { d, calls };
  };
  it.each(["six_month", "twelve_month"] as const)("%s: refused before the database or Stripe is asked, with the renewal day", async (billing_period) => {
    const { d, calls } = deps(live({ billing_period }));
    const err = await pausePlanWith(d, "u1", 1, now).catch((e) => e);
    expect(err).toBeInstanceOf(PauseError); expect(err.code).toBe("RENEWAL_IN_PAUSE"); expect(err.message).toContain("January 10, 2027");
    expect(calls).toEqual(["store"]);
  });
  it("the database has the last word when its copy says otherwise", async () => {
    const { d, calls } = deps(live({ current_period_end: "2027-11-01T00:00:00Z" }), { status: "RENEWAL_IN_PAUSE", renews_at: "2027-01-05T00:00:00Z" });
    await expect(pausePlanWith(d, "u1", 1, now)).rejects.toMatchObject({ code: "RENEWAL_IN_PAUSE", message: expect.stringContaining("January 5, 2027") });
    expect(calls).not.toContain("set");
  });
  it("a prepaid plan can pause well before its renewal, and a monthly plan over it", async () => {
    for (const sub of [live({ current_period_end: "2027-09-01T00:00:00Z" }), live({ billing_period: "monthly" })]) {
      const { d, calls } = deps(sub);
      expect((await pausePlanWith(d, "u1", 3, now)).pausedUntil).toBe(addMonths(now, 3).toISOString()); expect(calls).toContain("set");
    }
  });
  it("the plan page offers only the lengths that end a day before the renewal", () => {
    expect(pauseChoices("twelve_month", "2027-02-20T00:00:00Z", now)).toEqual([1]);
    expect(pauseChoices("six_month", "2027-01-25T11:00:00Z", now)).toEqual([]);
    expect(pauseChoices("six_month", null, now)).toEqual([]);
    expect(pauseChoices("monthly", "2027-01-10T00:00:00Z", now)).toEqual([1, 2, 3]);
    expect(pauseCoversRenewal(undefined, "2027-01-10T00:00:00Z", addMonths(now, 1))).toBe(true);   // an unknown period is treated as prepaid
  });

  const portalFor = (row: Record<string, unknown>) => {
    mocks.from.mockReturnValue({ select: () => ({ eq: () => ({ order: async () => ({ data: [{ id: "sub_1", stripe_customer_id: "cus_1", status: "active", paused_until: null, cancel_at: null, ...row }] }) }) }) });
    mocks.portal.mockResolvedValue({ url: "https://billing.stripe.test/s" });
    return openPortal(new Request("https://onebigtalk.test/api/billing/portal", { method: "POST" }));
  };
  it("while paused, Stripe's portal opens for canceling or the card only, never for a change of period", async () => {
    const later = new Date(Date.now() + 86400000 * 20).toISOString();
    expect((await portalFor({ paused_until: later })).status).toBe(200);
    expect(mocks.portal.mock.calls[0][0].flow_data).toEqual({ type: "subscription_cancel", subscription_cancel: { subscription: "sub_1" } });
    await portalFor({ paused_until: later, cancel_at: later });
    expect(mocks.portal.mock.calls[1][0].flow_data).toEqual({ type: "payment_method_update" });
    await portalFor({});
    expect(mocks.portal.mock.calls[2][0]).not.toHaveProperty("flow_data");
  });
  it("a member whose voided renewal has run out is not sold a second subscription", async () => {
    const createSession = vi.fn();
    const d = { hasPaidPlan: async () => false, hasUnchargedRenewal: async () => true, hasFoundingGrace: async () => false, createSession } as unknown as CheckoutDeps;
    await expect(createPlanCheckoutWith(d, "u1", "u1@example.org", "monthly", "https://onebigtalk.test")).rejects.toMatchObject({ code: "RENEWAL_NOT_CHARGED" });
    expect(createSession).not.toHaveBeenCalled();
  });
});

// The claims and the log, the way claim_member_reminder and finish_member_reminder keep them.
function reminderDb(due: Record<string, unknown>) {
  const log = new Set<string>(), claims = new Set<string>();
  mocks.rpc.mockImplementation(async (name: string, a?: Record<string, string | boolean>) => {
    if (name in due) return due[name] as { data: unknown; error: unknown };
    const key = a ? `${a.p_kind}:${a.p_subject}:${a.p_due}` : "";
    if (name === "claim_member_reminder") { const free = !log.has(key) && !claims.has(key); if (free) claims.add(key); return { data: free, error: null }; }
    if (name === "finish_member_reminder") { if (a!.p_sent) log.add(key); claims.delete(key); return { data: true, error: null }; }
    return { data: [], error: null };
  });
  const b: Record<string, unknown> = {}; for (const m of ["select", "eq", "gt", "lte", "limit"]) b[m] = () => b;
  b.maybeSingle = async () => ({ data: null, error: null }); b.insert = async () => ({ error: null }); b.then = (done: (v: unknown) => unknown) => Promise.resolve({ data: [], error: null }).then(done);
  mocks.from.mockReturnValue(b);
  return log;
}
const run = async () => { const r = await runReminders(new Request("https://onebigtalk.test/api/cron/reminders")); return { status: r.status, body: await r.json() }; };

describe("P2-H1: the promise behind \"Tell me when it opens\"", () => {
  const row = { user_id: "u1", watch_id: "11111111-1111-1111-1111-111111111111", event_id: "e1", event_name: "TEDxLeeds", deadline: "2027-02-01", opened_on: "2026-12-24" };
  it("the daily run emails each watcher once, with one key per watch and opening", async () => {
    const log = reminderDb({ event_open_alerts_due: { data: [row, { ...row, user_id: "u2", watch_id: "22222222-2222-2222-2222-222222222222" }, { ...row, user_id: "gone", watch_id: "33333333-3333-3333-3333-333333333333" }], error: null } });
    expect((await run()).body.eventOpen).toEqual({ due: 3, sent: 2, failed: 0, noAddress: 1, skipped: 0 });
    expect(mocks.sent.map((m) => [m.to, m.kind])).toEqual([["u1@example.org", "event_open_reminder"], ["u2@example.org", "event_open_reminder"]]);
    expect(mocks.sent[0].idempotencyKey).toBe(`event_open-reminder:${row.watch_id}:2026-12-24`);
    expect(mocks.sent[0].text).toContain("https://onebigtalk.test/find/events/e1"); expect(mocks.sent[0].text).toContain("February 1, 2027");
    expect(log.size).toBe(2);
    // The same list again (another run at the same time): nothing goes out twice.
    expect((await run()).body.eventOpen).toMatchObject({ sent: 0, skipped: 2 }); expect(mocks.sent).toHaveLength(2);
  });
  it("a send that fails is not recorded and goes out on the next run", async () => {
    const log = reminderDb({ event_open_alerts_due: { data: [row], error: null } });
    mocks.sendOk = false; expect((await run()).body.eventOpen).toMatchObject({ sent: 0, failed: 1 }); expect(log.size).toBe(0);
    mocks.sendOk = true; expect((await run()).body.eventOpen).toMatchObject({ sent: 1 });
  });
  it("a list that cannot be read is a failed run", async () => {
    reminderDb({ event_open_alerts_due: { data: null, error: { message: "no function" } } });
    expect(await run()).toMatchObject({ status: 500, body: { error: "no function" } });
  });
  it("says when no deadline is known instead of naming one", () => {
    expect(eventOpenText("TEDxPune", "e2", null, "https://x.test").text).toContain("We do not have a deadline for it yet");
  });
});

describe("P2-M6: the member is told their review is ready", () => {
  const id = "0a0a0a0a-0000-0000-0000-000000000001";
  const review = { id, user_id: "u1", kind: "script_review", returned_at: "2026-12-24T15:00:00Z", status: "returned" };
  const send = () => fulfil(new Request("https://x.test", { method: "POST", body: JSON.stringify({ organizer_eyes: "One clear idea, and a story nobody else has to tell.", edits: [{ location: "Opening", before: "a", after: "b", reason: "Shorter is stronger." }, { location: "Middle", before: "c", after: "d", reason: "Say it once." }, { location: "End", before: "e", after: "f", reason: "End on the idea." }], next_step: "Practise the new opening aloud." }) }), { params: Promise.resolve({ reviewId: id }) });
  it("one email when it is returned, none when the same review is sent again", async () => {
    reminderDb({ fulfill_review: { data: { review, already: false }, error: null } });
    const res = await send();
    expect(res.status).toBe(200); expect(await res.json()).toMatchObject({ ok: true, emailed: true });
    expect(mocks.sent).toEqual([expect.objectContaining({ to: "u1@example.org", kind: "review_ready", subject: "Your script review is ready to read", idempotencyKey: `review-ready:${id}` })]);
    expect(mocks.sent[0].text).toContain("https://onebigtalk.test/reviews");
    expect(await (await send()).json()).toMatchObject({ ok: true, emailed: false }); expect(mocks.sent).toHaveLength(1);
  });
  it("a mail problem does not undo the review, and the daily run sends it", async () => {
    reminderDb({ fulfill_review: { data: { review, already: false }, error: null }, review_ready_notices_due: { data: [{ user_id: "u1", review_id: id, kind: "script_review", returned_on: "2026-12-24" }], error: null } });
    mocks.sendOk = false; expect(await (await send()).json()).toMatchObject({ ok: true, emailed: false });
    mocks.sendOk = true; expect((await run()).body.reviewNotices).toBe(1);
    expect((await run()).body.reviewNotices).toBe(0); expect(mocks.sent).toHaveLength(1);
  });
  it("a review that could not be saved sends nothing", async () => {
    reminderDb({ fulfill_review: { data: null, error: { message: "NOT_IN_PROGRESS" } } });
    expect((await send()).status).toBe(409); expect(mocks.sent).toEqual([]);
  });
});

describe("P2-M5: the sheet does not undo what a person set", () => {
  const fields = ["call_status", "deadline", "application_form_url", "deadline_raw", "status_seen_at"];
  const sheet = { call_id: "c1", call_status: "open", deadline: "2027-01-10", application_form_url: "https://old.test/form", deadline_raw: "10 January", curator_verified: true, confidence: 1 } as unknown as CallRecord;
  const call = { call_status: "open", deadline: "2027-01-10", application_form_url: "https://old.test/form", deadline_raw: "10 January", confidence: 1 };
  const event = { call_status: "closed", deadline: "2027-02-20", application_form_url: "https://new.test/form", deadline_raw: null };
  const set = { call_status: { value: "closed", by: "curator" }, deadline: { value: "2027-02-20", by: "organizer" }, application_form_url: { value: "https://new.test/form", by: "organizer" } };
  it("a verified row that still says what it said before changes nothing, and the report lists it", () => {
    const kept: KeptField[] = [];
    expect(diffCall("c1", sheet, event, call, fields, [], set, kept)).toEqual([]);
    expect(kept.map((k) => [k.field, k.kept, k.sheet, k.by])).toEqual([["call_status", "closed", "open", "curator"], ["application_form_url", "https://new.test/form", "https://old.test/form", "organizer"], ["deadline", "2027-02-20", "2027-01-10", "organizer"]]);
  });
  it("without anything set by a person the row publishes as before", () => {
    expect(diffCall("c1", sheet, event, call, fields).filter((i) => i.auto).map((i) => i.field)).toEqual(["call_status", "application_form_url", "deadline", "deadline_raw"]);
  });
  it("a new sheet value waits for a curator, even on a verified row; one refused before is not asked again", () => {
    const next = { ...sheet, deadline: "2027-03-05" } as CallRecord;
    expect(diffCall("c1", next, event, call, fields, [], set)).toEqual([expect.objectContaining({ field: "deadline", before: "2027-02-20", after: "2027-03-05", auto: false, callBefore: ["2027-01-10"] })]);
    expect(diffCall("c1", next, event, call, fields, [], { ...set, deadline: { ...set.deadline, sheet: "2027-03-05" } })).toEqual([]);
  });
  it("a sheet that has caught up brings the call in line by itself, verified or not", () => {
    const next = { ...sheet, deadline: "2027-02-20", deadline_raw: "20 February", curator_verified: false, confidence: 0.4 } as CallRecord;
    const items = diffCall("c1", next, event, call, fields, [], set);
    expect(items.find((i) => i.field === "deadline")).toMatchObject({ auto: true, after: "2027-02-20" });
    expect(items.map((i) => i.field)).toContain("deadline_raw");
  });
  it("a call a person opened that went stale does not fall back to closed", () => {
    const old = { ...sheet, call_status: "closed" } as CallRecord;
    const opened = { call_status: { value: "open", by: "organizer" } };
    const status = (row: CallRecord) => diffCall("c1", row, { ...event, call_status: "stale" }, { ...call, call_status: "closed" }, fields, [], opened).filter((i) => i.field === "call_status");
    expect(status(old)).toEqual([]);
    expect(status({ ...sheet } as CallRecord)).toEqual([expect.objectContaining({ auto: true, after: "open" })]);
  });
  it("something else changed the event since: the note no longer counts", () => {
    expect(diffCall("c1", sheet, { ...event, deadline: "2027-04-01" }, call, fields, [], set).find((i) => i.field === "deadline")).toMatchObject({ auto: true });
  });
  it("the whole sync: an approved claim, then Monday's sheet with the old deadline", async () => {
    const tables: Record<string, any> = {};
    const table = (data: unknown) => { const t: any = {}; for (const m of ["select", "eq", "in", "order", "limit", "update", "insert", "upsert"]) t[m] = vi.fn(() => t); t.single = async () => ({ data, error: null }); t.maybeSingle = t.single; t.then = (f: any) => Promise.resolve({ data: Array.isArray(data) ? data : [data], error: null }).then(f); return t; };
    const ev = { id: "ev-1", tedx_event_id: "x-1", application_status: "open", application_deadline: "2027-02-20", form_url: "https://old.test/form", curated_overrides: { application_deadline: { value: "2027-02-20", by: "organizer" } } };
    Object.assign(tables, { crawler_runs: table({ id: "run" }), events: table(ev), application_calls: table([{ id: "k", call_id: "x-1-2027", event_id: "ev-1", call_status: "open", deadline: "2027-01-10", application_form_url: "https://old.test/form" }]), import_diffs: table(null) });
    mocks.from.mockImplementation((n: string) => tables[n] ?? (tables[n] = table(null)));
    mocks.rpc.mockImplementation(async (n: string) => ({ data: n === "apply_call_import" ? "ok" : 0, error: null }));
    const row = { call_id: "x-1-2027", tedx_event_id: "x-1", call_status: "open", deadline: "2027-01-10", application_form_url: "https://old.test/form", curator_verified: "yes", confidence: "" };
    await runImport({ from: mocks.from, rpc: mocks.rpc } as unknown as SupabaseClient, { events: null, organizers: null, calls: { headers: Object.keys(row), rows: [row] } }, { kind: "csv_upload", sourceId: null, label: "t", actorId: null, now });
    const applied = mocks.rpc.mock.calls.filter(([n]) => n === "apply_call_import").map(([, a]) => a as { p_event_patch: Record<string, unknown>; p_call_patch: Record<string, unknown> });
    for (const a of applied) { expect(a.p_event_patch).not.toHaveProperty("application_deadline"); expect(a.p_call_patch).not.toHaveProperty("deadline"); }
    const report = tables.crawler_runs.update.mock.calls.map(([v]: [any]) => v.report).find(Boolean);
    expect(report.kept).toEqual([{ key: "x-1-2027", field: "deadline", kept: "2027-02-20", sheet: "2027-01-10", by: "organizer" }]);
  });
});
