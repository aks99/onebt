import { beforeEach, describe, expect, it, vi } from "vitest";
import { actionSpec, outputSchema } from "@onebigtalk/prompts";
import { AiActionError, SPARK_PACK_LIMIT_MESSAGE, runAiAction, type AiDeps, type Member } from "@/lib/ai/runAiAction";
import { loadGateContext, loadMember } from "@/lib/ai/context";
import { COMPLIANCE_NOTICE, attemptToken, complianceNotice, generationId, replacingAttempt, runActionForUser } from "@/lib/ai/server";
import { SCRIPT_RUBRIC_CRITERIA, checkOutput } from "@/lib/ai/outputChecks";
import { POST as aiPost } from "@/app/api/ai/[action]/route";

// ASTRA audit, Batch 3, the AI door: privacy settings that fail closed (ASTRA-10), no second charge on a retry
// (ASTRA-11), blocked drafts never delivered (ASTRA-12), the one free Pitch Pack (ASTRA-14), one reservation with one
// release (ASTRA-15, ASTRA-16) and a complete script rubric (ASTRA-23).

const mocks = vi.hoisted(() => ({
  tables: {} as Record<string, { data: unknown; error: unknown }>,
  rpcs: {} as Record<string, { data: unknown; error: unknown }>,
  rpcCalls: [] as { name: string; args: unknown }[],
  deps: { current: null as unknown },
  runOverride: { current: null as null | (() => Promise<unknown>) },
  reportError: vi.fn(),
}));
function db() {
  const builder = (table: string) => {
    const result = () => Promise.resolve(mocks.tables[table] ?? { data: null, error: null });
    const b: Record<string, unknown> = {};
    for (const m of ["select", "eq", "neq", "in", "not", "is", "order", "limit", "insert", "update"]) b[m] = () => b;
    b.maybeSingle = result; b.single = result;
    b.then = (resolve: (v: unknown) => unknown, reject: (e: unknown) => unknown) => result().then(resolve, reject);
    return b;
  };
  return { from: builder, rpc: (name: string, args: unknown) => { mocks.rpcCalls.push({ name, args }); return Promise.resolve(mocks.rpcs[name] ?? { data: null, error: null }); } };
}
vi.mock("@/lib/supabase/server", () => ({ currentUser: async () => ({ id: "u1" }), supabaseServer: async () => db() }));
vi.mock("@/lib/supabase/admin", () => ({ supabaseAdmin: () => db() }));
vi.mock("@/lib/analytics/server", () => ({ trackLater: vi.fn() }));
vi.mock("@/lib/errors/report", () => ({ reportError: mocks.reportError }));
vi.mock("@/lib/phase2-gate", () => ({ phase2Gate: async () => ({ ok: true }), phase2MasterFlag: () => "phase2b" }));
vi.mock("@/lib/phase2-server", () => ({ lockedScript: async () => ({ text: "", locked: false }) }));
vi.mock("@/lib/security/rateLimit", () => ({ LIMITS: {}, visitorUnderLimit: async () => true }));
vi.mock("@/lib/ai/deps", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@/lib/ai/deps")>();
  return { ...actual, realAiDeps: () => mocks.deps.current ?? actual.realAiDeps() };
});
vi.mock("@/lib/ai/runAiAction", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@/lib/ai/runAiAction")>();
  return { ...actual, runAiAction: (...args: Parameters<typeof actual.runAiAction>) => mocks.runOverride.current ? mocks.runOverride.current() : actual.runAiAction(...args) };
});

const member: Member = { id: "u1", role: "member", plan: "regular", hasMemberAccess: true, aiEnabled: true };
const free: Member = { ...member, plan: "spark", hasMemberAccess: false };
const lintSchema = JSON.stringify(outputSchema("linter"));

// A value that satisfies one of the library's output schemas, so any action can be run without a model.
function sample(schema: any): unknown {
  if (schema.type === "object") return Object.fromEntries((schema.required ?? Object.keys(schema.properties ?? {})).map((k: string) => [k, sample(schema.properties[k])]));
  if (schema.type === "array") return [sample(schema.items ?? { type: "string" })];
  if (schema.type === "string") return schema.enum?.[0] ?? "A plain sentence about the idea.";
  if (schema.type === "integer" || schema.type === "number") return schema.minimum ?? 1;
  if (schema.type === "boolean") return false;
  return null;
}
const rubric = (criteria: number[]) => ({ scores: criteria.map((criterion) => ({ criterion, level: 3, reason: "clear" })), lock_gate_passed: true, quirks: [], strongest_line: "a", weakest_line: "b", next_step: "c" });
const rubricVars = { script_json: "{}", slot_minutes: "10", target_wpm: "150", word_count: "1450" };
const allCriteria = Array.from({ length: SCRIPT_RUBRIC_CRITERIA }, (_, i) => i + 1);

// The database side of metering, in memory: one reservation, one release, one finish.
function fake(opts: { lint?: unknown; output?: unknown; modelFails?: boolean; reserveError?: string; cacheReadFails?: boolean; flags?: Record<string, boolean> } = {}) {
  const state = { reserved: [] as any[], released: [] as any[], finished: [] as any[], logs: [] as any[], calls: 0, cache: new Map<string, unknown>(), scopes: new Set<string>() };
  const deps: AiDeps = {
    flagEnabled: async (key) => opts.flags?.[key] ?? true,
    reserveUsage: async (r) => {
      if (opts.reserveError) throw new Error(opts.reserveError);
      const paid = !!r.allowanceScope && state.scopes.has(r.allowanceScope);
      if (paid && !r.fairUseKey) return { ledgerId: null, credits: 0, allowanceTaken: false, fairUseTaken: false };
      if (r.allowanceScope) state.scopes.add(r.allowanceScope);
      state.reserved.push(r);
      return { ledgerId: state.reserved.length, credits: r.credits, allowanceTaken: !!r.allowanceKey, fairUseTaken: !!r.fairUseKey };
    },
    releaseUsage: async (id, note) => { state.released.push({ id, note }); },
    // Mirrors finish_ai_call: the delivered call's log entry is written with the charge and the saved result.
    finishUsage: async (done) => { state.finished.push(done); if (!state.logs.some((row) => row.id === done.call.id)) state.logs.push(done.call); if (done.cacheKey) state.cache.set(`${done.userId}:${done.cacheKey}`, done.result); },
    callModel: async (_model, _system, _user, schema) => {
      state.calls++;
      if (opts.modelFails) throw new Error("boom");
      const linter = JSON.stringify(schema) === lintSchema;
      const out = linter ? (opts.lint !== undefined ? opts.lint : { flags: [], self_promotion_score: 0, blocking: false }) : (opts.output !== undefined ? opts.output : sample(schema));
      return { text: JSON.stringify(out), inputTokens: 100, outputTokens: 50, latencyMs: 10 };
    },
    logCall: async (row) => { state.logs.push(row); return `llm_${state.logs.length}`; },
    getCachedResult: async (u, k) => { if (opts.cacheReadFails) throw new Error("connection reset"); return (state.cache.get(`${u}:${k}`) as any) ?? null; },
    reportIssue: vi.fn(),
  };
  return { deps, state };
}
const blockingVerdict = { flags: [{ rule: "R2", quote: "my book", why: "selling", fix: "the research" }], self_promotion_score: 3, blocking: true };
const titleVars = { locked_idea: "Checklists fail when the most junior person cannot stop the room", audience: "hospital teams", notes: "none" };
const personalizationVars = { pitch_pack: "{}", event_json: "{}", form_fields: "[]", profile: "" };
const sectionVars = (id: string) => ({ section_id: id, kind: "evidence", target_words: "200", writing_sample: "", outline_json: "{}", prior_text: "", profile: "" });

beforeEach(() => {
  mocks.tables = { user_roles: { data: { role: "member" }, error: null }, memberships: { data: { plan: "regular" }, error: null }, profiles: { data: { ai_enabled: true }, error: null }, talks: { data: { id: "t1" }, error: null } };
  mocks.rpcs = { has_member_access: { data: true, error: null } };
  mocks.rpcCalls = []; mocks.deps.current = null; mocks.runOverride.current = null; mocks.reportError.mockReset();
});

describe("ASTRA-10 a setting that cannot be read is never treated as AI switched on", () => {
  it.each(["user_roles", "memberships", "profiles"])("an error reading %s stops the request with TRY_AGAIN", async (table) => {
    mocks.tables[table] = { data: null, error: { message: "connection reset" } };
    await expect(loadMember(db() as never, "u1")).rejects.toMatchObject({ code: "TRY_AGAIN", message: "We could not load your settings. Nothing was sent or charged. Try again." });
  });
  it("an error reading the member's access stops the request too", async () => {
    mocks.rpcs.has_member_access = { data: null, error: { message: "timeout" } };
    await expect(loadMember(db() as never, "u1")).rejects.toBeInstanceOf(AiActionError);
  });
  it("a missing profile row with no error is an account being set up: the default (on) applies; a stored off stays off", async () => {
    mocks.tables.profiles = { data: null, error: null };
    expect(await loadMember(db() as never, "u1")).toMatchObject({ aiEnabled: true, hasMemberAccess: true, plan: "regular", role: "member" });
    mocks.tables.profiles = { data: { ai_enabled: false }, error: null };
    expect((await loadMember(db() as never, "u1")).aiEnabled).toBe(false);
  });
  it("the opt-out read failing means nothing is sent to the model and nothing is reserved", async () => {
    const { deps, state } = fake(); mocks.deps.current = deps;
    mocks.tables.profiles = { data: null, error: { message: "connection reset" } };
    const r = await runActionForUser("title_workshop", { talkId: "t1", vars: titleVars });
    expect(r).toMatchObject({ ok: false, code: "TRY_AGAIN" });
    expect(state.calls).toBe(0); expect(state.reserved).toHaveLength(0);
    expect(mocks.reportError).toHaveBeenCalledWith(expect.any(AiActionError), "ai_action", { action: "title_workshop", code: "TRY_AGAIN" });
  });
  it("an event whose AI policy cannot be read blocks, instead of passing as no restriction known", async () => {
    mocks.tables.applications = { data: { research_answers: {}, event_id: "e1" }, error: null };
    mocks.tables.events = { data: null, error: { message: "timeout" } };
    await expect(loadGateContext(db() as never, "u1", { applicationId: "a1", vars: {} })).rejects.toMatchObject({ code: "TRY_AGAIN" });
    const { deps, state } = fake(); mocks.deps.current = deps;
    expect(await runActionForUser("personalization", { applicationId: "a1", vars: personalizationVars })).toMatchObject({ ok: false, code: "TRY_AGAIN" });
    expect(state.calls).toBe(0);
    // Readable: a prohibited event is prohibited, an event with no stated policy is unknown.
    mocks.tables.events = { data: { ai_policy: "prohibited" }, error: null };
    expect((await loadGateContext(db() as never, "u1", { applicationId: "a1", vars: {} })).eventAiPolicy).toBe("prohibited");
    mocks.tables.events = { data: null, error: null };
    expect((await loadGateContext(db() as never, "u1", { applicationId: "a1", vars: {} })).eventAiPolicy).toBe("unknown");
  });
  it.each([["talkId", "ideas"], ["briefId", "idea_briefs"], ["outlineVersionId", "outline_versions"], ["applicationId", "applications"], ["scriptId", "scripts"], ["dossierId", "idea_dossiers"]])("a gate fact that cannot be read (%s) stops the request", async (key, table) => {
    mocks.tables[table] = { data: null, error: { message: "timeout" } };
    await expect(loadGateContext(db() as never, "u1", { [key]: "x1", vars: {} })).rejects.toMatchObject({ code: "TRY_AGAIN" });
  });
});

describe("ASTRA-11 a retry of the same attempt is not charged again", () => {
  it("attemptToken is stable for the same destination state and changes when it changes", () => {
    expect(attemptToken(["variant-1", "pack-1"])).toBe(attemptToken(["variant-1", "pack-1"]));
    expect(attemptToken([null, "pack-1"])).toBe(attemptToken([undefined, "pack-1"]));
    expect(attemptToken([null, "pack-1"])).not.toBe(attemptToken(["variant-1", "pack-1"]));
    expect(attemptToken(["a", "b"])).not.toBe(attemptToken(["ab"]));
  });
  it("results that are shown and not saved use the result on screen as the attempt", () => {
    expect(replacingAttempt(undefined)).toBe(replacingAttempt(null));
    expect(replacingAttempt("g1")).not.toBe(replacingAttempt(undefined));
    const first = generationId({ llmCallId: "llm_1", output: { text: "a" } });
    expect(first).toBe(generationId({ llmCallId: "llm_1", output: { text: "a" } }));
    expect(generationId({ llmCallId: "llm_2", output: { text: "b" } }, first)).not.toBe(first);
  });
  it("the same action, inputs and attempt share one result and one reservation; a new attempt or key is a new generation", async () => {
    const { deps, state } = fake(); mocks.deps.current = deps;
    const req = { talkId: "t1", vars: titleVars, attempt: attemptToken(["pack-1"]), idempotencyKey: "title:t1" };
    const a = await runActionForUser("title_workshop", req);
    const b = await runActionForUser("title_workshop", req);
    expect(a.ok && b.ok && a.result.llmCallId === b.result.llmCallId).toBe(true);
    expect(state.calls).toBe(2);   // one generation and its linter, once
    expect(state.reserved).toHaveLength(1);
    await runActionForUser("title_workshop", { ...req, attempt: attemptToken(["pack-2"]) });
    expect(state.reserved).toHaveLength(2);
    // The idempotency key is part of the identity: it used to be ignored.
    await runActionForUser("title_workshop", { ...req, idempotencyKey: "title:t2" });
    expect(state.reserved).toHaveLength(3);
  });
  it("saved results that cannot be read stop the request before anything is reserved or sent", async () => {
    const { deps, state } = fake({ cacheReadFails: true });
    await expect(runAiAction("title_workshop", titleVars, member, { cacheResult: true }, "k1", deps)).rejects.toMatchObject({ code: "TRY_AGAIN", message: "We could not check for your earlier result. Nothing was sent or charged. Try again." });
    expect(state.reserved).toHaveLength(0); expect(state.calls).toBe(0);
  });
  it("the charge and the saved result are written in one step", async () => {
    const { deps, state } = fake();
    const r = await runAiAction("title_workshop", titleVars, member, { cacheResult: true }, "k2", deps);
    expect(state.finished).toHaveLength(1);
    expect(state.finished[0]).toMatchObject({ userId: "u1", ledgerId: 1, call: { id: r.llmCallId, status: "ok", creditsLedgerId: 1 }, cacheKey: expect.any(String), result: r });
  });
  it("the real adapters raise database errors and send the reservation, the charge and the result together", async () => {
    const { realAiDeps } = await vi.importActual<typeof import("@/lib/ai/deps")>("@/lib/ai/deps");
    const deps = realAiDeps();
    mocks.rpcs.ai_result_get = { data: null, error: { message: "cache down" } };
    await expect(deps.getCachedResult?.("u1", "key")).rejects.toThrow("cache down");
    mocks.rpcs.ai_result_get = { data: null, error: null };
    expect(await deps.getCachedResult?.("u1", "key")).toBeNull();

    mocks.rpcs.reserve_ai_usage = { data: { ledger_id: "41", credits: 15, allowance_taken: true, fair_use_taken: false }, error: null };
    expect(await deps.reserveUsage({ userId: "u1", action: "personalization", credits: 15, idempotencyKey: "k", talkId: "t1", allowanceKey: "tailored_application" })).toEqual({ ledgerId: 41, credits: 15, allowanceTaken: true, fairUseTaken: false });
    expect(mocks.rpcCalls.at(-1)).toEqual({ name: "reserve_ai_usage", args: { p_user: "u1", p_action: "personalization", p_credits: 15, p_idempotency_key: "k", p_talk: "t1", p_allowance_key: "tailored_application", p_allowance_scope: null, p_fair_use_key: null, p_fair_use_cap: null } });
    mocks.rpcs.reserve_ai_usage = { data: { ledger_id: null, credits: 0, allowance_taken: false, fair_use_taken: false }, error: null };
    expect((await deps.reserveUsage({ userId: "u1", action: "script_section", credits: 60, idempotencyKey: "k" })).ledgerId).toBeNull();
    mocks.rpcs.reserve_ai_usage = { data: null, error: { message: "SPARK_PACK_LIMIT: the free plan includes one Pitch Pack" } };
    await expect(deps.reserveUsage({ userId: "u1", action: "pitch_pack", credits: 15, idempotencyKey: "k" })).rejects.toThrow(/^SPARK_PACK_LIMIT/);

    const result = { output: {}, flags: [], blocking: false, linterRan: true, llmCallId: "c1", promptVersion: "v", model: "m", creditsCharged: 15 };
    const call = { id: "c1", userId: "u1", talkId: "t1", actionKey: "personalization", model: "m", promptVersion: "v", inputTokens: 10, outputTokens: 20, cacheReadTokens: 5, costUsd: 0.001, latencyMs: 900, creditsCharged: 15, status: "ok", creditsLedgerId: 41 };
    // The finish step answers with what it charged (migration 35); the adapter hands that on.
    mocks.rpcs.finish_ai_call = { data: { call_id: "c1", outcome: "charged", charged: 15, result: null }, error: null };
    expect(await deps.finishUsage({ userId: "u1", ledgerId: 41, call, cacheKey: "ck", result })).toEqual({ creditsCharged: 15, result: null });
    // One database call carries the delivered call's log entry, the charge and the saved result (migration 34). A
    // request with no claim sends none.
    expect(mocks.rpcCalls.at(-1)).toEqual({ name: "finish_ai_call", args: { p_user: "u1", p_ledger_id: 41, p_cache_key: "ck", p_result: result,
      p_call: { id: "c1", talk_id: "t1", action_key: "personalization", model: "m", prompt_version: "v", input_tokens: 10, output_tokens: 20, cache_read_tokens: 5, cost_usd: 0.001, latency_ms: 900, credits_charged: 15 },
      p_claim_key: null, p_claim_token: null } });
    await deps.releaseUsage(41, "model failed");
    expect(mocks.rpcCalls.at(-1)).toEqual({ name: "release_ai_usage", args: { p_ledger_id: 41, p_note: "model failed" } });
    mocks.rpcs.finish_ai_call = { data: null, error: { message: "ledger down" } };
    await expect(deps.finishUsage({ userId: "u1", ledgerId: 41, call, cacheKey: "ck", result })).rejects.toThrow("ledger down");
  });
});

describe("ASTRA-12 a draft the content check blocks is not delivered", () => {
  it("runActionForUser returns COMPLIANCE_BLOCKED with the flags; nothing is charged or saved", async () => {
    const { deps, state } = fake({ lint: blockingVerdict }); mocks.deps.current = deps;
    const r = await runActionForUser("title_workshop", { talkId: "t1", vars: titleVars });
    expect(r).toMatchObject({ ok: false, code: "COMPLIANCE_BLOCKED", detail: { flags: blockingVerdict.flags } });
    expect(state.released).toEqual([{ id: 1, note: "blocked by linter" }]);
    expect(state.finished).toHaveLength(0); expect(state.cache.size).toBe(0);
    expect(state.logs.find((l) => l.actionKey === "title_workshop")).toMatchObject({ status: "blocked_by_linter", creditsCharged: 0 });
  });
  it("complianceNotice speaks only when the check could not run", () => {
    expect(complianceNotice({ linterRan: true })).toBeNull();
    expect(complianceNotice({ linterRan: false })).toBe(COMPLIANCE_NOTICE);
    expect(complianceNotice(null)).toBeNull();
  });
  it("a linter reply that is not a verdict gives a result that carries the notice", async () => {
    const { deps } = fake({ lint: {} }); mocks.deps.current = deps;
    const r = await runActionForUser("title_workshop", { talkId: "t1", vars: titleVars });
    expect(r.ok && r.result.linterRan).toBe(false);
    expect(r.ok && complianceNotice(r.result)).toBe(COMPLIANCE_NOTICE);
  });
  const post = (action: string, body: unknown) => aiPost(new Request(`https://example.org/api/ai/${action}`, { method: "POST", body: JSON.stringify(body) }), { params: Promise.resolve({ action }) });
  it("the member route answers 422 with the flags for a blocked draft and never the draft", async () => {
    mocks.deps.current = fake({ lint: blockingVerdict }).deps;
    const res = await post("title_workshop", { talkId: "t1", vars: titleVars });
    expect(res.status).toBe(422);
    const body = await res.json();
    expect(body).toMatchObject({ error: "COMPLIANCE_BLOCKED", flags: blockingVerdict.flags });
    expect(body).not.toHaveProperty("output");
  });
  it("the member route returns the output with its flags and whether the check ran", async () => {
    const flags = [{ rule: "R4", quote: "everyone knows", why: "unsupported", fix: "name the source" }];
    mocks.deps.current = fake({ lint: { flags, self_promotion_score: 0, blocking: false } }).deps;
    const ok = await post("title_workshop", { talkId: "t1", vars: titleVars });
    expect(ok.status).toBe(200);
    expect(await ok.json()).toEqual({ output: sample(outputSchema("title_workshop")), flags, linterRan: true, generation: expect.stringMatching(/^[0-9a-f]{32}$/) });
    mocks.deps.current = fake({ lint: {} }).deps;
    expect(await (await post("title_workshop", { talkId: "t1", vars: titleVars })).json()).toMatchObject({ linterRan: false, flags: [] });
  });
  it("the member route answers 503 when settings cannot be read", async () => {
    mocks.deps.current = fake().deps;
    mocks.tables.profiles = { data: null, error: { message: "timeout" } };
    const res = await post("title_workshop", { talkId: "t1", vars: titleVars });
    expect(res.status).toBe(503); expect((await res.json()).error).toBe("TRY_AGAIN");
  });
  it("the public route answers 422 for a blocked draft as well", async () => {
    mocks.deps.current = fake().deps;
    mocks.runOverride.current = async () => { throw new AiActionError("COMPLIANCE_BLOCKED", "This draft did not pass the content guidelines check.", { flags: blockingVerdict.flags }); };
    const res = await post("idea_test", { vars: { sentence: "One idea" } });
    expect(res.status).toBe(422); expect((await res.json()).error).toBe("COMPLIANCE_BLOCKED");
  });
});

describe("ASTRA-14 the free plan includes one Pitch Pack", () => {
  it("a refusal from the database becomes SPARK_PACK_LIMIT in plain words, before any model call", async () => {
    const { deps, state } = fake({ reserveError: "SPARK_PACK_LIMIT: the free plan includes one Pitch Pack" });
    const vars = { idea_json: "{}", expansion_json: "none", profile: "", prior_stages: "none", voice_sample: "none provided" };
    await expect(runAiAction("pitch_pack", vars, free, { ideaLocked: true }, "pack", deps)).rejects.toMatchObject({ code: "SPARK_PACK_LIMIT", message: SPARK_PACK_LIMIT_MESSAGE });
    expect(state.calls).toBe(0); expect(state.released).toHaveLength(0);
    expect(actionSpec("pitch_pack").plan).toBe("spark");
  });
});

describe("ASTRA-15 and ASTRA-16 one reservation, released by its own id", () => {
  it("a script draft reserves once with its scope; later sections reserve nothing and have nothing to release", async () => {
    const { deps, state } = fake();
    const ctx = { outlineStatus: "final" as const, allowanceScopeId: "draft-1" };
    const first = await runAiAction("script_section", sectionVars("s1"), member, ctx, "script:draft-1:s1", deps);
    expect(state.reserved).toHaveLength(1);
    expect(state.reserved[0]).toMatchObject({ credits: 60, allowanceKey: "script_draft", allowanceScope: `${actionSpec("script_section").allowanceOncePer}:draft-1` });
    expect(first.creditsCharged).toBe(60);
    const second = await runAiAction("script_section", sectionVars("s2"), member, ctx, "script:draft-1:s2", deps);
    expect(second.creditsCharged).toBe(0); expect(state.reserved).toHaveLength(1);
    expect(state.logs.filter((l) => l.actionKey === "script_section").map((l) => l.creditsLedgerId)).toEqual([1, undefined]);

    const failing = fake({ modelFails: true });
    failing.state.scopes.add(`${actionSpec("script_section").allowanceOncePer}:draft-1`);   // the draft is already paid for
    await expect(runAiAction("script_section", sectionVars("s3"), member, ctx, "script:draft-1:s3", failing.deps)).rejects.toMatchObject({ code: "MODEL_FAILED" });
    expect(failing.state.released).toHaveLength(0);
  });
  it("every failure path releases the same ledger row once, and each attempt reserves under its own key", async () => {
    const failed = fake({ modelFails: true });
    await expect(runAiAction("title_workshop", titleVars, member, {}, "same", failed.deps)).rejects.toMatchObject({ code: "MODEL_FAILED" });
    await expect(runAiAction("title_workshop", titleVars, member, {}, "same", failed.deps)).rejects.toMatchObject({ code: "MODEL_FAILED" });
    expect(failed.state.released).toEqual([{ id: 1, note: "model failed" }, { id: 2, note: "model failed" }]);
    expect(failed.state.reserved[0].idempotencyKey).not.toBe(failed.state.reserved[1].idempotencyKey);
    expect(failed.state.finished).toHaveLength(0);
  });
});

describe("ASTRA-23 a script rubric must score every criterion exactly once", () => {
  it("checkOutput accepts a complete rubric and refuses a missing, repeated or unknown criterion", () => {
    expect(() => checkOutput("script_rubric", rubric(allCriteria))).not.toThrow();
    expect(() => checkOutput("script_rubric", rubric(allCriteria.slice(0, 10)))).toThrow(/1 criteria missing/);
    expect(() => checkOutput("script_rubric", rubric([...allCriteria.slice(0, 10), 10]))).toThrow(/scored twice/);
    expect(() => checkOutput("script_rubric", { scores: "none" })).toThrow(/scores missing/);
    expect(() => checkOutput("outline", { sections: [{ purpose: "Open with the night shift", talking_points: [] }] })).not.toThrow();
  });
  it.each([["missing criterion 11", rubric(allCriteria.slice(0, 10))], ["criterion 3 scored twice", rubric([...allCriteria, 3])]])("a rubric with %s is BAD_OUTPUT: released, not saved, not charged", async (_name, output) => {
    const { deps, state } = fake({ output });
    await expect(runAiAction("script_rubric", rubricVars, member, { cacheResult: true }, "rubric", deps)).rejects.toMatchObject({ code: "BAD_OUTPUT" });
    expect(state.released).toEqual([{ id: 1, note: "bad output" }]);
    expect(state.finished).toHaveLength(0); expect(state.cache.size).toBe(0);
    expect(state.logs.at(-1)).toMatchObject({ status: "error", errorCode: "BAD_OUTPUT", creditsCharged: 0 });
  });
  it("a complete rubric is delivered and charged", async () => {
    const { deps, state } = fake({ output: rubric(allCriteria) });
    const r = await runAiAction<{ scores: unknown[] }>("script_rubric", rubricVars, member, {}, "rubric-ok", deps);
    expect(r.output.scores).toHaveLength(SCRIPT_RUBRIC_CRITERIA); expect(state.finished).toHaveLength(1);
  });
});
