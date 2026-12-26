import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { GET as runReminders } from "@/app/api/cron/reminders/route";
import { daysLeft } from "@/lib/email/send";

// The daily run: a failing step is reported and named, the other steps still run, and the answer is still 500 so
// monitoring sees it. Deadline reminders say the real number of days left, whatever milestone the database returns.

const mocks = vi.hoisted(() => ({
  rpcs: {} as Record<string, { data: unknown; error: unknown }>, rpcThrows: {} as Record<string, boolean>, rpcCalls: [] as string[],
  inserts: [] as { table: string; row: any }[], insertError: {} as Record<string, { message: string } | undefined>,
  sent: [] as { to: string; subject: string; text: string; kind: string; idempotencyKey?: string }[], sendThrows: false,
  reportError: vi.fn(),
}));
vi.mock("@/lib/security/cron", () => ({ cronAuthorized: () => true }));
vi.mock("@/lib/errors/report", () => ({ reportError: mocks.reportError }));
vi.mock("@/lib/email/recipient", () => ({ memberEmail: async (_db: unknown, id: string) => `${id}@example.org` }));
vi.mock("@/lib/email/notify", () => ({ notifyMember: async () => ({ sent: true }), notifyReviewReady: async () => ({ sent: true }) }));
vi.mock("@/lib/email/send", async (load) => ({
  ...await load<typeof import("@/lib/email/send")>(),
  sendMail: async (_db: unknown, m: any) => { if (mocks.sendThrows) throw new Error("mail service down"); mocks.sent.push(m); return { ok: true }; },
}));
vi.mock("@/lib/supabase/admin", () => ({
  supabaseAdmin: () => ({
    rpc: (name: string) => {
      mocks.rpcCalls.push(name);
      if (mocks.rpcThrows[name]) throw new Error(`${name} exploded`);
      return Promise.resolve(mocks.rpcs[name] ?? { data: [], error: null });
    },
    from(table: string) {
      const b: any = { select: () => b, eq: () => b, gt: () => b, lte: () => b, limit: () => b, maybeSingle: () => Promise.resolve({ data: null, error: null }),
        insert: (row: any) => { mocks.inserts.push({ table, row }); return Promise.resolve({ error: mocks.insertError[table] ?? null }); },
        then: (resolve: any, reject: any) => Promise.resolve({ data: [], error: null }).then(resolve, reject) };
      return b;
    },
  }),
}));

const run = () => runReminders(new Request("https://example.org/api/cron/reminders"));
const due = (over: Record<string, unknown> = {}) => ({ user_id: "u1", event_id: "e1", event_name: "TEDxLeeds", deadline: "2026-12-30", days_before: 7, ...over });

beforeEach(() => {
  vi.useFakeTimers({ toFake: ["Date"] }); vi.setSystemTime(new Date("2026-12-25T09:00:00Z"));
  mocks.rpcs = { mark_follow_ups_due: { data: 2, error: null } }; mocks.rpcThrows = {}; mocks.rpcCalls = []; mocks.inserts = []; mocks.insertError = {}; mocks.sent = []; mocks.sendThrows = false; mocks.reportError.mockReset();
});
afterEach(() => vi.useRealTimers());

describe("one failing step does not end the run", () => {
  it("a failed mark_follow_ups_due is reported and named, and the deadline reminders still go out", async () => {
    mocks.rpcs.mark_follow_ups_due = { data: null, error: { message: "promotion failed" } };
    mocks.rpcs.deadline_reminders_due = { data: [due()], error: null };
    const res = await run();
    expect(res.status).toBe(500);
    expect((await res.json()).error).toContain("mark_follow_ups_due");
    expect(mocks.sent).toHaveLength(1);
    expect(mocks.rpcCalls).toEqual(expect.arrayContaining(["deadline_reminders_due", "reapply_reminders_due", "script_deadline_reminders_due", "event_open_alerts_due", "review_ready_notices_due"]));
    expect(mocks.reportError).toHaveBeenCalledWith(expect.any(Error), "mark_follow_ups_due");
  });

  it("a failed deadline_reminders_due is reported and named, and every later step still runs", async () => {
    mocks.rpcs.deadline_reminders_due = { data: null, error: { message: "relation missing" } };
    const res = await run();
    expect(res.status).toBe(500);
    const body = await res.json();
    expect(body.error).toBe("deadline_reminders_due: relation missing");
    expect(mocks.rpcCalls).toEqual(expect.arrayContaining(["reapply_reminders_due", "script_deadline_reminders_due", "event_open_alerts_due", "review_ready_notices_due"]));
    expect(mocks.reportError).toHaveBeenCalledWith(expect.any(Error), "deadline_reminders_due");
    expect(body.followUpsPromoted).toBe(2);
  });

  it("an exception thrown by one step is caught, reported and named, and the next steps run", async () => {
    mocks.rpcThrows.mark_follow_ups_due = true;
    mocks.rpcs.deadline_reminders_due = { data: [due()], error: null };
    const res = await run();
    expect(res.status).toBe(500);
    expect((await res.json()).error).toContain("mark_follow_ups_due");
    expect(mocks.sent).toHaveLength(1);
    expect(mocks.reportError).toHaveBeenCalled();
  });

  it("a mail service that throws on a deadline reminder fails that step only", async () => {
    mocks.rpcs.deadline_reminders_due = { data: [due()], error: null };
    mocks.sendThrows = true;
    const res = await run();
    expect(res.status).toBe(500);
    expect((await res.json()).error).toContain("deadline_reminders_due");
    expect(mocks.rpcCalls).toContain("review_ready_notices_due");
  });

  it("a quiet run is still a 200", async () => {
    expect((await run()).status).toBe(200);
  });
});

describe("deadline reminders say the real days left", () => {
  it("a milestone reminder that runs late names the real days, and keeps the key and the log on the milestone", async () => {
    mocks.rpcs.deadline_reminders_due = { data: [due({ days_before: 7, deadline: "2026-12-30" })], error: null };
    await run();
    expect(mocks.sent[0].subject).toBe("TEDxLeeds: application deadline in 5 days");
    expect(mocks.sent[0].text).toContain("is in 5 days, on December 30, 2026");
    expect(mocks.sent[0].kind).toBe("deadline_7d");
    expect(mocks.sent[0].idempotencyKey).toBe("deadline-reminder:u1:e1:7:2026-12-30");
    expect(mocks.inserts).toEqual([{ table: "reminder_log", row: { user_id: "u1", event_id: "e1", days_before: 7, deadline: "2026-12-30" } }]);
  });

  it("0 days is today and 1 day is tomorrow", async () => {
    mocks.rpcs.deadline_reminders_due = { data: [due({ days_before: 3, deadline: "2026-12-25" }), due({ user_id: "u2", days_before: 3, deadline: "2026-12-26" })], error: null };
    await run();
    expect(mocks.sent.map((m) => m.subject)).toEqual(["TEDxLeeds: application deadline today", "TEDxLeeds: application deadline tomorrow"]);
  });

  it("daysLeft counts whole UTC days and never goes below zero", () => {
    const now = new Date("2026-12-25T23:59:00Z");
    expect(daysLeft("2026-12-26", now)).toBe(1);
    expect(daysLeft("2026-12-25", now)).toBe(0);
    expect(daysLeft("2026-12-20", now)).toBe(0);
    expect(daysLeft("2027-01-08", now)).toBe(14);
  });

  it("a reminder that was sent but could not be logged is reported", async () => {
    mocks.rpcs.deadline_reminders_due = { data: [due()], error: null };
    mocks.insertError.reminder_log = { message: "disk full" };
    const res = await run();
    expect(mocks.sent).toHaveLength(1);
    expect(mocks.reportError).toHaveBeenCalledWith(expect.objectContaining({ message: "disk full" }), "reminder_log", { days: 7 });
    expect(res.status).toBe(200);
  });
});
