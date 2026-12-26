import { beforeEach, describe, expect, it, vi } from "vitest";

// The guards of runMemberGeneration, in order. The limiter is the real underLimit over a database stand-in that counts
// calls, so "refused before the count is spent" is a fact about the counter and not about a mock.

const w = vi.hoisted(() => ({
  preview: null as string | null,
  user: { id: "u1" } as { id: string } | null,
  talks: [{ id: "t1", user_id: "u1" }, { id: "t2", user_id: "u2" }] as { id: string; user_id: string }[],
  talkError: false,
  flag: { data: { enabled: true }, error: null } as { data: unknown; error: unknown },
  access: true as boolean, trial: false, accessError: false, paused: null as string | null,
  hits: [] as { bucket: string; subject: string; limit: number; window: number }[],
  limiterAnswer: true as boolean | "error", limiterDown: false,
  runner: vi.fn(),
  order: [] as string[],
}));

vi.mock("@/lib/preview/server", () => ({ activePreviewRole: async () => { w.order.push("preview"); return w.preview; } }));
vi.mock("@/lib/supabase/server", () => ({
  currentUser: async () => { w.order.push("user"); return w.user; },
  supabaseServer: async () => ({ from: (table: string) => {
    const f: { id?: string; user?: string } = {};
    const q: any = { select: () => q, eq: (c: string, v: string) => { if (c === "id") f.id = v; if (c === "user_id") f.user = v; return q; },
      maybeSingle: async () => { if (table === "feature_flags") { w.order.push("switch"); return w.flag; } w.order.push("talk"); return w.talkError ? { data: null, error: { message: "x" } } : { data: w.talks.find((t) => t.id === f.id && t.user_id === f.user) ?? null, error: null }; } };
    return q;
  } }),
}));
vi.mock("@/lib/supabase/admin", () => ({
  supabaseAdmin: () => ({
    rpc: async (name: string, args: any) => {
      if (name === "has_paid_plan") { w.order.push("plan"); return { data: false, error: null }; }
      if (name === "has_member_access") return { data: w.access || w.trial, error: null };
      if (name === "has_paid_member_access") { w.order.push("access"); return { data: w.access, error: w.accessError ? { message: "x" } : null }; }
      if (name === "rate_limit_hit") {
        w.order.push("limit");
        if (w.limiterDown) throw new Error("down");
        w.hits.push({ bucket: args.p_bucket, subject: args.p_subject, limit: args.p_limit, window: args.p_window_seconds });
        return w.limiterAnswer === "error" ? { data: null, error: { message: "x" } } : { data: w.limiterAnswer, error: null };
      }
      return { data: null, error: null };
    },
  }),
}));
vi.mock("@/lib/ai/deps", () => ({ realAiDeps: () => ({ pausedUntil: async () => w.paused }) }));
vi.mock("@/lib/ai/server", () => ({
  PREVIEW_AI_MESSAGE: "This is a preview with sample data, so nothing is generated here. Log in to use this.",
  runActionForUser: (...a: unknown[]) => { w.order.push("runner"); return w.runner(...a); },
}));

import { runMemberGeneration } from "@/lib/workspace/generate";
import { GENERATION_LIMITS, limitMessage } from "@/lib/workspace/limits";
import { gateFor } from "@/components/Gate";

const req = { talkId: "t1", vars: { text: "x" } };
const RESULT = { ok: true, result: { output: { text: "done" } } };

beforeEach(() => {
  Object.assign(w, { preview: null, user: { id: "u1" }, talkError: false, flag: { data: { enabled: true }, error: null }, trial: false, access: true, accessError: false, paused: null, hits: [], limiterAnswer: true, limiterDown: false, order: [] });
  w.runner.mockReset(); w.runner.mockResolvedValue(RESULT);
});

describe("runMemberGeneration guards", () => {
  it("runs the shared runner for a member within the limit, after every guard, in order", async () => {
    expect(await runMemberGeneration("polish_grammar", req)).toBe(RESULT);
    expect(w.order).toEqual(["preview", "user", "switch", "talk", "access", "limit", "runner"]);
    expect(w.runner).toHaveBeenCalledWith("polish_grammar", req);
  });
  it.each(["sentence_suggest", "story_card"] as const)("refuses oversized %s input before spending the daily try", async (action) => {
    const r = await runMemberGeneration(action, { ...req, vars: { text: "x".repeat(20000) } });
    expect(r).toMatchObject({ ok: false, code: "INPUT_TOO_LARGE" });
    expect(w.hits).toHaveLength(0);
    expect(w.runner).not.toHaveBeenCalled();
  });
  it("spends the count on the member's own bucket from limits.ts, with a hashed subject", async () => {
    await runMemberGeneration("audience_avatar", req);
    expect(w.hits).toHaveLength(1);
    expect(w.hits[0]).toMatchObject({ bucket: "gen:audience_avatar", limit: 6, window: 86400 });
    expect(w.hits[0].subject).not.toContain("u1");
    await runMemberGeneration("polish_stronger", req);
    expect(w.hits[1]).toMatchObject({ bucket: "gen:polish", limit: 40, window: 3600 });
  });
  it("refuses a preview visitor first, touching nothing else", async () => {
    w.preview = "paid";
    const r = await runMemberGeneration("polish_grammar", req);
    expect(r).toMatchObject({ ok: false, code: "PREVIEW_READ_ONLY" });
    expect(w.order).toEqual(["preview"]);
  });
  it("refuses a signed-out caller before reading the talk", async () => {
    w.user = null;
    expect(await runMemberGeneration("polish_grammar", req)).toMatchObject({ ok: false, code: "NOT_AUTHENTICATED" });
    expect(w.order).toEqual(["preview", "user"]);
  });
  it("refuses another member's talk, a missing talk id and an unreadable talk before the count", async () => {
    expect(await runMemberGeneration("polish_grammar", { ...req, talkId: "t2" })).toMatchObject({ ok: false, code: "NOT_FOUND" });
    expect(await runMemberGeneration("polish_grammar", { vars: {} })).toMatchObject({ ok: false, code: "NOT_FOUND" });
    expect(await runMemberGeneration("polish_grammar", { talkId: 5 as any, vars: {} })).toMatchObject({ ok: false, code: "NOT_FOUND" });
    w.talkError = true;
    expect(await runMemberGeneration("polish_grammar", req)).toMatchObject({ ok: false, code: "TRY_AGAIN" });
    expect(w.hits).toHaveLength(0);
    expect(w.runner).not.toHaveBeenCalled();
  });
  it("refuses a caller without membership before the rate count is spent, with the runner's code and words", async () => {
    w.access = false;
    const r = await runMemberGeneration("polish_grammar", req);
    expect(r).toEqual({ ok: false, code: "PLAN_REQUIRED", message: "This is a member feature." });
    expect(w.hits).toHaveLength(0);
    expect(w.runner).not.toHaveBeenCalled();
    // the Gate answers it the same way as the runner's refusal
    expect(gateFor(r.ok ? "" : r.code, r.ok ? "" : r.message, "Polish")).toEqual({ what: "Polish", reason: "This is a member feature." });
  });
  it("refuses a free plan inside its trial, which has member access but no paid plan (owner decision 4A)", async () => {
    w.access = false; w.trial = true;
    expect(await runMemberGeneration("polish_grammar", req)).toMatchObject({ ok: false, code: "PLAN_REQUIRED" });
    expect(w.hits).toHaveLength(0);
    expect(w.runner).not.toHaveBeenCalled();
  });
  it("runs for a member on the access extension, whose paid plan has ended, without asking for a paid plan (owner decision 2A)", async () => {
    expect(await runMemberGeneration("visibility_review", req)).toBe(RESULT);
    expect(w.order).toEqual(["preview", "user", "switch", "talk", "access", "limit", "runner"]);
  });
  it("refuses everyone while the workspace switch is off or cannot be read, before the talk and the count", async () => {
    w.flag = { data: { enabled: false }, error: null };
    expect(await runMemberGeneration("polish_grammar", req)).toMatchObject({ ok: false, code: "FEATURE_OFF" });
    w.flag = { data: null, error: { message: "down" } };
    expect(await runMemberGeneration("polish_grammar", req)).toMatchObject({ ok: false, code: "TRY_AGAIN" });
    expect(w.order).not.toContain("talk");
    expect(w.hits).toHaveLength(0);
    expect(w.runner).not.toHaveBeenCalled();
  });
  it("tells a paused plan apart, as the runner does", async () => {
    w.access = false; w.paused = "2027-02-01T00:00:00Z";
    expect(await runMemberGeneration("polish_grammar", req)).toMatchObject({ ok: false, code: "PLAN_PAUSED", message: expect.stringContaining("paused") });
    expect(w.hits).toHaveLength(0);
  });
  it("refuses with RATE_LIMITED and the limit's own message, before any model work", async () => {
    w.limiterAnswer = false;
    const polish = await runMemberGeneration("polish_grammar", req);
    expect(polish).toEqual({ ok: false, code: "RATE_LIMITED", message: limitMessage(GENERATION_LIMITS.polish_grammar.rule) });
    expect(polish.ok === false && polish.message).toContain("in an hour");
    const daily = await runMemberGeneration("stage_plan", req);
    expect(daily).toMatchObject({ ok: false, code: "RATE_LIMITED", message: expect.stringContaining("tomorrow") });
    expect(w.runner).not.toHaveBeenCalled();
  });
  it("refuses when the limiter cannot be reached or answers with an error", async () => {
    w.limiterAnswer = "error";
    expect(await runMemberGeneration("polish_grammar", req)).toMatchObject({ ok: false, code: "RATE_LIMITED" });
    w.limiterAnswer = true; w.limiterDown = true;
    expect(await runMemberGeneration("polish_grammar", req)).toMatchObject({ ok: false, code: "RATE_LIMITED" });
    expect(w.runner).not.toHaveBeenCalled();
  });
  it("refuses when membership cannot be read, and for an action with no limit", async () => {
    w.accessError = true;
    expect(await runMemberGeneration("polish_grammar", req)).toMatchObject({ ok: false, code: "TRY_AGAIN" });
    w.accessError = false;
    expect(await runMemberGeneration("__proto__" as any, req)).toMatchObject({ ok: false, code: "BAD_ACTION" });
    expect(w.hits).toHaveLength(0);
    expect(w.runner).not.toHaveBeenCalled();
  });
  it("hands on what the runner answers, a refusal included", async () => {
    w.runner.mockResolvedValue({ ok: false, code: "ALLOWANCE_EXHAUSTED", message: "m" });
    expect(await runMemberGeneration("polish_grammar", req)).toEqual({ ok: false, code: "ALLOWANCE_EXHAUSTED", message: "m" });
  });
});
