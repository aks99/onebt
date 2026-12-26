import { describe, it, expect, vi } from "vitest";
import { inputChars, runAiAction, AiActionError, collectText, validate, type AiDeps, type Member } from "@/lib/ai/runAiAction";
import { buildPrompt, registry, outputSchema } from "@onebigtalk/prompts";
import { withOneRetry } from "@/lib/find/priorStages";
import { friendlyDatabaseError } from "@/lib/errors/friendly";
import { cachedSystemBlock } from "@/lib/ai/deps";

vi.mock("node:fs", async (importOriginal) => {
  const fs = await importOriginal<typeof import("node:fs")>();
  return {
    ...fs,
    readFileSync: (file: Parameters<typeof fs.readFileSync>[0], encoding?: BufferEncoding) => {
      if (String(file).endsWith("/actions/idea_scorecard/v2-test.md")) return "Evaluated scorecard: {{idea_json}}";
      if (String(file).endsWith("/actions/idea_scorecard/v3-test.md")) return "{{unsupported_input}}";
      return fs.readFileSync(file, encoding);
    },
  };
});

const member: Member = { id: "u1", role: "member", plan: "founding", hasMemberAccess: true, aiEnabled: true };
const free: Member = { id: "u2", role: "member", plan: "spark", hasMemberAccess: false, aiEnabled: true };

// A fake world: counts every call so the tests can assert the credit flow precisely.
function fake(opts: { flags?: Record<string, boolean>; allowanceFails?: boolean; modelFails?: boolean; badOutput?: boolean; lintBlocking?: boolean; lintReply?: unknown; settled?: number; sparkPackUsed?: boolean; outputs?: Record<string, unknown> } = {}) {
  const state = { reserved: [] as any[], settled: [] as any[], released: [] as any[], finished: [] as any[], logs: [] as any[], allowances: [] as string[], fairUse: [] as string[], calls: 0, cache: new Map<string, any>(), scopes: new Set<string>() };
  const okOutputs: Record<string, unknown> = {
    outline: { sections: [{ id: "s1", kind: "hook", purpose: "care", talking_points: [{ id: "p1", kind: "story", text: "the 3 am shift", source: "brief", consent: "pseudonymized" }], story_slot: true, target_seconds: 90, target_words: 220, ending_point: false, claims_needing_sources: [] }], total_words: 220, notes: [] },
    script_section: { text: "It is three in the morning and the checklist has just been read aloud.", word_count: 14, covered_point_ids: ["p1"], uncovered: [], claims: [] },
    personalization: { fields: [{ key: "why_this", text: "Thresholds is the theme this year." }], what_changed: [], cautions: ["No local connection on file; none was invented."], theme_phrases_used: ["Thresholds"] },
    idea_scorecard: { scores: [{ criterion: 1, level: 1, reason: "be your authentic self is a platitude" }], gate_passed: false, fixes: ["name the belief it challenges"], similar_talks_to_check: [] },
    idea_test: { idea_or_topic: "topic", idea_or_pitch: "no", who_disagrees: "nobody yet", evidence_needed: "a number", open_questions: ["what changes", "for whom"] },
    beat_map: { beats: [{ order: 1, section_id: "s1", text: "It is three", first_words: "It is three", purpose: "care", target_seconds: 28 }] },
    linter: opts.lintReply !== undefined ? opts.lintReply : opts.lintBlocking
      ? { flags: [{ rule: "R2", quote: "my book", why: "selling", fix: "the research" }], self_promotion_score: 2, blocking: true }
      : { flags: [], self_promotion_score: 0, blocking: false },
    ...opts.outputs,
  };
  const deps: AiDeps = {
    flagEnabled: async (k) => opts.flags?.[k] ?? false,
    // The database side of one reservation (reserve_ai_usage): everything is taken together, or nothing is.
    reserveUsage: async (r) => {
      if (opts.sparkPackUsed && r.action === "pitch_pack") throw new Error("SPARK_PACK_LIMIT: the free plan includes one Pitch Pack");
      let credits = r.credits; let allowanceTaken = !!r.allowanceKey;
      if (r.allowanceKey && r.allowanceScope && state.scopes.has(r.allowanceScope)) { allowanceTaken = false; credits = 0; }   // this piece of work is already paid for
      if (allowanceTaken && opts.allowanceFails) throw new Error("ALLOWANCE_EXHAUSTED: you have used this month's 3 script drafts. Resets 01 Dec.");
      if (credits > 0 && (opts.settled ?? 0) + credits > 1200) throw new Error("COST_CAP_REACHED");
      if (!(credits > 0 || allowanceTaken || r.fairUseKey)) return { ledgerId: null, credits: 0, allowanceTaken: false, fairUseTaken: false };
      if (allowanceTaken) { state.allowances.push(r.allowanceKey ?? ""); if (r.allowanceScope) state.scopes.add(r.allowanceScope); }
      if (r.fairUseKey) state.fairUse.push(r.fairUseKey);
      const row = { id: state.reserved.length + 1, status: "reserved", u: r.userId, a: r.action, c: credits, k: r.idempotencyKey, request: r, allowanceTaken };
      state.reserved.push(row);
      return { ledgerId: row.id, credits, allowanceTaken, fairUseTaken: !!r.fairUseKey };
    },
    releaseUsage: async (id, note) => {
      state.released.push({ id, note });
      const row = state.reserved.find((x) => x.id === id);
      if (row?.allowanceTaken && row.request.allowanceScope) state.scopes.delete(row.request.allowanceScope);
    },
    // Mirrors finish_ai_call (migration 34): the delivered call's log entry, the charge and the saved result are one write.
    finishUsage: async (done) => {
      state.finished.push(done);
      if (!state.logs.some((row) => row.id === done.call.id)) state.logs.push(done.call);
      if (done.ledgerId !== null) state.settled.push({ id: done.ledgerId, llm: done.call.id });
      if (done.cacheKey) state.cache.set(`${done.userId}:${done.cacheKey}`, done.result);
    },
    callModel: async (model, _system, _user, schema) => {
      state.calls++;
      if (opts.modelFails && state.calls === 1) throw new Error("boom");
      const key = Object.entries(okOutputs).find(([k]) => JSON.stringify(outputSchema(k)) === JSON.stringify(schema))?.[0] ?? "linter";
      const out = opts.badOutput && key !== "linter" ? { nonsense: true } : okOutputs[key];
      return { text: JSON.stringify(out), inputTokens: 1000, outputTokens: 300, cacheReadTokens: 800, latencyMs: 900 };
    },
    logCall: async (row) => { state.logs.push(row); return `llm_${state.logs.length}`; },
    getCachedResult: async (u, k) => state.cache.get(`${u}:${k}`) ?? null,
  };
  return { deps, state };
}

const outlineVars = { slot_minutes: 10, target_wpm: 150, word_budget: 1450, structure_template: "ted_four_beat", idea_brief: {}, idea_json: {}, expansion_json: {}, profile: {} };

describe("runAiAction gates", () => {
  it.each(["pitch_pack", "bio_updater"])("refuses a paused member's %s before charging", async (action) => {
    const { deps, state } = fake();
    deps.pausedUntil = async () => "2027-07-20T12:00:00Z";
    await expect(runAiAction(action, {}, { ...member, hasMemberAccess: false }, { ideaLocked: true }, "paused", deps))
      .rejects.toMatchObject({ code: "PLAN_PAUSED", message: expect.stringContaining("July 20, 2027") });
    expect(state.reserved).toHaveLength(0);
    expect(state.calls).toBe(0);
  });
  it("refuses an outline from a brief under 500 characters, with nothing charged", async () => {
    const { deps, state } = fake();
    await expect(runAiAction("outline", outlineVars, member, { briefCharCount: 499, ideaLocked: true }, "k1", deps)).rejects.toMatchObject({ code: "BRIEF_TOO_SHORT" });
    expect(state.reserved).toHaveLength(0); expect(state.allowances).toHaveLength(0); expect(state.calls).toBe(0);
  });
  it("accepts an outline at exactly 500 characters", async () => {
    const { deps, state } = fake();
    const r = await runAiAction("outline", outlineVars, member, { briefCharCount: 500, ideaLocked: true }, "k2", deps);
    expect(r.creditsCharged).toBe(20); expect(state.allowances).toEqual(["outline"]); expect(state.settled).toHaveLength(1);
  });
  it("refuses a script section until the outline is final", async () => {
    const { deps, state } = fake();
    await expect(runAiAction("script_section", { section_id: "s1", kind: "hook", target_words: 200, writing_sample: "", outline_json: {}, prior_text: "", profile: {} }, member, { outlineStatus: "draft" }, "k3", deps)).rejects.toMatchObject({ code: "OUTLINE_NOT_FINAL" });
    expect(state.calls).toBe(0);
  });
  it("refuses personalization before the research step", async () => {
    const { deps } = fake();
    await expect(runAiAction("personalization", { pitch_pack: {}, event_json: {}, form_fields: [], profile: {} }, member, { researchComplete: false }, "k4", deps)).rejects.toMatchObject({ code: "RESEARCH_STEP_INCOMPLETE" });
  });
  it("ASTRA-17 respects an organizer AI prohibition whether or not the feature flag is on", async () => {
    const vars = { pitch_pack: {}, event_json: {}, form_fields: [], profile: {} };
    const settings: Record<string, boolean>[] = [{}, { organizer_ai_policy_gate: false }, { organizer_ai_policy_gate: true }];
    for (const flags of settings) {
      const { deps, state } = fake({ flags });
      await expect(runAiAction("personalization", vars, member, { researchComplete: true, eventAiPolicy: "prohibited" }, "k5", deps)).rejects.toMatchObject({ code: "AI_PROHIBITED_BY_ORGANIZER" });
      expect(state.calls).toBe(0); expect(state.reserved).toHaveLength(0);
    }
    const allowed = fake();
    expect((await runAiAction("personalization", vars, member, { researchComplete: true, eventAiPolicy: "restricted" }, "k6", allowed.deps)).output).toBeTruthy();
  });
  it("requires a member plan for member actions and lets a free member score an idea", async () => {
    const { deps } = fake();
    await expect(runAiAction("outline", outlineVars, free, { briefCharCount: 900, ideaLocked: true }, "k7", deps)).rejects.toMatchObject({ code: "PLAN_REQUIRED" });
    const r = await runAiAction("idea_scorecard", { idea_json: {} }, free, {}, "k8", deps);
    expect((r.output as any).gate_passed).toBe(false);
  });
  it("allows the public Idea Test with no member and charges nothing, once its flag is on and the caller is under the limit", async () => {
    const { deps, state } = fake({ flags: { public_idea_test: true } });
    deps.publicRateLimit = async () => true;
    const claims: string[] = []; const releases: string[] = [];
    deps.claimAction = async (u, k) => { claims.push(`${u}:${k}`); return true; };
    deps.releaseAction = async (u, k) => { releases.push(`${u}:${k}`); };
    const r = await runAiAction("idea_test", { sentence: "Be your authentic self" }, null, {}, "k9", deps);
    expect(r.creditsCharged).toBe(0); expect(state.reserved).toHaveLength(0); expect(state.logs[0].userId).toBe("public");
    expect(claims).toHaveLength(0); expect(releases).toHaveLength(0);
  });
  it("keeps the public Idea Test off until its flag is switched on", async () => {
    const { deps, state } = fake();
    deps.publicRateLimit = async () => true;
    await expect(runAiAction("idea_test", { sentence: "Be your authentic self" }, null, {}, "k9a", deps)).rejects.toMatchObject({ code: "FEATURE_OFF" });
    expect(state.calls).toBe(0);
  });
  it.each([["quote_carousel", "quote_cards"], ["article_pitches", "article_pitches"]])("checks the %s feature flag before reserving credits", async (action, flag) => {
    const { deps, state } = fake({ flags: { [flag]: false, phase2_amplify: false } });
    await expect(runAiAction(action, {}, member, {}, `flag-${action}`, deps)).rejects.toMatchObject({ code: "FEATURE_OFF" });
    expect(state.calls).toBe(0); expect(state.reserved).toHaveLength(0);
    expect(registry.actions[action].flag).toBe(flag);
  });
  it("refuses a public action over the rate limit, and when no limiter is supplied, before any model call", async () => {
    const over = fake({ flags: { public_idea_test: true } });
    over.deps.publicRateLimit = async () => false;
    await expect(runAiAction("idea_test", { sentence: "One idea" }, null, {}, "k9b", over.deps)).rejects.toMatchObject({ code: "RATE_LIMITED" });
    const none = fake({ flags: { public_idea_test: true } });
    await expect(runAiAction("idea_test", { sentence: "One idea" }, null, {}, "k9c", none.deps)).rejects.toMatchObject({ code: "RATE_LIMITED" });
    expect(over.state.calls + none.state.calls).toBe(0);
  });
  it("refuses input over the action's size limit before any allowance, credit or model call", async () => {
    const pub = fake({ flags: { public_idea_test: true } });
    pub.deps.publicRateLimit = async () => true;
    await expect(runAiAction("idea_test", { sentence: "x".repeat(601) }, null, {}, "k9d", pub.deps)).rejects.toMatchObject({ code: "INPUT_TOO_LARGE", detail: { limit: 600 } });
    const { deps, state } = fake();
    await expect(runAiAction("script_section", { section_id: "s1", kind: "hook", target_words: "200", writing_sample: "", outline_json: "y".repeat(60_001), prior_text: "", profile: "" }, member, { outlineStatus: "final" }, "k9e", deps)).rejects.toMatchObject({ code: "INPUT_TOO_LARGE" });
    expect(state.calls).toBe(0); expect(state.allowances).toHaveLength(0); expect(state.reserved).toHaveLength(0); expect(pub.state.calls).toBe(0);
  });
  it("every action carries a size limit, and counting covers nested values", () => {
    for (const [key, spec] of Object.entries(registry.actions)) expect(spec.maxInputChars, key).toBeGreaterThan(0);
    expect(inputChars({ a: "abc", b: ["de", { c: "f" }], n: 12 })).toBe(1 + 3 + 1 + 2 + 1 + 1 + 1 + 2);
  });
  it("says when the linter could not run instead of showing a clean result", async () => {
    const { deps } = fake();
    const real = deps.callModel;
    deps.callModel = async (model, system, user, schema, max) => { if (JSON.stringify(schema) === JSON.stringify(outputSchema("linter"))) throw new Error("linter down"); return real(model, system, user, schema, max); };
    const r = await runAiAction("outline", outlineVars, member, { briefCharCount: 900, ideaLocked: true }, "k9f", deps);
    expect(r.linterRan).toBe(false); expect(r.blocking).toBe(false);
    const ok = fake();
    const r2 = await runAiAction("outline", outlineVars, member, { briefCharCount: 900, ideaLocked: true }, "k9g", ok.deps);
    expect(r2.linterRan).toBe(true);
  });
  it("caches identical script writing instructions and outline across sections", () => {
    const outline = JSON.stringify({ sections: Array.from({ length: 10 }, (_, i) => ({ id: `s${i + 1}`, purpose: "A detailed dramatic section purpose with concrete, sourced talking points and careful transitions.".repeat(5), talking_points: Array.from({ length: 5 }, (_, j) => ({ id: `p${i}-${j}`, text: "A grounded factual detail with context, source, uncertainty, and a clear human consequence.".repeat(2) })) })) });
    const base = { kind: "body", target_words: 300, writing_sample: "My distinctive speaking rhythm and vocabulary.", outline_json: outline, prior_text: "", profile: "Changing speaker profile." };
    const first = buildPrompt("script_section", { ...base, section_id: "s1" });
    const second = buildPrompt("script_section", { ...base, section_id: "s2", prior_text: "Prior section content." });
    expect(first.system).toBe(second.system);
    expect(first.system.length).toBeGreaterThanOrEqual(4100);
    expect(first.user).not.toContain("Finalized outline:");
    expect(first.user).not.toContain("Match the speaker's rhythm");
    expect(first.user).toContain("Write section s1");
    expect(first.user).toContain("Profile:");
    expect(cachedSystemBlock(first.system)).toEqual([{ type: "text", text: first.system, cache_control: { type: "ephemeral" } }]);
  });
  it("blocks when the member has switched AI off", async () => {
    const { deps } = fake();
    await expect(runAiAction("idea_scorecard", { idea_json: {} }, { ...member, aiEnabled: false }, {}, "k10", deps)).rejects.toMatchObject({ code: "AI_DISABLED" });
  });
  it("requires a locked script for the beat map", async () => {
    const { deps } = fake();
    await expect(runAiAction("beat_map", { script_json: {}, target_wpm: 150 }, member, { scriptLocked: false }, "k11", deps)).rejects.toMatchObject({ code: "SCRIPT_NOT_LOCKED" });
  });
});

describe("runAiAction credits and allowances", () => {
  it("translates an exhausted allowance into plain words and charges nothing", async () => {
    const { deps, state } = fake({ allowanceFails: true });
    await expect(runAiAction("outline", outlineVars, member, { briefCharCount: 900, ideaLocked: true }, "k12", deps)).rejects.toMatchObject({ code: "ALLOWANCE_EXHAUSTED", message: "You have used this month's 3 script drafts. Resets 01 Dec." });
    expect(state.reserved).toHaveLength(0);
  });
  it("releases the reservation when the model fails and logs the failure", async () => {
    const { deps, state } = fake({ modelFails: true });
    await expect(runAiAction("outline", outlineVars, member, { briefCharCount: 900, ideaLocked: true }, "k13", deps)).rejects.toMatchObject({ code: "MODEL_FAILED", message: "That did not go through. Nothing was lost and it did not count against your allowance. Please try again in a moment." });
    expect(state.released).toHaveLength(1); expect(state.settled).toHaveLength(0); expect(state.logs[0].status).toBe("error");
  });
  it("releases the reservation when the output fails the schema", async () => {
    const { deps, state } = fake({ badOutput: true });
    await expect(runAiAction("outline", outlineVars, member, { briefCharCount: 900, ideaLocked: true }, "k14", deps)).rejects.toMatchObject({ code: "BAD_OUTPUT" });
    expect(state.released).toHaveLength(1);
  });
  it("a retry with the same idempotency key returns the cached result and charges once", async () => {
    const { deps, state } = fake();
    const a = await runAiAction("outline", outlineVars, member, { briefCharCount: 900, ideaLocked: true, cacheResult: true }, "k15", deps);
    const b = await runAiAction("outline", outlineVars, member, { briefCharCount: 900, ideaLocked: true, cacheResult: true }, "k15", deps);
    expect(a.llmCallId).toBe(b.llmCallId); expect(state.reserved).toHaveLength(1); expect(state.allowances).toHaveLength(1);
  });
  it("BUG-15 pays for a fresh generation after cache expiry and reuses its result immediately", async () => {
    const { deps, state } = fake();
    const ctx = { cacheResult: true };
    const args = ["idea_scorecard", { idea_json: {} }, member, ctx, "cache-expiry", deps] as const;
    const original = await runAiAction(...args);

    const read = deps.getCachedResult!;
    const finish = deps.finishUsage;
    let expired = true;
    deps.getCachedResult = (userId, key) => expired ? Promise.resolve(null) : read(userId, key);
    deps.finishUsage = async (done) => { await finish(done); expired = false; };

    const refreshed = await runAiAction(...args);
    const replay = await runAiAction(...args);
    expect(refreshed.llmCallId).not.toBe(original.llmCallId);
    expect(replay).toEqual(refreshed);
    expect(state.reserved).toHaveLength(2);
    expect(state.reserved[1].k).not.toBe(state.reserved[0].k);
  });

  it("BUG-25 runs the deployed active prompt and changes the cache key when it is activated", async () => {
    const { deps, state } = fake();
    const model = vi.fn(deps.callModel);
    deps.callModel = model;
    const args = ["idea_scorecard", { idea_json: "The idea" }, member, { cacheResult: true }, "same-input", deps] as const;
    const bundled = await runAiAction(...args);
    deps.activePromptVersion = async () => "v2-test";
    const activated = await runAiAction(...args);

    expect(bundled.promptVersion).toBe("idea_scorecard.v1");
    expect(activated.promptVersion).toBe("idea_scorecard.v2-test");
    expect(model.mock.calls[1][2]).toBe("Evaluated scorecard: The idea");
    expect((await runAiAction(...args)).llmCallId).toBe(activated.llmCallId);
    expect(state.reserved).toHaveLength(2);
  });

  it("BUG-25 falls back when the activation lookup or deployed candidate is unusable", async () => {
    const { deps } = fake();
    const reports: unknown[] = [];
    deps.reportIssue = (_error, where, facts) => { reports.push([where, facts.active]); };
    const args = ["idea_scorecard", { idea_json: {} }, member, { cacheResult: true }, "fallback", deps] as const;
    deps.activePromptVersion = async () => { throw new Error("database unavailable"); };
    const fallback = await runAiAction(...args);
    expect(fallback.promptVersion).toBe("idea_scorecard.v1");
    for (const version of ["missing-file", "v3-test", "../outside"]) {
      deps.activePromptVersion = async () => version;
      expect(await runAiAction(...args)).toEqual(fallback);
    }
    // Every fallback is reported with the version that was supposed to run.
    expect(reports).toEqual(["unknown", "missing-file", "v3-test", "../outside"].map((active) => ["ai_prompt_fallback", active]));
  });

  it("blocks an identical concurrent request before it can call or charge the model", async () => {
    const { deps, state } = fake();
    let held = false;
    deps.claimAction = async () => { if (held) return false; held = true; return true; };
    deps.releaseAction = async () => { held = false; };
    const first = runAiAction("idea_scorecard", { idea_json: {} }, member, { cacheResult: true }, "same", deps);
    await expect(runAiAction("idea_scorecard", { idea_json: {} }, member, { cacheResult: true }, "same", deps)).rejects.toMatchObject({ code: "IN_PROGRESS" });
    await first;
    expect(state.calls).toBe(1); expect(state.reserved).toHaveLength(1);
  });
  it("a whole script draft uses one script draft and 60 credits, however many sections it has", async () => {
    const { deps, state } = fake();
    const vars = (id: string) => ({ section_id: id, kind: "evidence", target_words: "200", writing_sample: "", outline_json: "{}", prior_text: "", profile: "" });
    const ctx = { outlineStatus: "final" as const, allowanceScopeId: "draft-1", cacheResult: true };
    const charged: number[] = [];
    for (const id of ["s1", "s2", "s3", "s4", "s5", "s6", "s7"]) charged.push((await runAiAction("script_section", vars(id), member, ctx, `script:draft-1:${id}`, deps)).creditsCharged);
    expect(state.allowances).toEqual(["script_draft"]);          // one draft, not seven
    expect(charged).toEqual([60, 0, 0, 0, 0, 0, 0]); expect(state.reserved).toHaveLength(1);
    await runAiAction("script_section", vars("s1"), member, { ...ctx, allowanceScopeId: "draft-2" }, "script:draft-2:s1", deps);
    expect(state.allowances).toEqual(["script_draft", "script_draft"]);   // a second draft is a second draft
  });
  it("refuses a script section that names no draft, so a draft can never be charged per call by mistake", async () => {
    const { deps, state } = fake();
    await expect(runAiAction("script_section", { section_id: "s1", kind: "hook", target_words: "200", writing_sample: "", outline_json: "{}", prior_text: "", profile: "" }, member, { outlineStatus: "final" }, "k15b", deps)).rejects.toThrow(/SCOPE_REQUIRED/);
    expect(state.calls).toBe(0); expect(state.allowances).toHaveLength(0);
  });
  it("ASTRA-15 one release gives back everything the reservation took when the model fails or the output is unusable", async () => {
    const failed = fake({ modelFails: true });
    await expect(runAiAction("outline", outlineVars, member, { briefCharCount: 900, ideaLocked: true }, "k15c", failed.deps)).rejects.toMatchObject({ code: "MODEL_FAILED" });
    // The allowance and the credits ride on one ledger row, so one release (by that row's id) returns both.
    expect(failed.state.reserved).toHaveLength(1); expect(failed.state.reserved[0].request).toMatchObject({ allowanceKey: "outline", credits: 20 });
    expect(failed.state.released).toEqual([{ id: failed.state.reserved[0].id, note: "model failed" }]); expect(failed.state.finished).toHaveLength(0);
    const bad = fake({ badOutput: true });
    await expect(runAiAction("outline", outlineVars, member, { briefCharCount: 900, ideaLocked: true }, "k15d", bad.deps)).rejects.toMatchObject({ code: "BAD_OUTPUT" });
    expect(bad.state.released).toEqual([{ id: 1, note: "bad output" }]);
    // Fair use with no credits still gets a ledger row, so it is released the same way.
    const fair = fake({ modelFails: true });
    await expect(runAiAction("idea_scorecard", { idea_json: {} }, member, {}, "k15e", fair.deps)).rejects.toMatchObject({ code: "MODEL_FAILED" });
    expect(fair.state.reserved[0].request).toMatchObject({ fairUseKey: "scorecards" }); expect(fair.state.released).toHaveLength(1);
  });
  it("ASTRA-15 and ASTRA-16 the reservation is one database call, and the old separate consume, refund and settle steps are gone", async () => {
    const { deps, state } = fake();
    const reserve = vi.fn(deps.reserveUsage); deps.reserveUsage = reserve;
    await runAiAction("outline", outlineVars, member, { briefCharCount: 900, ideaLocked: true, talkId: "t1" }, "k15one", deps);
    expect(reserve).toHaveBeenCalledOnce();
    expect(reserve.mock.calls[0][0]).toMatchObject({ userId: "u1", action: "outline", credits: 20, talkId: "t1", allowanceKey: "outline", allowanceScope: undefined });
    expect(state.finished).toEqual([{ userId: "u1", ledgerId: 1, call: expect.objectContaining({ id: expect.any(String), actionKey: "outline", status: "ok", creditsCharged: 20, creditsLedgerId: 1 }), cacheKey: null, result: null }]);
    for (const gone of ["consumeAllowance", "consumeAllowanceOnce", "consumeFairUse", "refundAllowance", "refundFairUse", "reserveCredits", "settleCredits", "releaseCredits", "putCachedResult"]) expect(deps).not.toHaveProperty(gone);
  });
  it("a failed first section frees the draft, so the retry is still the same one draft", async () => {
    const { deps, state } = fake({ modelFails: true });   // the fake fails the first model call only
    const vars = { section_id: "s1", kind: "hook", target_words: "200", writing_sample: "", outline_json: "{}", prior_text: "", profile: "" };
    const ctx = { outlineStatus: "final" as const, allowanceScopeId: "draft-9", cacheResult: true };
    await expect(runAiAction("script_section", vars, member, ctx, "script:draft-9:s1", deps)).rejects.toMatchObject({ code: "MODEL_FAILED" });
    expect(state.released).toEqual([{ id: 1, note: "model failed" }]); expect(state.scopes.size).toBe(0);
    const r = await runAiAction("script_section", vars, member, ctx, "script:draft-9:s1", deps);
    expect(r.creditsCharged).toBe(60); expect(state.allowances).toEqual(["script_draft", "script_draft"]); expect(state.released).toHaveLength(1);
  });
  it("a reservation the monthly cap refuses takes nothing, so there is nothing to give back and no model call", async () => {
    const { deps, state } = fake({ settled: 1190 });
    await expect(runAiAction("outline", outlineVars, member, { briefCharCount: 900, ideaLocked: true }, "k15f", deps)).rejects.toMatchObject({ code: "COST_CAP_REACHED", message: "You have reached this month's limit. It resets on the first of next month." });
    expect(state.allowances).toHaveLength(0); expect(state.reserved).toHaveLength(0); expect(state.released).toHaveLength(0); expect(state.calls).toBe(0);
  });
  it("BUG-14 retries a failed ledger write and links the logged call to its reservation", async () => {
    const { deps, state } = fake();
    let failures = 1;
    const finish = deps.finishUsage;
    deps.finishUsage = async (done) => { if (failures-- > 0) throw new Error("ledger down"); return finish(done); };
    deps.reportIssue = vi.fn();
    await runAiAction("outline", outlineVars, member, { briefCharCount: 800, ideaLocked: true }, "retry-settle", deps);
    expect(state.settled).toHaveLength(1);
    expect(state.logs.find((row) => row.actionKey === "outline").creditsLedgerId).toBe(state.reserved[0].id);
    expect(deps.reportIssue).not.toHaveBeenCalled();
  });

  it("BUG-14 a ledger that stays down is reported and never costs the member their result, refund or real error", async () => {
    const { deps } = fake();
    deps.reportIssue = vi.fn();
    const finish = vi.fn(async () => { throw new Error("ledger down"); }); deps.finishUsage = finish;
    const done = await runAiAction("outline", outlineVars, member, { briefCharCount: 800, ideaLocked: true }, "settle-down", deps);
    expect(done.output).toBeTruthy();
    expect(finish).toHaveBeenCalledTimes(3);
    expect(deps.reportIssue).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({ message: "ledger down" }), "ai_ledger", { action: "outline" });

    // ASTRA-15: a release that fails is tried three times, then reported; the member still sees the real error.
    const failed = fake({ modelFails: true });
    failed.deps.reportIssue = vi.fn();
    const release = vi.fn(async () => { throw new Error("ledger down"); }); failed.deps.releaseUsage = release;
    await expect(runAiAction("outline", outlineVars, member, { briefCharCount: 800, ideaLocked: true }, "release-down", failed.deps)).rejects.toMatchObject({ code: "MODEL_FAILED" });
    expect(release).toHaveBeenCalledTimes(3); expect(release).toHaveBeenCalledWith(1, "model failed");
    expect(failed.deps.reportIssue).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({ message: "ledger down" }), "ai_ledger", { action: "outline" });
  });

  it("logs cost from token counts including cache reads", async () => {
    const { deps, state } = fake();
    await runAiAction("outline", outlineVars, member, { briefCharCount: 900, ideaLocked: true }, "k17", deps);
    const main = state.logs.find((l) => l.actionKey === "outline");
    // sonnet: 1000 in at $2/M + 300 out at $10/M + 800 cache at $0.10/M
    expect(main.costUsd).toBeCloseTo((1000 * 2 + 300 * 10 + 800 * 0.1) / 1e6, 9);
    expect(main.promptVersion).toBe("outline.v1");
  });
});

describe("runAiAction linter", () => {
  it("ASTRA-12 a draft the linter blocks is never returned: it is released, not saved, not charged, and logged blocked_by_linter", async () => {
    const { deps, state } = fake({ lintBlocking: true });
    const error = await runAiAction("outline", outlineVars, member, { briefCharCount: 900, ideaLocked: true, cacheResult: true }, "k18", deps).catch((e) => e);
    expect(error).toBeInstanceOf(AiActionError);
    expect(error).toMatchObject({ code: "COMPLIANCE_BLOCKED", detail: { flags: [{ rule: "R2", quote: "my book", why: "selling", fix: "the research" }] } });
    expect(error.message).toContain("R2: the research"); expect(error.message).toContain("you were not charged");
    expect(state.released).toEqual([{ id: 1, note: "blocked by linter" }]);
    expect(state.finished).toHaveLength(0); expect(state.settled).toHaveLength(0); expect(state.cache.size).toBe(0);
    expect(state.logs.find((l) => l.actionKey === "outline")).toMatchObject({ status: "blocked_by_linter", creditsCharged: 0 });
    expect(state.logs.some((l) => l.actionKey === "linter")).toBe(true);
    // Nothing was saved, so the retry is a new generation, not the blocked draft handed back.
    await runAiAction("outline", outlineVars, member, { briefCharCount: 900, ideaLocked: true, cacheResult: true }, "k18", deps).catch(() => null);
    expect(state.reserved).toHaveLength(2);
  });
  it.each([["an empty object", {}], ["flags without a verdict", { flags: [] }], ["a verdict of the wrong type", { flags: [], self_promotion_score: 0, blocking: "no" }]])("ASTRA-12 a linter reply that is %s counts as the check not having run", async (_name, lintReply) => {
    const { deps, state } = fake({ lintReply });
    const r = await runAiAction("outline", outlineVars, member, { briefCharCount: 900, ideaLocked: true }, "k18b", deps);
    expect(r.linterRan).toBe(false); expect(r.blocking).toBe(false); expect(r.flags).toEqual([]);
    expect(state.logs.find((l) => l.actionKey === "linter")).toMatchObject({ status: "error", errorCode: "BAD_OUTPUT" });
    expect(state.settled).toHaveLength(1);   // the member's own draft is still delivered and charged
  });
  it("ASTRA-12 a clean verdict is a completed check, and flags that do not block come back with the result", async () => {
    const flags = [{ rule: "R4", quote: "everyone knows", why: "unsupported", fix: "name the source" }];
    const { deps } = fake({ lintReply: { flags, self_promotion_score: 1, blocking: false } });
    const r = await runAiAction("outline", outlineVars, member, { briefCharCount: 900, ideaLocked: true }, "k18c", deps);
    expect(r).toMatchObject({ linterRan: true, blocking: false, flags });
  });
  it("does not lint scoring actions", async () => {
    const { deps, state } = fake();
    await runAiAction("idea_scorecard", { idea_json: {} }, member, {}, "k19", deps);
    expect(state.calls).toBe(1);
  });
});

describe("prompt library", () => {
  it("every prompt starts with the shared preamble carrying R10 and R11", () => {
    for (const key of Object.keys(registry.actions)) {
      const p = buildPrompt(key, new Proxy({}, { get: () => "x", has: () => true }) as any);
      expect(p.system).toContain("R10 Fresh idea, experienced speaker");
      expect(p.system).toContain("R11 Write only from what the speaker wrote");
      expect(p.system).not.toContain(String.fromCharCode(0x2014));
    }
  });
  it("rendering fails loudly on a missing placeholder", () => {
    expect(() => buildPrompt("outline", { slot_minutes: 10 })).toThrow(/MISSING_PLACEHOLDERS/);
  });
  it("routes drafts to Sonnet and scoring to Haiku", () => {
    expect(registry.actions.outline.model).toBe("sonnet");
    expect(registry.actions.script_section.model).toBe("sonnet");
    expect(registry.actions.idea_scorecard.model).toBe("haiku");
    expect(registry.actions.linter.model).toBe("haiku");
    expect(registry.actions.readiness_review.model).toBe("haiku");
  });
  it("the validator rejects unexpected keys and out-of-range levels", () => {
    expect(() => validate({ scores: [{ criterion: 1, level: 5, reason: "x" }], gate_passed: true, fixes: [], similar_talks_to_check: [] }, outputSchema("idea_scorecard"))).toThrow(/above maximum/);
    expect(() => validate({ extra: 1 }, outputSchema("idea_test"))).toThrow(/missing|unexpected/);
  });
  it("puts shared script outline context in the cached system prefix", () => {
    const p = buildPrompt("script_section", { section_id: "s1", kind: "hook", target_words: 200, writing_sample: "my voice", outline_json: "OUTLINE_CONTEXT", prior_text: "prior", profile: "profile" });
    expect(p.system).toContain("Finalized outline: OUTLINE_CONTEXT");
    expect(p.user).toContain("Prior sections: prior");
    expect(p.system.length).toBeGreaterThan(3000);
    expect(cachedSystemBlock(p.system)[0]).toMatchObject({ text: expect.stringContaining("Finalized outline: OUTLINE_CONTEXT"), cache_control: { type: "ephemeral" } });
  });
  it("collectText gathers every string for the linter", () => {
    expect(collectText({ a: "one", b: ["two", { c: "three" }], d: 4 })).toBe("one\ntwo\nthree");
  });
});

describe("fresh idea check retries", () => {
  it("retries a failed check once and hides the banner when the retry succeeds", async () => {
    let calls = 0;
    const result = await withOneRetry(async () => ++calls === 1 ? { ok: false } : { ok: true }, (r) => r.ok);
    expect(calls).toBe(2); expect(result.failed).toBe(false);
  });
  it("shows failure only after both attempts fail", async () => {
    let calls = 0;
    const result = await withOneRetry(async () => { calls++; return { ok: false }; }, (r) => r.ok);
    expect(calls).toBe(2); expect(result.failed).toBe(true);
  });
});

it("maps row limit errors to friendly member copy", () => {
  expect(friendlyDatabaseError({ message: "MEMBER_ROW_LIMIT:500" }, "Fallback")).toContain("storage limit");
  expect(friendlyDatabaseError({ message: "other" }, "Fallback")).toBe("Fallback");
});
