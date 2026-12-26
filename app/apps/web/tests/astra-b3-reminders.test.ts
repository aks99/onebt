import { beforeEach, describe, expect, it, vi } from "vitest";
import { GET as runReminders } from "@/app/api/cron/reminders/route";
import { deadlineReminderText, reapplyReminderText, scriptDeadlineReminderText } from "@/lib/email/send";

// ASTRA-21: the two reminders the screens promise (re-apply after a decline, and a week before the date an organizer
// asked for the script) are sent by the daily run, once per date, and logged only when the send succeeded.
// Since migration 34 each reminder is claimed in the database before it is sent and the claim is ended afterwards
// (claim_member_reminder, finish_member_reminder); the fake below keeps the claims and the log the way those do.

const mocks = vi.hoisted(() => ({
  rpcs: {} as Record<string, { data: unknown; error: unknown }>, rpcCalls: [] as string[],
  claims: new Set<string>(), log: [] as { kind: string; subject_id: string; due_on: string; user_id: string }[],
  inserts: [] as { table: string; row: any }[], insertError: {} as Record<string, { message: string; code?: string } | undefined>,
  emails: {} as Record<string, string | null>, sent: [] as { to: string; subject: string; text: string; kind: string; userId: string }[], sendFails: [] as string[],
  notices: [] as string[], reportError: vi.fn(), authorized: { current: true },
}));
vi.mock("@/lib/security/cron", () => ({ cronAuthorized: () => mocks.authorized.current }));
vi.mock("@/lib/errors/report", () => ({ reportError: mocks.reportError }));
vi.mock("@/lib/email/recipient", () => ({ memberEmail: async (_db: unknown, userId: string) => mocks.emails[userId] ?? null }));
vi.mock("@/lib/email/notify", () => ({ notifyMember: async (_db: unknown, userId: string) => { mocks.notices.push(userId); return { sent: true }; } }));
vi.mock("@/lib/email/send", async (load) => ({
  ...await load<typeof import("@/lib/email/send")>(),
  sendMail: async (_db: unknown, m: { to: string; subject: string; text: string; kind: string; userId: string }) => { if (mocks.sendFails.includes(m.to)) return { ok: false, error: "bounced" }; mocks.sent.push(m); return { ok: true }; },
}));
vi.mock("@/lib/supabase/admin", () => ({
  supabaseAdmin: () => ({
    rpc: (name: string, args?: { p_kind: string; p_subject: string; p_due: string; p_user: string; p_sent?: boolean }) => {
      mocks.rpcCalls.push(name);
      if (mocks.rpcs[name]) return Promise.resolve(mocks.rpcs[name]);
      const key = args ? `${args.p_kind}:${args.p_subject}:${args.p_due}` : "";
      if (name === "claim_member_reminder") {
        const free = !mocks.claims.has(key) && !mocks.log.some((r) => `${r.kind}:${r.subject_id}:${r.due_on}` === key);
        if (free) mocks.claims.add(key);
        return Promise.resolve({ data: free, error: null });
      }
      if (name === "finish_member_reminder") {
        if (args!.p_sent) mocks.log.push({ kind: args!.p_kind, subject_id: args!.p_subject, due_on: args!.p_due, user_id: args!.p_user });
        mocks.claims.delete(key);
        return Promise.resolve({ data: null, error: null });
      }
      return Promise.resolve({ data: [], error: null });
    },
    from(table: string) {
      const result = { data: table === "memberships" ? [{ user_id: "trial-1", trial_ends_at: "2026-12-24T00:00:00Z" }] : null, error: null as unknown };
      const b: any = { select: () => b, eq: () => b, gt: () => b, lte: () => b, limit: () => b, maybeSingle: () => Promise.resolve({ data: { founding_seats_remaining: 3 }, error: null }),
        insert: (row: any) => { mocks.inserts.push({ table, row }); return Promise.resolve({ error: mocks.insertError[table] ?? null }); },
        then: (resolve: (v: unknown) => unknown, reject: (e: unknown) => unknown) => Promise.resolve(result).then(resolve, reject) };
      return b;
    },
  }),
}));

const run = () => runReminders(new Request("https://example.org/api/cron/reminders"));
const reapplyRow = { user_id: "u1", application_id: "app-1", event_name: "TEDxPune", reapply_at: "2026-12-20" };
const scriptRow = { user_id: "u2", script_id: "script-1", talk_title: "The stop rule", deadline: "2026-12-28" };
const logged = () => mocks.log;

beforeEach(() => {
  mocks.rpcs = { mark_follow_ups_due: { data: 0, error: null } }; mocks.rpcCalls = []; mocks.inserts = []; mocks.insertError = {}; mocks.claims = new Set(); mocks.log = [];
  mocks.emails = { u1: "u1@example.org", u2: "u2@example.org" }; mocks.sent = []; mocks.sendFails = []; mocks.notices = []; mocks.reportError.mockReset(); mocks.authorized.current = true;
  process.env.NEXT_PUBLIC_SITE_URL = "https://onebigtalk.test";
});

describe("ASTRA-21 the promised reminders are sent and recorded", () => {
  it("a due re-apply reminder and a due script deadline each produce one send and one log row", async () => {
    mocks.rpcs.reapply_reminders_due = { data: [reapplyRow], error: null };
    mocks.rpcs.script_deadline_reminders_due = { data: [scriptRow], error: null };
    const res = await run();
    expect(res.status).toBe(200);
    expect(await res.json()).toMatchObject({ reapply: { due: 1, sent: 1, failed: 0, noAddress: 0 }, scriptDeadlines: { due: 1, sent: 1, failed: 0, noAddress: 0 }, trialNotices: 1 });
    expect(mocks.rpcCalls).toEqual(["mark_follow_ups_due", "deadline_reminders_due", "reapply_reminders_due", "claim_member_reminder", "finish_member_reminder",
      "script_deadline_reminders_due", "claim_member_reminder", "finish_member_reminder", "event_open_alerts_due", "review_ready_notices_due"]);
    expect(mocks.sent.map((m) => [m.to, m.kind, m.userId])).toEqual([["u1@example.org", "reapply_reminder", "u1"], ["u2@example.org", "script_deadline_reminder", "u2"]]);
    expect(mocks.sent[0].subject).toBe("TEDxPune: time to look at applying again");
    expect(mocks.sent[1].text).toContain('"The stop rule" by December 28, 2026');
    expect(mocks.sent[1].text).toContain("https://onebigtalk.test/write/script");
    // One row per reminder and date: the key the due queries read to leave it out next time.
    expect(logged()).toEqual([
      { kind: "reapply", subject_id: "app-1", due_on: "2026-12-20", user_id: "u1" },
      { kind: "script_deadline", subject_id: "script-1", due_on: "2026-12-28", user_id: "u2" },
    ]);
  });
  it("a failed send writes no log, so the reminder is tried again on the next run", async () => {
    mocks.rpcs.reapply_reminders_due = { data: [reapplyRow, { ...reapplyRow, user_id: "u2", application_id: "app-2" }], error: null };
    mocks.sendFails = ["u1@example.org"];
    const res = await run();
    expect(await res.json()).toMatchObject({ reapply: { due: 2, sent: 1, failed: 1, noAddress: 0 } });
    expect(logged()).toEqual([{ kind: "reapply", subject_id: "app-2", due_on: "2026-12-20", user_id: "u2" }]);
  });
  it("a member with no address is counted and not logged", async () => {
    mocks.rpcs.script_deadline_reminders_due = { data: [{ ...scriptRow, user_id: "gone" }], error: null };
    expect(await (await run()).json()).toMatchObject({ scriptDeadlines: { due: 1, sent: 0, failed: 0, noAddress: 1 } });
    expect(logged()).toEqual([]); expect(mocks.sent).toEqual([]);
  });
  it.each(["reapply_reminders_due", "script_deadline_reminders_due"])("an error from %s makes the run fail with 500, after the rest of the run was done", async (rpc) => {
    mocks.rpcs.reapply_reminders_due = { data: [reapplyRow], error: null };
    mocks.rpcs.script_deadline_reminders_due = { data: [scriptRow], error: null };
    mocks.rpcs[rpc] = { data: null, error: { message: "function unavailable" } };
    const res = await run();
    expect(res.status).toBe(500);
    const body = await res.json();
    expect(body.error).toBe("function unavailable");
    // The other reminder and the trial notices were not held back by the one that failed.
    expect(mocks.sent).toHaveLength(1); expect(mocks.notices).toEqual(["trial-1"]); expect(body.trialNotices).toBe(1);
  });
  it("a sent reminder that could not be recorded is reported; one that is already recorded is not sent again", async () => {
    mocks.rpcs.reapply_reminders_due = { data: [reapplyRow], error: null };
    mocks.rpcs.finish_member_reminder = { data: null, error: { message: "insert failed" } };
    expect((await run()).status).toBe(200);
    expect(mocks.sent).toHaveLength(1);
    expect(mocks.reportError).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({ message: "insert failed" }), "member_reminder_log", { kind: "reapply" });
    mocks.reportError.mockReset(); mocks.sent = []; delete mocks.rpcs.finish_member_reminder; mocks.claims = new Set();
    // Recorded by another run in the meantime: the claim is refused, so nothing is sent and nothing is reported.
    mocks.log = [{ kind: "reapply", subject_id: "app-1", due_on: "2026-12-20", user_id: "u1" }];
    expect(await (await run()).json()).toMatchObject({ reapply: { due: 1, sent: 0, failed: 0, skipped: 1 } });
    expect(mocks.sent).toEqual([]); expect(mocks.reportError).not.toHaveBeenCalled();
  });
  it("nothing due sends nothing, and an unauthorized caller reaches nothing", async () => {
    expect(await (await run()).json()).toMatchObject({ reapply: { due: 0, sent: 0, failed: 0, noAddress: 0 }, scriptDeadlines: { due: 0, sent: 0, failed: 0, noAddress: 0 } });
    expect(logged()).toEqual([]);
    mocks.authorized.current = false; mocks.rpcCalls = [];
    expect((await run()).status).toBe(401); expect(mocks.rpcCalls).toEqual([]);
  });
});

describe("ASTRA-21 the reminder copy", () => {
  const site = "https://onebigtalk.test";
  it("the re-apply reminder names the event, says why it was sent and promises no dates", () => {
    const m = reapplyReminderText("TEDxPune", site);
    expect(m.subject).toBe("TEDxPune: time to look at applying again");
    expect(m.text).toContain("you asked for a reminder before their next cycle");
    expect(m.text).toContain(`${site}/find/applications`);
    expect(m.text).toContain("We do not know the new dates until the organizer publishes them.");
  });
  it("the script reminder gives the date and how far away it is", () => {
    expect(scriptDeadlineReminderText("The stop rule", "2026-12-28", site, "2026-12-21")).toMatchObject({ subject: "Your script is due to the organizer in 7 days" });
    expect(scriptDeadlineReminderText("The stop rule", "2026-12-28", site, "2026-12-27").subject).toBe("Your script is due to the organizer tomorrow");
    const today = scriptDeadlineReminderText(null, "2026-12-28", site, "2026-12-28");
    expect(today.subject).toBe("Your script is due to the organizer today");
    expect(today.text).toContain("the script of your talk by December 28, 2026. That is today.");
    expect(today.text).toContain(`${site}/write/script`);
  });
  it("keeps the house style: no exclamation marks, no promises", () => {
    for (const m of [reapplyReminderText("TEDxPune", site), scriptDeadlineReminderText("The stop rule", "2026-12-28", site, "2026-12-21"), deadlineReminderText("TEDxPune", "2026-12-28", 7, site)]) {
      expect(`${m.subject} ${m.text}`).not.toMatch(/!|guarantee|will be chosen/i);
    }
  });
});
