import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { outputSchema } from "@onebigtalk/prompts";
import { generateOutline } from "@/app/(app)/write/actions";
import { GET as runReminders } from "@/app/api/cron/reminders/route";
import { runAiAction, type AiDeps, type AiResult, type CallRow, type FinishedCall, type Member, type UsageOutcome } from "@/lib/ai/runAiAction";
import { postOnboardingLanding, TOUR_TODAY_LANDING_SINCE } from "@/lib/onboarding/landing";

// Loop 3, Batch 2: the Codex recheck findings that are not about billing.
//   High 6, 7, 8 and Medium 3   one AI result is charged once, and the member is told the real charge
//   Medium 4                    a failed first outline generation never removes an outline another tab saved
//   Medium 5, 6, 9              database only (packages/db/tests/loop3_codex_recheck_checks.sql); the shape of the
//                               migration is checked at the end of this file
//   Medium 8                    a reminder claim is ended only by the run that holds it
//   Low 1                       the onboarding cutoff is compared to the nanosecond

const mocks = vi.hoisted(() => ({
  runAction: vi.fn(), client: { current: null as unknown },
  admin: { rpc: vi.fn(), calls: [] as { name: string; args: any }[] },
  sendMail: { current: (async () => ({ ok: true })) as (mail: { to: string }) => Promise<{ ok: boolean }> },
  reportError: vi.fn(),
}));
vi.mock("next/cache", () => ({ revalidatePath: vi.fn() }));
vi.mock("@/lib/analytics/server", () => ({ trackLater: vi.fn() }));
vi.mock("@/lib/errors/report", () => ({ reportError: mocks.reportError }));
vi.mock("@/lib/supabase/server", () => ({ currentUser: async () => ({ id: "member", email: "member@example.com" }), supabaseServer: async () => mocks.client.current }));
vi.mock("@/lib/supabase/admin", () => ({
  supabaseAdmin: () => ({
    rpc: (name: string, args?: unknown) => { mocks.admin.calls.push({ name, args }); return mocks.admin.rpc(name, args); },
    from: () => { const b: any = { select: () => b, eq: () => b, gt: () => b, lte: () => b, limit: () => b, insert: async () => ({ error: null }), maybeSingle: async () => ({ data: null, error: null }), then: (done: (v: unknown) => unknown) => Promise.resolve({ data: [], error: null }).then(done) }; return b; },
  }),
}));
vi.mock("@/lib/talks", () => ({ currentTalk: async () => ({ id: "talk", slot_minutes: 10, target_wpm: 150 }) }));
vi.mock("@/lib/ai/server", async (load) => ({ ...await load<typeof import("@/lib/ai/server")>(), runActionForUser: mocks.runAction }));
vi.mock("@/lib/security/cron", () => ({ cronAuthorized: () => true }));
vi.mock("@/lib/email/recipient", () => ({ memberEmail: async () => "u1@example.org" }));
vi.mock("@/lib/email/notify", () => ({ notifyMember: async () => ({ sent: false }) }));
vi.mock("@/lib/email/send", async (load) => ({ ...await load<typeof import("@/lib/email/send")>(), sendMail: (_db: unknown, mail: { to: string }) => mocks.sendMail.current(mail) }));

const read = (file: string) => readFileSync(resolve(process.cwd(), file), "utf8");

beforeEach(() => {
  vi.resetAllMocks();
  mocks.admin.calls = [];
  mocks.sendMail.current = async () => ({ ok: true });
});

// ---------------------------------------------------------------------------------------------------
// Low 1: the onboarding cutoff
// ---------------------------------------------------------------------------------------------------
describe("Low 1: the onboarding cutoff is compared to the nanosecond", () => {
  it("the cutoff stays parked, and a parked cutoff still sends everyone to /journey", () => {
    expect(TOUR_TODAY_LANDING_SINCE).toBe("SET-IN-STEP-0");
    expect(read("lib/onboarding/landing.ts")).toContain('export const TOUR_TODAY_LANDING_SINCE = "SET-IN-STEP-0";');
    for (const created of ["2023-03-04T10:00:00Z", "2026-12-24T09:00:00.123456789Z", "2031-01-01T00:00:00+00:00"]) {
      expect(postOnboardingLanding(created)).toBe("/journey");
      expect(postOnboardingLanding(created, "SET-IN-STEP-0")).toBe("/journey");
    }
  });

  it("an account made a few microseconds before a cutoff inside a millisecond lands on /journey", () => {
    // Half a millisecond past midnight. In milliseconds both sides read 00:00:00.000 and the account looked on time.
    const since = "2027-01-05T00:00:00.000500Z";
    expect(postOnboardingLanding("2027-01-05T00:00:00.000499Z", since)).toBe("/journey");
    expect(postOnboardingLanding("2027-01-05T00:00:00.000000Z", since)).toBe("/journey");
    expect(postOnboardingLanding("2027-01-05T00:00:00Z", since)).toBe("/journey");
    expect(postOnboardingLanding("2027-01-05T00:00:00.000500Z", since)).toBe("/today");
    expect(postOnboardingLanding("2027-01-05T00:00:00.000501Z", since)).toBe("/today");
    expect(postOnboardingLanding("2027-01-05T00:00:00.001Z", since)).toBe("/today");
  });

  it("all nine digits of the fraction count, on both sides", () => {
    const since = "2027-01-05T00:00:00.123456789Z";
    expect(postOnboardingLanding("2027-01-05T00:00:00.123456788Z", since)).toBe("/journey");
    expect(postOnboardingLanding("2027-01-05T00:00:00.123456Z", since)).toBe("/journey");       // microseconds, as Supabase writes them
    expect(postOnboardingLanding("2027-01-05T00:00:00.123Z", since)).toBe("/journey");
    expect(postOnboardingLanding("2027-01-05T00:00:00.123456789Z", since)).toBe("/today");
    expect(postOnboardingLanding("2027-01-05T00:00:00.12345679Z", since)).toBe("/today");        // .123456790
    expect(postOnboardingLanding("2027-01-05T00:00:00.123457Z", since)).toBe("/today");
    // A fraction is a fraction, not a count of digits: .5 is half a second, later than .123456789.
    expect(postOnboardingLanding("2027-01-05T00:00:00.5Z", since)).toBe("/today");
    expect(postOnboardingLanding("2027-01-05T00:00:00.05Z", since)).toBe("/journey");
  });

  it("the last nanosecond before a whole-second cutoff is still before it, in any zone", () => {
    const since = "2027-01-05T00:00:00Z";
    expect(postOnboardingLanding("2027-01-04T23:59:59.999999999Z", since)).toBe("/journey");
    expect(postOnboardingLanding("2027-01-05T01:59:59.999999999+02:00", since)).toBe("/journey");
    expect(postOnboardingLanding("2027-01-05T02:00:00.000000001+02:00", since)).toBe("/today");
    expect(postOnboardingLanding("2027-01-04T19:00:00.000000000-05:00", since)).toBe("/today");
    expect(postOnboardingLanding("2027-01-05T00:00:00.000000000+00:00", "2027-01-05T00:00:00.000000000+00:00")).toBe("/today");
  });

  it("instants before 1970 keep their order too", () => {
    const since = "1969-12-31T23:59:59.000000500Z";
    expect(postOnboardingLanding("1969-12-31T23:59:59.000000499Z", since)).toBe("/journey");
    expect(postOnboardingLanding("1969-12-31T23:59:59.000000500Z", since)).toBe("/today");
    expect(postOnboardingLanding("1970-01-01T00:00:00Z", since)).toBe("/today");
  });

  it("what is not a full, real instant is still refused", () => {
    const since = "2027-01-05T00:00:00.000500Z";
    for (const created of [null, undefined, "", "2027-01-06", "2027-01-06T00:00:00", "2027-01-06T00:00:00.Z", "2027-01-06T00:00:00.0000000001Z", "2027-02-30T00:00:00Z", "2027-01-06T24:00:00Z", "not a date"])
      expect(postOnboardingLanding(created, since), String(created)).toBe("/journey");
    for (const cutoff of ["2027-01-05T00:00:00.000500+05:30", "2027-01-05T00:00:00.0005", "2027-01-05", "SET-IN-STEP-1"])
      expect(postOnboardingLanding("2030-01-01T00:00:00Z", cutoff), cutoff).toBe("/journey");
  });
});

// ---------------------------------------------------------------------------------------------------
// High 6, High 7, High 8, Medium 3: AI metering
// ---------------------------------------------------------------------------------------------------
const member: Member = { id: "u1", role: "member", plan: "regular", hasMemberAccess: true, aiEnabled: true };
const lintSchema = JSON.stringify(outputSchema("linter"));
function sample(schema: any): unknown {
  if (schema.type === "object") return Object.fromEntries((schema.required ?? Object.keys(schema.properties ?? {})).map((k: string) => [k, sample(schema.properties[k])]));
  if (schema.type === "array") return [sample(schema.items ?? { type: "string" })];
  if (schema.type === "string") return schema.enum?.[0] ?? "A plain sentence about the idea.";
  if (schema.type === "integer" || schema.type === "number") return schema.minimum ?? 1;
  if (schema.type === "boolean") return false;
  return null;
}
const titleVars = { locked_idea: "Checklists fail when the most junior person cannot stop the room", audience: "hospital teams", notes: "none" };
const ACTION = "title-workshop:t1";

// The database as migration 35 leaves it, for one member:
//   claims    ai_action_claim and ai_action_release with a token; a claim older than 10 minutes is taken over
//   finish    finish_ai_call: charges the call unless the request lost its claim ("superseded") or another call has
//             saved a result under the key ("duplicate"); then the reservation is given back and the saved result,
//             if there is one, is the answer. A call that is already logged changes nothing.
//   resolve   resolve_ai_call: says what the ledger holds for a call, and closes a call that was never written
//   leases    recover_credit_leases: a reservation left open is given back; nothing is charged from a lease here,
//             because a delivered call is only ever logged by the finish step, together with its charge
// `minutes` is the clock. `model` lets a test hold a generation while something else happens.
type LedgerRow = { id: number; key: string; credits: number; status: "reserved" | "settled" | "released"; callId?: string; note?: string };
function database(opts: { claims?: boolean; resolve?: boolean; finishAnswer?: () => "lost" | "unwritten" | "ok"; resolveFails?: boolean; model?: (generation: number) => Promise<void> } = {}) {
  const state = {
    minutes: 0, generations: 0, finishTries: 0, resolveTries: 0,
    claims: new Map<string, { token: string; at: number }>(), claimTokens: [] as string[], releases: [] as string[],
    ledger: [] as LedgerRow[], calls: new Map<string, { creditsCharged: number; ledgerId: number | null }>(),
    saved: new Map<string, AiResult>(), separateLogs: [] as CallRow[], finished: [] as FinishedCall[],
  };
  const row = (id: number | null) => state.ledger.find((r) => r.id === id);
  const chargedFor = (id: number | null, callId: string) => { const r = row(id); return r && r.status === "settled" && r.callId === callId ? r.credits : 0; };
  const finish = (done: FinishedCall): UsageOutcome => {
    const saved = done.cacheKey ? state.saved.get(done.cacheKey) : undefined;
    const theirs = saved && saved.llmCallId !== done.call.id ? saved : null;
    if (state.calls.has(done.call.id)) return { creditsCharged: chargedFor(done.ledgerId, done.call.id), result: theirs };
    const superseded = !!done.claim && state.claims.get(done.claim.key)?.token !== done.claim.token;
    const r = row(done.ledgerId);
    if (superseded || theirs) {
      if (r && r.status === "reserved") { r.status = "released"; r.note = superseded ? "superseded by a retry" : "result already delivered"; }
      state.calls.set(done.call.id, { creditsCharged: 0, ledgerId: null });
      return { creditsCharged: 0, result: theirs };
    }
    const open = !!r && (r.status === "reserved" || (r.status === "released" && r.note === "lease expired"));
    if (r && open) { r.status = "settled"; r.callId = done.call.id; }
    state.calls.set(done.call.id, { creditsCharged: open ? r!.credits : 0, ledgerId: open ? r!.id : null });
    if (done.cacheKey && done.result) state.saved.set(done.cacheKey, done.result);
    return { creditsCharged: chargedFor(done.ledgerId, done.call.id), result: null };
  };
  const deps: AiDeps = {
    flagEnabled: async () => true,
    reserveUsage: async (r) => { const made: LedgerRow = { id: state.ledger.length + 1, key: r.idempotencyKey, credits: r.credits, status: "reserved" }; state.ledger.push(made); return { ledgerId: made.id, credits: r.credits, allowanceTaken: false, fairUseTaken: false }; },
    releaseUsage: async (id, note) => { const r = row(id); if (r && r.status === "reserved") { r.status = "released"; r.note = note; } },
    finishUsage: async (done) => {
      state.finishTries++; state.finished.push(done);
      const answer = opts.finishAnswer?.() ?? "ok";
      if (answer === "unwritten") throw new Error("ledger down");
      const outcome = finish(done);
      if (answer === "lost") throw new Error("the answer was lost");
      return outcome;
    },
    callModel: async (_model, _system, _user, schema) => {
      const linter = JSON.stringify(schema) === lintSchema;
      if (!linter) { const generation = ++state.generations; await opts.model?.(generation); }
      return { text: JSON.stringify(linter ? { flags: [], self_promotion_score: 0, blocking: false } : sample(schema)), inputTokens: 100, outputTokens: 50, latencyMs: 10 };
    },
    logCall: async (call) => { state.separateLogs.push(call); if (call.id && !state.calls.has(call.id)) state.calls.set(call.id, { creditsCharged: call.creditsCharged, ledgerId: call.creditsLedgerId ?? null }); return call.id ?? `llm_${state.separateLogs.length}`; },
    getCachedResult: async (_user, key) => state.saved.get(key) ?? null,
    reportIssue: vi.fn(),
  };
  if (opts.claims !== false) {
    deps.claimAction = async (_user, key, token) => {
      state.claimTokens.push(token);
      const held = state.claims.get(key);
      if (held && state.minutes - held.at < 10) return false;
      state.claims.set(key, { token, at: state.minutes });
      return true;
    };
    deps.releaseAction = async (_user, key, token) => { state.releases.push(token); if (state.claims.get(key)?.token === token) state.claims.delete(key); };
  }
  if (opts.resolve !== false) {
    deps.resolveUsage = async ({ ledgerId, call }) => {
      state.resolveTries++;
      if (opts.resolveFails) throw new Error("ledger still down");
      if (!state.calls.has(call.id)) {
        const r = row(ledgerId);
        if (r && r.status === "reserved") { r.status = "released"; r.note = "finish not written"; }
        state.calls.set(call.id, { creditsCharged: 0, ledgerId: null });
      }
      return { creditsCharged: chargedFor(ledgerId, call.id) };
    };
  }
  const recoverLeases = () => { for (const r of state.ledger) if (r.status === "reserved") { r.status = "released"; r.note = "lease expired"; } };
  const charged = () => state.ledger.filter((r) => r.status === "settled");
  return { deps, state, recoverLeases, charged };
}
const generate = (deps: AiDeps) => runAiAction("title_workshop", titleVars, member, { cacheResult: true, talkId: "t1" }, ACTION, deps);
// A generation that waits until the test lets it go.
function held() {
  const gates = new Map<number, { arrived: Promise<void>; arrive: () => void; go: () => void; wait: Promise<void> }>();
  const gate = (n: number) => {
    if (!gates.has(n)) {
      let arrive = () => {}, go = () => {};
      const arrived = new Promise<void>((done) => { arrive = done; }); const wait = new Promise<void>((done) => { go = done; });
      gates.set(n, { arrived, arrive, go, wait });
    }
    return gates.get(n)!;
  };
  return { model: async (n: number) => { gate(n).arrive(); await gate(n).wait; }, arrived: (n: number) => gate(n).arrived, release: (n: number) => gate(n).go() };
}

describe("High 6: two requests for the same result are never both charged", () => {
  it("a request names itself as the holder of the claim, in the claim, the finish step and the release", async () => {
    const { deps, state } = database();
    const done = await generate(deps);
    expect(state.claimTokens).toHaveLength(1);
    expect(state.claimTokens[0]).toMatch(/^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/);
    expect(state.finished).toEqual([expect.objectContaining({ claim: { key: ACTION, token: state.claimTokens[0] }, ledgerId: 1, cacheKey: expect.any(String) })]);
    expect(state.releases).toEqual([state.claimTokens[0]]);
    expect(state.claims.size).toBe(0);
    expect(done.creditsCharged).toBe(state.ledger[0].credits);
    expect(done.creditsCharged).toBeGreaterThan(0);
    // Each request makes its own token.
    await runAiAction("title_workshop", titleVars, member, { cacheResult: true, talkId: "t1" }, "another-action", deps);
    expect(new Set(state.claimTokens).size).toBe(2);
  });

  it("the retry that took the claim over finishes first: it is charged, and the first request hands out the same result", async () => {
    const hold = held();
    const { deps, state, charged, recoverLeases } = database({ model: (n) => (n === 1 ? hold.model(n) : Promise.resolve()) });
    const first = generate(deps);                 // request A: holds the claim, reserved, the model is slow
    await hold.arrived(1);
    state.minutes = 11;                           // its claim is more than 10 minutes old
    const retry = await generate(deps);           // request B: takes the claim over, finds nothing saved, generates
    expect(retry.creditsCharged).toBeGreaterThan(0);
    expect(state.ledger.map((r) => r.status)).toEqual(["reserved", "settled"]);
    hold.release(1);
    const late = await first;                     // A's model answers; A finishes after B
    // Both requests reserved and both generated.
    expect(state.generations).toBe(2);
    expect(state.ledger.map((r) => r.key.split(":attempt:")[0])).toEqual([ACTION, ACTION]);
    expect(new Set(state.ledger.map((r) => r.key)).size).toBe(2);
    // Only B is charged. A's reservation went back in its finish step.
    expect(charged()).toEqual([expect.objectContaining({ id: 2, callId: retry.llmCallId })]);
    expect(state.ledger[0]).toMatchObject({ status: "released", note: "superseded by a retry" });
    // A returns what B saved: one result for the action, the one a later retry also gets.
    expect(late.llmCallId).toBe(retry.llmCallId);
    expect(late.output).toEqual(retry.output);
    expect((await generate(deps)).llmCallId).toBe(retry.llmCallId);
    expect(state.generations).toBe(2);
    recoverLeases();
    expect(charged()).toHaveLength(1);
  });

  it("the first request finishes while the retry is still running: it is not charged, the retry is, once", async () => {
    const hold = held();
    const { deps, state, charged } = database({ model: hold.model });
    const first = generate(deps);
    await hold.arrived(1);
    state.minutes = 11;
    const retry = generate(deps);                 // takes the claim over and is held at the model too
    await hold.arrived(2);
    hold.release(1);
    const a = await first;                        // A finishes without the claim
    expect(a.creditsCharged).toBe(0);
    expect(a.output).toBeTruthy();                // the member still gets the work A made
    expect(state.ledger[0]).toMatchObject({ status: "released", note: "superseded by a retry" });
    expect(state.saved.size).toBe(0);             // A saved nothing: if it had, B would find a result and nobody would be charged
    // A's release does not take B's claim away: a third request cannot start beside B.
    expect(state.claims.get(ACTION)?.token).toBe(state.claimTokens[1]);
    await expect(generate(deps)).rejects.toMatchObject({ code: "IN_PROGRESS" });
    expect(state.generations).toBe(2);
    hold.release(2);
    const b = await retry;
    expect(b.creditsCharged).toBeGreaterThan(0);
    expect(charged()).toEqual([expect.objectContaining({ id: 2, callId: b.llmCallId })]);
    expect(state.claims.size).toBe(0);
  });

  it("without claims the saved result decides: the second finish for one result key is not a second charge", async () => {
    const hold = held();
    const { deps, state, charged, recoverLeases } = database({ claims: false, model: hold.model });
    const one = generate(deps); const two = generate(deps);
    await Promise.all([hold.arrived(1), hold.arrived(2)]);
    hold.release(2);
    const second = await two;                     // finishes first: charged and saved
    hold.release(1);
    const firstDone = await one;                  // finishes second: the same key already has a result
    expect(second.creditsCharged).toBeGreaterThan(0);
    expect(firstDone.llmCallId).toBe(second.llmCallId);
    expect(state.finished.map((f) => f.cacheKey)).toEqual([state.finished[0].cacheKey, state.finished[0].cacheKey]);
    expect(state.ledger.map((r) => r.status).sort()).toEqual(["released", "settled"]);
    expect(state.ledger.find((r) => r.status === "released")).toMatchObject({ note: "result already delivered" });
    recoverLeases();
    expect(charged()).toHaveLength(1);
  });

  it("a request alone is charged as before, and a retry of it gets the saved result at no charge", async () => {
    const { deps, state, charged } = database();
    const done = await generate(deps);
    const again = await generate(deps);
    expect(again.llmCallId).toBe(done.llmCallId);
    expect(state.generations).toBe(1); expect(state.ledger).toHaveLength(1); expect(charged()).toHaveLength(1);
    expect(deps.reportIssue).not.toHaveBeenCalled();
  });
});

describe("Medium 3: the member is told what was really charged when the finish step does not answer", () => {
  it("the charge was written and every answer was lost: creditsCharged is the charge, not 0", async () => {
    const { deps, state, charged, recoverLeases } = database({ finishAnswer: () => "lost" });
    const done = await generate(deps);
    expect(state.finishTries).toBe(3);
    expect(state.resolveTries).toBe(1);
    expect(charged()).toEqual([expect.objectContaining({ id: 1, callId: done.llmCallId })]);
    expect(done.creditsCharged).toBe(state.ledger[0].credits);
    expect(done.creditsCharged).toBeGreaterThan(0);
    // The call is on record once, with its charge and its reservation: no second, uncharged entry was written.
    expect(state.calls.get(done.llmCallId)).toEqual({ creditsCharged: done.creditsCharged, ledgerId: 1 });
    expect(state.separateLogs.filter((l) => l.actionKey === "title_workshop")).toEqual([]);
    expect(deps.reportIssue).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({ message: "the answer was lost" }), "ai_ledger", { action: "title_workshop" });
    // The result was saved with the charge: a retry costs nothing more.
    const again = await generate(deps);
    expect(again.llmCallId).toBe(done.llmCallId);
    recoverLeases();
    expect(charged()).toHaveLength(1);
  });

  it("the finish step was never written: the call is closed as not charged, and the retry is the only charge", async () => {
    let down = true;
    const { deps, state, charged, recoverLeases } = database({ finishAnswer: () => (down ? "unwritten" : "ok") });
    const first = await generate(deps);
    expect(first.output).toBeTruthy();
    expect(first.creditsCharged).toBe(0);
    expect(state.ledger[0]).toMatchObject({ status: "released", note: "finish not written" });
    expect(state.calls.get(first.llmCallId)).toEqual({ creditsCharged: 0, ledgerId: null });
    // A finish that arrives after all (it was slow, not lost) finds the call closed and charges nothing.
    down = false;
    expect(await deps.finishUsage(state.finished[0])).toEqual({ creditsCharged: 0, result: null });
    expect(charged()).toEqual([]);
    const retry = await generate(deps);
    expect(retry.creditsCharged).toBeGreaterThan(0);
    recoverLeases();
    expect(state.ledger.map((r) => r.status)).toEqual(["released", "settled"]);
  });

  it("the question is asked up to three times, like every ledger step", async () => {
    let failures = 2;
    const { deps, state } = database({ finishAnswer: () => "lost" });
    const resolve = deps.resolveUsage!;
    deps.resolveUsage = async (done) => { if (failures-- > 0) { state.resolveTries++; throw new Error("blip"); } return resolve(done); };
    const done = await generate(deps);
    expect(state.resolveTries).toBe(3);
    expect(done.creditsCharged).toBeGreaterThan(0);
  });

  it("when nothing can be read either, the work is still handed over, the call is logged if that works, and both failures are reported", async () => {
    const { deps, state } = database({ finishAnswer: () => "unwritten", resolveFails: true });
    const done = await generate(deps);
    expect(done.output).toBeTruthy();
    expect(state.finishTries).toBe(3); expect(state.resolveTries).toBe(3);
    expect(deps.reportIssue).toHaveBeenCalledTimes(2);
    // Logged as not charged and naming no reservation, so the lease gives the reservation back.
    expect(state.separateLogs.filter((l) => l.actionKey === "title_workshop")).toEqual([expect.objectContaining({ id: done.llmCallId, status: "ok", creditsCharged: 0 })]);
    expect(state.separateLogs.find((l) => l.id === done.llmCallId)!.creditsLedgerId).toBeUndefined();
    expect(done.creditsCharged).toBe(0);
  });

  it("a finish that answers is believed: the charge the database reports is the one returned", async () => {
    const { deps } = database();
    const finish = deps.finishUsage;
    deps.finishUsage = async (done) => { await finish(done); return { creditsCharged: 7, result: null }; };
    expect((await generate(deps)).creditsCharged).toBe(7);
    // A saved result that is blocked is never handed out in place of the work.
    const other = database();
    const blocked = { output: { x: 1 }, flags: [], blocking: true, linterRan: true, llmCallId: "other", promptVersion: "v", model: "m", creditsCharged: 5 };
    other.deps.finishUsage = async () => ({ creditsCharged: 0, result: blocked });
    const mine = await generate(other.deps);
    expect(mine.llmCallId).not.toBe("other"); expect(mine.blocking).toBe(false); expect(mine.creditsCharged).toBe(0);
  });
});

describe("the real adapters speak migration 35", () => {
  const rpc = (answers: Record<string, { data: unknown; error: unknown }>) => mocks.admin.rpc.mockImplementation(async (name: string) => answers[name] ?? { data: null, error: null });
  const result = { output: {}, flags: [], blocking: false, linterRan: true, llmCallId: "c1", promptVersion: "v", model: "m", creditsCharged: 15 };
  const call = { id: "c1", userId: "u1", talkId: "t1", actionKey: "personalization", model: "m", promptVersion: "v", inputTokens: 10, outputTokens: 20, cacheReadTokens: 5, costUsd: 0.001, latencyMs: 900, creditsCharged: 15, status: "ok", creditsLedgerId: 41 };
  const callJson = { id: "c1", talk_id: "t1", action_key: "personalization", model: "m", prompt_version: "v", input_tokens: 10, output_tokens: 20, cache_read_tokens: 5, cost_usd: 0.001, latency_ms: 900, credits_charged: 15 };
  const real = async () => (await vi.importActual<typeof import("@/lib/ai/deps")>("@/lib/ai/deps")).realAiDeps();

  it("the claim and the release carry the token", async () => {
    const deps = await real();
    rpc({ ai_action_claim: { data: true, error: null } });
    expect(await deps.claimAction!("u1", "key", "token-1")).toBe(true);
    expect(mocks.admin.calls.at(-1)).toEqual({ name: "ai_action_claim", args: { p_user: "u1", p_key: "key", p_token: "token-1" } });
    rpc({ ai_action_claim: { data: false, error: null } });
    expect(await deps.claimAction!("u1", "key", "token-2")).toBe(false);
    rpc({ ai_action_claim: { data: null, error: { message: "claims down" } } });
    await expect(deps.claimAction!("u1", "key", "token-3")).rejects.toThrow("claims down");
    rpc({});
    await deps.releaseAction!("u1", "key", "token-1");
    expect(mocks.admin.calls.at(-1)).toEqual({ name: "ai_action_release", args: { p_user: "u1", p_key: "key", p_token: "token-1" } });
  });

  it("the finish step sends the claim and returns the charge and the saved result the database answers with", async () => {
    const deps = await real();
    rpc({ finish_ai_call: { data: { call_id: "c1", outcome: "charged", charged: 15, result: null }, error: null } });
    expect(await deps.finishUsage({ userId: "u1", ledgerId: 41, call, cacheKey: "ck", result, claim: { key: "key", token: "token-1" } })).toEqual({ creditsCharged: 15, result: null });
    expect(mocks.admin.calls.at(-1)).toEqual({ name: "finish_ai_call", args: { p_user: "u1", p_ledger_id: 41, p_cache_key: "ck", p_result: result, p_call: callJson, p_claim_key: "key", p_claim_token: "token-1" } });
    const saved = { ...result, llmCallId: "other" };
    rpc({ finish_ai_call: { data: { call_id: "c1", outcome: "duplicate", charged: 0, result: saved }, error: null } });
    expect(await deps.finishUsage({ userId: "u1", ledgerId: 41, call, cacheKey: "ck", result, claim: null })).toEqual({ creditsCharged: 0, result: saved });
    // An answer that does not say what was charged is a failed step, so the caller asks again and then resolves.
    for (const data of [null, "c1", { call_id: "c1" }, { charged: "15" }]) {
      rpc({ finish_ai_call: { data, error: null } });
      await expect(deps.finishUsage({ userId: "u1", ledgerId: 41, call, cacheKey: "ck", result })).rejects.toThrow("did not say");
    }
  });

  it("the resolve step asks the database what the call was charged", async () => {
    const deps = await real();
    rpc({ resolve_ai_call: { data: { call_id: "c1", written: true, charged: 15 }, error: null } });
    expect(await deps.resolveUsage!({ userId: "u1", ledgerId: 41, call })).toEqual({ creditsCharged: 15 });
    expect(mocks.admin.calls.at(-1)).toEqual({ name: "resolve_ai_call", args: { p_user: "u1", p_ledger_id: 41, p_call: callJson } });
    rpc({ resolve_ai_call: { data: { call_id: "c1", written: false, charged: 0 }, error: null } });
    expect(await deps.resolveUsage!({ userId: "u1", ledgerId: null, call })).toEqual({ creditsCharged: 0 });
    rpc({ resolve_ai_call: { data: null, error: { message: "ledger down" } } });
    await expect(deps.resolveUsage!({ userId: "u1", ledgerId: 41, call })).rejects.toThrow("ledger down");
    rpc({ resolve_ai_call: { data: {}, error: null } });
    await expect(deps.resolveUsage!({ userId: "u1", ledgerId: 41, call })).rejects.toThrow("did not say");
  });

  it("with the real adapters, a lost finish answer ends in the charge the database reports", async () => {
    const deps = await real();
    deps.flagEnabled = async () => true; deps.activePromptVersion = async () => null;
    deps.callModel = async (_m, _s, _u, schema) => ({ text: JSON.stringify(JSON.stringify(schema) === lintSchema ? { flags: [], self_promotion_score: 0, blocking: false } : sample(schema)), inputTokens: 1, outputTokens: 1, latencyMs: 1 });
    rpc({
      ai_action_claim: { data: true, error: null }, ai_result_get: { data: null, error: null },
      reserve_ai_usage: { data: { ledger_id: 9, credits: 3, allowance_taken: false, fair_use_taken: false }, error: null },
      finish_ai_call: { data: null, error: { message: "upstream timeout" } },
      resolve_ai_call: { data: { written: true, charged: 3 }, error: null },
    });
    const done = await runAiAction("title_workshop", titleVars, member, { cacheResult: true }, ACTION, deps);
    expect(done.creditsCharged).toBe(3);
    const names = mocks.admin.calls.map((c) => c.name);
    expect(names.filter((n) => n === "finish_ai_call")).toHaveLength(3);
    expect(names.slice(-2)).toEqual(["resolve_ai_call", "ai_action_release"]);
    // One token for the whole request.
    const tokens = [mocks.admin.calls.find((c) => c.name === "ai_action_claim")!.args.p_token, ...mocks.admin.calls.filter((c) => c.name === "finish_ai_call").map((c) => c.args.p_claim_token), mocks.admin.calls.at(-1)!.args.p_token];
    expect(new Set(tokens).size).toBe(1);
    expect(mocks.admin.calls.find((c) => c.name === "resolve_ai_call")!.args).toMatchObject({ p_user: "u1", p_ledger_id: 9, p_call: { id: done.llmCallId, credits_charged: 3 } });
  });
});

// ---------------------------------------------------------------------------------------------------
// Medium 4: generateOutline
// ---------------------------------------------------------------------------------------------------
// outlines and outline_versions in memory. An insert that does nothing on conflict (ignoreDuplicates) gives a row
// back only to the request that added it; a plain upsert (what generateOutline used to do) writes over the row.
function outlineStore(opts: { versionError?: { message: string; code?: string }; makeError?: boolean } = {}) {
  const state = {
    outlines: [] as { id: string; talk_id: string; structure_template: string; brief_id: string | null }[],
    versions: [] as { id: string; outline_id: string; version: number }[],
    upserts: [] as { row: any; options: any }[], emptyChecks: [] as string[],
  };
  const client = {
    from(table: string) {
      const filters: Record<string, unknown> = {};
      let inserting: any = null, upserting: { row: any; options: any } | null = null;
      const result = async () => {
        if (table === "idea_briefs") return { data: { id: "brief", answers: { idea: "x".repeat(600) } }, error: null };
        if (table === "ideas") return { data: { id: "idea", title_working: "Stop the room" }, error: null };
        if (table === "outlines") {
          if (upserting) {
            state.upserts.push(upserting);
            if (opts.makeError) return { data: null, error: { message: "connection reset", code: "08006" } };
            const there = state.outlines.find((o) => o.talk_id === upserting!.row.talk_id);
            if (there && upserting.options?.ignoreDuplicates) return { data: null, error: null };
            if (there) { Object.assign(there, { structure_template: upserting.row.structure_template, brief_id: upserting.row.brief_id }); return { data: { id: there.id }, error: null }; }
            const made = { id: "outline-mine", talk_id: upserting.row.talk_id, structure_template: upserting.row.structure_template, brief_id: upserting.row.brief_id };
            state.outlines.push(made);
            return { data: { id: made.id }, error: null };
          }
          return { data: state.outlines.find((o) => o.talk_id === filters.talk_id) ?? null, error: null };
        }
        if (table === "outline_versions") {
          if (inserting) {
            if (opts.versionError) return { data: null, error: opts.versionError };
            const made = { id: `ov${state.versions.length + 1}`, outline_id: inserting.outline_id, version: inserting.version };
            state.versions.push(made);
            return { data: { id: made.id, version: made.version }, error: null };
          }
          const latest = state.versions.filter((v) => v.outline_id === filters.outline_id).sort((a, b) => b.version - a.version)[0];
          return { data: latest ? { id: latest.id } : null, error: null };
        }
        return { data: null, error: null };
      };
      const b: Record<string, any> = {};
      for (const m of ["select", "order", "limit"]) b[m] = () => b;
      b.eq = (column: string, value: unknown) => { filters[column] = value; return b; };
      b.insert = (row: unknown) => { inserting = row; return b; };
      b.upsert = (row: unknown, options?: unknown) => { upserting = { row, options }; return b; };
      b.maybeSingle = result; b.single = result;
      b.then = (done: (v: unknown) => unknown, fail: (e: unknown) => unknown) => result().then(done, fail);
      return b;
    },
    async rpc(name: string, args: { p_outline: string }) {
      if (name === "next_outline_version") return { data: Math.max(0, ...state.versions.filter((v) => v.outline_id === args.p_outline).map((v) => v.version)) + 1, error: null };
      if (name === "delete_outline_if_empty") {
        // As in the database: removed only while it has no version. An outline another tab has just saved has none.
        state.emptyChecks.push(args.p_outline);
        const empty = !state.versions.some((v) => v.outline_id === args.p_outline);
        if (empty) state.outlines = state.outlines.filter((o) => o.id !== args.p_outline);
        return { data: empty, error: null };
      }
      return { data: null, error: null };
    },
  };
  mocks.client.current = client;
  return state;
}
const outlineDoc = { sections: [{ id: "s1", kind: "hook", title: "Opening", target_seconds: 60, target_words: 150, ending_point: false, talking_points: [{ id: "p1", text: "Start in the room." }] }] };
// While the model writes the draft, the member picks a structure in another tab (setStructure saves the outline row).
function otherTabSavesStructure(state: ReturnType<typeof outlineStore>) {
  mocks.runAction.mockImplementation(async () => {
    state.outlines.push({ id: "outline-other-tab", talk_id: "talk", structure_template: "problem_solution", brief_id: "brief" });
    return { ok: true, result: { output: outlineDoc, linterRan: true } };
  });
}

describe("Medium 4: a failed first outline generation never removes an outline another tab saved", () => {
  it("the structure another tab saved during the generation survives a version that cannot be saved", async () => {
    const state = outlineStore({ versionError: { message: "connection reset", code: "08006" } });
    otherTabSavesStructure(state);
    expect(await generateOutline("talk")).toMatchObject({ ok: false, code: "SAVE_FAILED", message: "Generated but not saved. Try again; you were charged once." });
    // The outline is not this request's: it does not ask the database to remove it, although it is empty.
    expect(state.emptyChecks).toEqual([]);
    expect(state.outlines).toEqual([{ id: "outline-other-tab", talk_id: "talk", structure_template: "problem_solution", brief_id: "brief" }]);
  });

  it("the row is added only if the talk has none, so the other tab's structure is not overwritten either", async () => {
    const state = outlineStore();
    otherTabSavesStructure(state);
    const done = await generateOutline("talk");
    expect(done).toMatchObject({ ok: true, data: { version: 1 } });
    expect(state.upserts).toEqual([{ row: { user_id: "member", talk_id: "talk", structure_template: "ted_four_beat", brief_id: "brief" }, options: { onConflict: "talk_id", ignoreDuplicates: true } }]);
    // The draft is saved under the outline that is there, and its template is still the member's choice.
    expect(state.outlines).toEqual([{ id: "outline-other-tab", talk_id: "talk", structure_template: "problem_solution", brief_id: "brief" }]);
    expect(state.versions).toEqual([{ id: "ov1", outline_id: "outline-other-tab", version: 1 }]);
    expect(state.emptyChecks).toEqual([]);
  });

  it("an outline this request did add and could not fill is still removed", async () => {
    const state = outlineStore({ versionError: { message: "connection reset", code: "08006" } });
    mocks.runAction.mockResolvedValue({ ok: true, result: { output: outlineDoc, linterRan: true } });
    expect(await generateOutline("talk")).toMatchObject({ ok: false, code: "SAVE_FAILED" });
    expect(state.emptyChecks).toEqual(["outline-mine"]);
    expect(state.outlines).toEqual([]);
  });

  it("an outline that was there before the generation is used as it is and never cleaned up", async () => {
    const state = outlineStore({ versionError: { message: "connection reset", code: "08006" } });
    state.outlines.push({ id: "outline-before", talk_id: "talk", structure_template: "story_arc", brief_id: "brief" });
    mocks.runAction.mockResolvedValue({ ok: true, result: { output: outlineDoc, linterRan: true } });
    expect(await generateOutline("talk")).toMatchObject({ ok: false, code: "SAVE_FAILED" });
    expect(state.upserts).toEqual([]); expect(state.emptyChecks).toEqual([]);
    expect(state.outlines).toHaveLength(1);
    expect(mocks.runAction.mock.calls[0][1].vars.structure_template).toBe("story_arc");
  });

  it("when the outline row cannot be added at all, the request reports it and removes nothing", async () => {
    const state = outlineStore({ makeError: true });
    mocks.runAction.mockResolvedValue({ ok: true, result: { output: outlineDoc, linterRan: true } });
    expect(await generateOutline("talk")).toMatchObject({ ok: false, code: "SAVE_FAILED" });
    expect(state.emptyChecks).toEqual([]); expect(state.versions).toEqual([]);
  });

  it("createdHere is set from what the insert returned, in the source", () => {
    const actions = read("app/(app)/write/actions.ts");
    const gen = actions.slice(actions.indexOf("export async function generateOutline"), actions.indexOf("export async function saveOutline"));
    expect(gen).toContain("if (made) { outlineId = made.id as string; createdHere = true; }");
    expect(gen.match(/createdHere = true/g)).toHaveLength(1);
    expect(gen).not.toContain("setStructure(");
  });
});

// ---------------------------------------------------------------------------------------------------
// Medium 8: reminders
// ---------------------------------------------------------------------------------------------------
// claim_member_reminder and finish_member_reminder as migration 35 defines them: the claim holds the token of the
// run that made it, and only that token ends it. A reminder that was sent is recorded whoever reports it.
function reminderDb() {
  const state = { claims: new Map<string, string>(), log: [] as string[], finishes: [] as { token: string; sent: boolean; ended: boolean }[] };
  mocks.admin.rpc.mockImplementation(async (name: string, args?: { p_kind: string; p_subject: string; p_due: string; p_token: string; p_sent?: boolean }) => {
    const key = args ? `${args.p_kind}:${args.p_subject}:${args.p_due}` : "";
    if (name === "reapply_reminders_due") return { data: state.log.includes("reapply:app-1:2026-12-20") ? [] : [{ user_id: "u1", application_id: "app-1", event_name: "TEDxPune", reapply_at: "2026-12-20" }], error: null };
    if (name === "claim_member_reminder") {
      if (state.log.includes(key) || state.claims.has(key)) return { data: false, error: null };
      state.claims.set(key, args!.p_token);
      return { data: true, error: null };
    }
    if (name === "finish_member_reminder") {
      if (args!.p_sent && !state.log.includes(key)) state.log.push(key);
      const ended = state.claims.get(key) === args!.p_token;
      if (ended) state.claims.delete(key);
      state.finishes.push({ token: args!.p_token, sent: !!args!.p_sent, ended });
      return { data: ended, error: null };
    }
    return { data: name === "mark_follow_ups_due" ? 0 : [], error: null };
  });
  return state;
}
const remind = async () => (await runReminders(new Request("https://example.org/api/cron/reminders"))).json();
const KEY = "reapply:app-1:2026-12-20";

describe("Medium 8: a reminder claim is ended only by the run that holds it", () => {
  it("a run claims with a token of its own and ends the claim with the same token", async () => {
    const state = reminderDb();
    expect((await remind()).reapply).toMatchObject({ due: 1, sent: 1, failed: 0 });
    const claim = mocks.admin.calls.find((c) => c.name === "claim_member_reminder")!.args;
    const finish = mocks.admin.calls.find((c) => c.name === "finish_member_reminder")!.args;
    expect(claim).toEqual({ p_kind: "reapply", p_subject: "app-1", p_due: "2026-12-20", p_user: "u1", p_token: expect.stringMatching(/^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/) });
    expect(finish).toEqual({ ...claim, p_sent: true });
    expect(state.finishes).toEqual([{ token: claim.p_token, sent: true, ended: true }]);
    expect(state.claims.size).toBe(0); expect(state.log).toEqual([KEY]);
    // The next run makes another token.
    state.log = [];
    await remind();
    expect(mocks.admin.calls.filter((c) => c.name === "claim_member_reminder").map((c) => c.args.p_token)).toHaveLength(2);
    expect(new Set(mocks.admin.calls.filter((c) => c.name === "claim_member_reminder").map((c) => c.args.p_token)).size).toBe(2);
  });

  it("a slow run whose claim was taken over does not end its successor's claim when its send fails", async () => {
    const state = reminderDb();
    // The send takes more than 15 minutes; meanwhile a later run takes the claim over and starts sending.
    mocks.sendMail.current = async () => { state.claims.set(KEY, "successor"); return { ok: false }; };
    expect((await remind()).reapply).toMatchObject({ due: 1, sent: 0, failed: 1 });
    expect(state.finishes).toEqual([{ token: expect.any(String), sent: false, ended: false }]);
    expect(state.finishes[0].token).not.toBe("successor");
    // The successor still holds the claim, so a third run skips the reminder instead of sending it again.
    expect(state.claims.get(KEY)).toBe("successor");
    mocks.sendMail.current = async () => ({ ok: true });
    expect((await remind()).reapply).toMatchObject({ due: 1, sent: 0, skipped: 1 });
    expect(state.log).toEqual([]);
  });

  it("a slow run that did send records the reminder and still leaves the successor's claim alone", async () => {
    const state = reminderDb();
    mocks.sendMail.current = async () => { state.claims.set(KEY, "successor"); return { ok: true }; };
    expect((await remind()).reapply).toMatchObject({ due: 1, sent: 1 });
    expect(state.finishes).toEqual([{ token: expect.any(String), sent: true, ended: false }]);
    expect(state.claims.get(KEY)).toBe("successor");
    expect(state.log).toEqual([KEY]);
    expect(mocks.reportError).not.toHaveBeenCalled();
    // Recorded as sent: no later run sends it.
    expect((await remind()).reapply).toMatchObject({ due: 0, sent: 0 });
  });

  it("the route never ends a claim without its token, in the source", () => {
    const route = read("app/api/cron/reminders/route.ts");
    expect(route).toContain("const claim = { p_kind: kind, p_subject: subjectId, p_due: dueOn, p_user: row.user_id, p_token: randomUUID() };");
    expect(route).toContain('db.rpc("claim_member_reminder", claim)');
    expect(route).toContain('db.rpc("finish_member_reminder", { ...claim, p_sent: sent })');
  });
});

// ---------------------------------------------------------------------------------------------------
// The migration (the behaviour is tested in packages/db/tests/loop3_codex_recheck_checks.sql)
// ---------------------------------------------------------------------------------------------------
describe("migration 35, Batch 2", () => {
  const sql = read("../../packages/db/supabase/migrations/0035_loop3_codex_recheck_fixes.sql");
  const body = (signature: string) => {
    const start = sql.indexOf(`create or replace function public.${signature}`);
    expect(start, signature).toBeGreaterThan(0);
    return sql.slice(start, sql.indexOf("end $$;", start));
  };

  it("Medium 9: the clip plan guard locks the table before it looks for duplicates, and makes the index under that lock", () => {
    const guard = sql.slice(sql.indexOf("-- Clip plans (Medium 9)"));
    const lock = guard.indexOf("lock table public.clip_plans in share row exclusive mode;");
    const dedupe = guard.indexOf("delete from public.clip_plans c using ranked r where c.id = r.id and r.place > 1");
    const index = guard.indexOf("create unique index if not exists clip_plans_one_per_talk on public.clip_plans (talk_id);");
    expect(lock).toBeGreaterThan(0); expect(dedupe).toBeGreaterThan(lock); expect(index).toBeGreaterThan(dedupe);
    // One block, so the lock is held from the first step to the last even when each statement commits on its own.
    expect(guard.slice(guard.indexOf("do $$"), index)).not.toContain("end $$;");
    expect(guard).toContain("0034 is applied and is not\n-- edited");
    // Nothing is thrown away: the older plans go to the closed table 0034 made.
    expect(guard).toContain("insert into public.clip_plans_superseded_0034 (id, user_id, talk_id, clips, created_at, revision)");
  });

  it("Medium 5: finalize_outline locks the outline, then the version, and stops before it demotes anything", () => {
    const fn = body("finalize_outline(p_version uuid)");
    const outlineLock = fn.indexOf("for update of o;");
    const versionLock = fn.indexOf("where id = p_version and outline_id = v_outline and user_id = auth.uid() for update;");
    const demote = fn.indexOf("update public.outline_versions set status = 'draft'");
    const milestone = fn.indexOf("perform public.award_milestone(");
    expect(outlineLock).toBeGreaterThan(0); expect(versionLock).toBeGreaterThan(outlineLock); expect(demote).toBeGreaterThan(versionLock);
    expect(fn.slice(versionLock, demote)).toContain("if not found then raise exception 'NOT_FOUND'; end if;");
    // The update that makes it final is checked before the milestone.
    const finalize = fn.indexOf("update public.outline_versions set status = 'final'");
    expect(fn.slice(finalize, milestone)).toContain("if not found then raise exception 'NOT_FOUND'; end if;");
  });

  it("Medium 6: replace_factcheck_claims locks the claims first and tests the claim itself in the delete", () => {
    const fn = body("replace_factcheck_claims(p_version uuid, p_claims jsonb)");
    const lock = fn.indexOf("perform 1 from public.claims where script_version_id = v.id and user_id = v.user_id order by id for update;");
    expect(lock).toBeGreaterThan(0); expect(fn.indexOf("with incoming as")).toBeGreaterThan(lock);
    const remove = fn.slice(fn.indexOf("delete from public.claims c using stored s"), fn.indexOf("), added as ("));
    expect(remove).toContain("not s.reviewed");
    expect(remove).toContain("and c.reviewed_at is null and c.source_url is null");
    expect(remove).toContain("and (c.status = 'needs_source' or (c.status = 'firsthand_account' and c.claim_type is not distinct from 'firsthand'))");
  });

  it("High 6 to High 8: the finish step decides under the member's lock, and lease recovery needs a saved result", () => {
    const finish = body("finish_ai_call(p_user uuid, p_ledger_id bigint, p_call jsonb, p_cache_key text, p_result jsonb,\n  p_claim_key text, p_claim_token uuid)");
    const lock = finish.indexOf("perform pg_advisory_xact_lock(hashtextextended('ai-credits:' || p_user::text, 0));");
    expect(lock).toBeGreaterThan(0);
    for (const step of ["from public.ai_results", "from public.ai_action_claims", "perform public.release_credits(", "public.settle_credits(p_ledger_id, call_id)", "perform public.ai_result_put("])
      expect(finish.indexOf(step), step).toBeGreaterThan(lock);
    const recover = body("recover_credit_leases(p_user uuid)");
    expect(recover).toContain("s.result->>'llmCallId' = c.id::text");
    expect(body("ai_result_put(p_user uuid, p_key text, p_result jsonb)")).toContain("where r.created_at <= now() - interval '2 days' or r.result->>'blocking' = 'true';");
  });

  it("the functions the deployed app calls keep their parameters, and every server function is closed to members", () => {
    for (const kept of [
      "finish_ai_call(p_user uuid, p_ledger_id bigint, p_call jsonb, p_cache_key text, p_result jsonb) returns uuid",
      "claim_member_reminder(p_kind text, p_subject uuid, p_due date, p_user uuid) returns boolean",
      "ai_result_put(p_user uuid, p_key text, p_result jsonb) returns void",
      "recover_credit_leases(p_user uuid) returns integer",
      "finalize_outline(p_version uuid) returns void",
      "replace_factcheck_claims(p_version uuid, p_claims jsonb) returns integer",
    ]) expect(sql, kept).toContain(`create or replace function public.${kept}`);
    for (const server of [
      "ai_action_claim(uuid, text, uuid)", "ai_action_release(uuid, text, uuid)", "ai_result_put(uuid, text, jsonb)",
      "finish_ai_call(uuid, bigint, jsonb, text, jsonb, text, uuid)", "finish_ai_call(uuid, bigint, jsonb, text, jsonb)", "resolve_ai_call(uuid, bigint, jsonb)",
      "claim_member_reminder(text, uuid, date, uuid, uuid)", "claim_member_reminder(text, uuid, date, uuid)", "finish_member_reminder(text, uuid, date, uuid, boolean, uuid)",
    ]) {
      expect(sql, server).toContain(`revoke all on function public.${server} from public, anon, authenticated;`);
      expect(sql, server).toContain(`grant execute on function public.${server} to service_role;`);
    }
    expect(sql).toContain("revoke all on function public.recover_credit_leases(uuid) from public, anon, authenticated;");
    expect(sql).not.toContain("grant execute on function public.recover_credit_leases");
  });
});
