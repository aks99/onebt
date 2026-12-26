import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { outputSchema } from "@onebigtalk/prompts";
import { generateOutline } from "@/app/(app)/write/actions";
import { runAiAction, type AiDeps, type CallRow, type Member } from "@/lib/ai/runAiAction";

// Codex integrated audit, Loop 1, Batch A: finding 3 (an AI retry charged twice after the result could not be
// stored) and finding 4 (a failed outline generation deleted another tab's saved outline).

const mocks = vi.hoisted(() => ({ runAction: vi.fn(), client: { current: null as unknown } }));
vi.mock("next/cache", () => ({ revalidatePath: vi.fn() }));
vi.mock("@/lib/analytics/server", () => ({ trackLater: vi.fn() }));
vi.mock("@/lib/supabase/server", () => ({ currentUser: async () => ({ id: "member", email: "member@example.com" }), supabaseServer: async () => mocks.client.current }));
vi.mock("@/lib/talks", () => ({ currentTalk: async () => ({ id: "talk", slot_minutes: 10, target_wpm: 150 }) }));
vi.mock("@/lib/ai/server", async (load) => ({ ...await load<typeof import("@/lib/ai/server")>(), runActionForUser: mocks.runAction }));

const read = (file: string) => readFileSync(resolve(process.cwd(), file), "utf8");

// ---------------------------------------------------------------------------------------------------
// Finding 3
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

// The ledger as the database keeps it. `recoverLeases` is recover_credit_leases: a reservation left open is charged
// when a delivered call (status ok) names it, and given back otherwise. finishUsage is finish_ai_call: the delivered
// call's log entry, the charge and the saved result are written together or not at all.
function ledger(opts: { finishFails?: () => boolean } = {}) {
  const state = { rows: [] as { id: number; status: "reserved" | "settled" | "released"; key: string }[], logs: [] as CallRow[], cache: new Map<string, unknown>(), generations: 0, finishTries: 0 };
  const deps: AiDeps = {
    flagEnabled: async () => true,
    reserveUsage: async (r) => { const row = { id: state.rows.length + 1, status: "reserved" as const, key: r.idempotencyKey }; state.rows.push(row); return { ledgerId: row.id, credits: r.credits, allowanceTaken: false, fairUseTaken: false }; },
    releaseUsage: async (id) => { state.rows.find((r) => r.id === id)!.status = "released"; },
    finishUsage: async (done) => {
      state.finishTries++;
      if (opts.finishFails?.()) throw new Error("ledger down");
      if (!state.logs.some((l) => l.id === done.call.id)) state.logs.push(done.call);
      if (done.ledgerId !== null) state.rows.find((r) => r.id === done.ledgerId)!.status = "settled";
      if (done.cacheKey) state.cache.set(`${done.userId}:${done.cacheKey}`, done.result);
    },
    callModel: async (_model, _system, _user, schema) => {
      const linter = JSON.stringify(schema) === lintSchema;
      if (!linter) state.generations++;
      return { text: JSON.stringify(linter ? { flags: [], self_promotion_score: 0, blocking: false } : sample(schema)), inputTokens: 100, outputTokens: 50, latencyMs: 10 };
    },
    logCall: async (row) => { state.logs.push(row); return row.id ?? `llm_${state.logs.length}`; },
    getCachedResult: async (u, k) => (state.cache.get(`${u}:${k}`) as any) ?? null,
    reportIssue: vi.fn(),
  };
  const recoverLeases = () => { for (const row of state.rows) if (row.status === "reserved") row.status = state.logs.some((l) => l.status === "ok" && l.creditsLedgerId === row.id) ? "settled" : "released"; };
  const charged = () => state.rows.filter((r) => r.status === "settled").length;
  return { deps, state, recoverLeases, charged };
}
const generate = (deps: AiDeps) => runAiAction("title_workshop", titleVars, member, { cacheResult: true, talkId: "t1" }, "title-workshop:t1", deps);

describe("finding 3: a retry after the result could not be stored is the only charge", () => {
  it("when the finish step fails three times, the first reservation is given back and the retry is charged once", async () => {
    let down = true;
    const { deps, state, recoverLeases, charged } = ledger({ finishFails: () => down });
    const first = await generate(deps);
    // The member still gets the work, and the failure is reported.
    expect(first.output).toBeTruthy();
    expect(state.finishTries).toBe(3);
    expect(deps.reportIssue).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({ message: "ledger down" }), "ai_ledger", { action: "title_workshop" });
    // No log entry says "delivered" for that reservation: the call is on record as not charged, and names no reservation.
    const delivered = state.logs.filter((l) => l.actionKey === "title_workshop");
    expect(delivered).toEqual([expect.objectContaining({ id: first.llmCallId, status: "ok", creditsCharged: 0 })]);
    expect(delivered[0].creditsLedgerId).toBeUndefined();
    expect(first.creditsCharged).toBe(0);

    // The retry finds nothing saved, generates again and is charged.
    down = false;
    const retry = await generate(deps);
    expect(state.generations).toBe(2);
    expect(retry.creditsCharged).toBeGreaterThan(0);
    // Later the first reservation's lease runs out. It has no delivered call, so it is given back, not charged.
    recoverLeases();
    expect(state.rows.map((r) => r.status)).toEqual(["released", "settled"]);
    expect(charged()).toBe(1);
  });

  it("the delivered call is written by the finish step itself, together with the charge and the saved result", async () => {
    const { deps, state, charged } = ledger();
    const logCall = vi.fn(deps.logCall); deps.logCall = logCall;
    const done = await generate(deps);
    // Only the linter's own call goes through the separate log; the generation's entry is part of the finish.
    expect(logCall.mock.calls.map(([row]) => row.actionKey)).toEqual(["linter"]);
    expect(state.logs.filter((l) => l.actionKey === "title_workshop")).toEqual([expect.objectContaining({ id: done.llmCallId, status: "ok", creditsLedgerId: 1, creditsCharged: done.creditsCharged })]);
    expect(charged()).toBe(1);
    // A retry of the same request gets the saved result: no model call, no second reservation.
    const again = await generate(deps);
    expect(again.llmCallId).toBe(done.llmCallId); expect(state.generations).toBe(1); expect(state.rows).toHaveLength(1);
  });

  it("a finish that fails once and then works charges once and logs once", async () => {
    let failures = 1;
    const { deps, state, recoverLeases, charged } = ledger({ finishFails: () => failures-- > 0 });
    await generate(deps);
    recoverLeases();
    expect(charged()).toBe(1);
    expect(state.logs.filter((l) => l.actionKey === "title_workshop")).toHaveLength(1);
    expect(deps.reportIssue).not.toHaveBeenCalled();
  });

  it("the log entry and the charge are never two steps in the source", () => {
    const run = read("lib/ai/runAiAction.ts");
    const step = run.slice(run.indexOf("// 9. The delivered call"), run.indexOf("async function resolveActiveVersion"));
    // No delivered-call log is written before, or apart from, the finish step when there is something to charge or save.
    expect(step.indexOf("deps.finishUsage(")).toBeGreaterThan(0);
    expect(step.slice(step.indexOf("const llmCallId = randomUUID()"), step.indexOf("deps.finishUsage("))).not.toContain("deps.logCall(");
    expect(read("lib/ai/deps.ts")).toContain('db.rpc("finish_ai_call"');
    expect(read("lib/ai/deps.ts")).not.toContain('db.rpc("finish_ai_generation"');
  });
});

// ---------------------------------------------------------------------------------------------------
// Finding 4
// ---------------------------------------------------------------------------------------------------
// outlines and outline_versions in memory, with the two database rules that matter: one outline per talk (the upsert
// lands on the same row) and one row per (outline, version). Deleting an outline deletes its versions, as the
// cascade does.
function outlineStore(opts: { together?: boolean; insertError?: (attempt: number) => { message: string; code?: string } | null } = {}) {
  const state = { outlines: [] as { id: string; talk_id: string; structure_template: string }[], versions: [] as { id: string; outline_id: string; version: number }[], inserts: 0, outlineDeletes: 0, emptyChecks: [] as string[], waiting: [] as (() => void)[] };
  const nextVersion = (outline: string) => Math.max(0, ...state.versions.filter((v) => v.outline_id === outline).map((v) => v.version)) + 1;
  const client = {
    from(table: string) {
      const filters: Record<string, unknown> = {};
      let inserting: any = null, upserting: any = null, deleting = false, ignoring = false;
      const result = async () => {
        if (table === "idea_briefs") return { data: { id: "brief", answers: { idea: "x".repeat(600) } }, error: null };
        if (table === "ideas") return { data: { id: "idea", title_working: "Stop the room" }, error: null };
        if (table === "outlines") {
          if (deleting) { state.outlineDeletes++; state.outlines = state.outlines.filter((o) => o.id !== filters.id); state.versions = state.versions.filter((v) => v.outline_id !== filters.id); return { data: null, error: null }; }
          if (upserting) {
            // "Insert, or nothing on conflict" (ignoreDuplicates) gives a row back only to the request that added it.
            let row = state.outlines.find((o) => o.talk_id === upserting.talk_id);
            if (row && ignoring) return { data: null, error: null };
            if (!row) { row = { id: "outline-1", talk_id: upserting.talk_id, structure_template: upserting.structure_template }; state.outlines.push(row); }
            return { data: { id: row.id }, error: null };
          }
          return { data: state.outlines.find((o) => o.talk_id === filters.talk_id) ?? null, error: null };
        }
        if (table === "outline_versions") {
          if (inserting) {
            const forced = opts.insertError?.(++state.inserts) ?? null;
            if (forced) return { data: null, error: forced };
            if (state.versions.some((v) => v.outline_id === inserting.outline_id && v.version === inserting.version))
              return { data: null, error: { message: 'duplicate key value violates unique constraint "outline_versions_outline_id_version_key"', code: "23505" } };
            const row = { id: `ov${state.versions.length + 1}`, outline_id: inserting.outline_id, version: inserting.version };
            state.versions.push(row);
            return { data: { id: row.id, version: row.version }, error: null };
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
      b.upsert = (row: unknown, options?: { ignoreDuplicates?: boolean }) => { upserting = row; ignoring = !!options?.ignoreDuplicates; return b; };
      b.delete = () => { deleting = true; return b; };
      b.maybeSingle = result; b.single = result;
      b.then = (done: (v: unknown) => unknown, fail: (e: unknown) => unknown) => result().then(done, fail);
      return b;
    },
    async rpc(name: string, args: { p_outline: string }) {
      if (name === "next_outline_version") {
        // The first two requests both ask before either has saved: they get the same number.
        if (opts.together && state.waiting.length < 2 && state.versions.length === 0 && state.inserts === 0) {
          await new Promise<void>((go) => { state.waiting.push(go); if (state.waiting.length === 2) state.waiting.forEach((release) => release()); });
        }
        return { data: nextVersion(args.p_outline), error: null };
      }
      if (name === "delete_outline_if_empty") {
        // As in the database: removed only while it has no version.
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

beforeEach(() => {
  vi.resetAllMocks();
  mocks.runAction.mockResolvedValue({ ok: true, result: { output: outlineDoc, linterRan: true } });
});

describe("finding 4: a failed first outline generation never takes another tab's outline with it", () => {
  it("two first generations at the same moment both keep their draft: the one that loses the version number takes the next", async () => {
    const state = outlineStore({ together: true });
    const [a, b] = await Promise.all([generateOutline("talk"), generateOutline("talk")]);
    expect(a.ok && b.ok).toBe(true);
    expect(state.outlines).toHaveLength(1);
    expect(state.versions.map((v) => v.version).sort()).toEqual([1, 2]);
    expect([a, b].map((r) => (r.ok ? r.data!.version : null)).sort()).toEqual([1, 2]);
    // Nothing was cleaned up, and the shared outline was never deleted.
    expect(state.emptyChecks).toEqual([]); expect(state.outlineDeletes).toBe(0);
  });

  it("when the second request cannot save at all, the first request's version and the outline stay", async () => {
    // The second insert fails for a reason a new version number does not fix.
    const state = outlineStore({ together: true, insertError: (attempt) => (attempt === 2 ? { message: "connection reset", code: "08006" } : null) });
    const results = await Promise.all([generateOutline("talk"), generateOutline("talk")]);
    expect(results.filter((r) => r.ok)).toHaveLength(1);
    expect(results.find((r) => !r.ok)).toMatchObject({ ok: false, code: "SAVE_FAILED", message: "Generated but not saved. Try again; you were charged once." });
    // The request that could not save did not add the outline row (the other one did), so it has nothing to clean
    // up: it does not even ask (Codex recheck, Medium 4). The winner's version and the outline are there.
    expect(state.emptyChecks).toEqual([]);
    expect(state.outlineDeletes).toBe(0);
    expect(state.outlines).toHaveLength(1);
    expect(state.versions).toEqual([{ id: "ov1", outline_id: "outline-1", version: 1 }]);
  });

  it("an outline this request made and could not fill is still removed, so no empty outline is left behind", async () => {
    const state = outlineStore({ insertError: () => ({ message: "connection reset", code: "08006" }) });
    expect(await generateOutline("talk")).toMatchObject({ ok: false, code: "SAVE_FAILED" });
    expect(state.emptyChecks).toEqual(["outline-1"]);
    expect(state.outlines).toEqual([]);
    expect(state.inserts).toBe(1);   // an error that is not a taken version number is not tried again
  });

  it("a version number that keeps being taken is tried a few times, then reported", async () => {
    const taken = { message: "duplicate key value violates unique constraint", code: "23505" };
    const state = outlineStore({ insertError: () => taken });
    expect(await generateOutline("talk")).toMatchObject({ ok: false, code: "SAVE_FAILED" });
    expect(state.inserts).toBe(3);
    expect(state.outlineDeletes).toBe(0);
  });
});
