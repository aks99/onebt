import { readFileSync, readdirSync } from "node:fs";
import { join } from "node:path";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { revalidatePath } from "next/cache";
import { outputSchema } from "@onebigtalk/prompts";
import type { AiDeps } from "@/lib/ai/runAiAction";
import { COMPLIANCE_NOTICE } from "@/lib/ai/server";
import { acceptVariantField, authorshipNoteFor, draftFollowUp, logOutcome, markFeedbackRequested, markFollowUpSent, moveStatus, personalize, prefillFromPack, saveAnswer } from "@/app/(app)/find/applications/actions";
import { generatePack } from "@/app/(app)/find/pitch/actions";
import { expandIdea, generateIdeas, refineThroughline } from "@/app/(app)/find/idea-lab/actions";
import { deleteStage, generateExperienceSummary, generateFraming } from "@/app/(app)/find/prior-stages/actions";
import { GET as exportApplication } from "@/app/api/export/application/[appId]/route";
import { DEFAULT_FORM_FIELDS, prefill } from "@/lib/pipeline/formMapper";
import { DRAFT_LIMIT_MESSAGE, aiDraftingProhibited, authorship, authorshipNote, readinessPanel, type Readiness } from "@/lib/pipeline/rules";
import { expectedAnswer, knownAnswers, noteSaved, noteServer } from "@/lib/pipeline/answerSync";

// ASTRA audit, Batch 3, applications and the Find tools: lost updates (ASTRA-6), no second charge on a retry
// (ASTRA-11), the checker notice (ASTRA-12), the one free Pitch Pack (ASTRA-14), the organizer's AI restriction
// (ASTRA-17), authorship (ASTRA-18) and readiness that follows the answers (ASTRA-19).
// The database is a small in-memory store; save_application_answers is modelled on the function in migration 33.

const mocks = vi.hoisted(() => {
  const state = {
    store: {} as Record<string, any[]>, fail: {} as Record<string, string | undefined>, after: {} as Record<string, (() => void) | undefined>,
    rpc: {} as Record<string, (args: any) => { data: unknown; error: unknown }>, rpcCalls: [] as { name: string; args: any }[], writes: [] as { table: string; op: string; values: any }[],
    deps: { current: null as unknown }, seq: 0,
  };
  const copy = <T,>(v: T): T => (v === undefined ? v : JSON.parse(JSON.stringify(v)));
  function client() {
    return {
      from(table: string) {
        const q = { op: "select", filters: [] as ((row: any) => boolean)[], values: null as any, order: null as null | { key: string; asc: boolean }, limit: null as number | null };
        const run = () => {
          const key = `${table}:${q.op}`;
          const rows = (state.store[table] ??= []);
          let result: { data: any[] | null; error: unknown; count: number | null };
          if (state.fail[key]) result = { data: null, error: { message: state.fail[key] }, count: null };
          else if (q.op === "insert") {
            const added = (Array.isArray(q.values) ? q.values : [q.values]).map((v: any) => ({ id: `${table}-${++state.seq}`, created_at: new Date(Date.UTC(2026, 0, 1, 0, 0, state.seq)).toISOString(), ...v }));
            rows.push(...added); state.writes.push({ table, op: "insert", values: copy(q.values) });
            result = { data: copy(added), error: null, count: added.length };
          } else if (q.op === "delete") {
            const removed = rows.filter((row) => q.filters.every((f) => f(row)));
            state.store[table] = rows.filter((row) => !removed.includes(row));
            result = { data: copy(removed), error: null, count: removed.length };
          } else if (q.op === "update") {
            const hit = rows.filter((r) => q.filters.every((f) => f(r)));
            hit.forEach((r) => Object.assign(r, q.values)); state.writes.push({ table, op: "update", values: copy(q.values) });
            result = { data: copy(hit), error: null, count: hit.length };
          } else {
            let hit = rows.filter((r) => q.filters.every((f) => f(r)));
            const order = q.order;
            if (order) hit = [...hit].sort((a, b) => (a[order.key] < b[order.key] ? -1 : a[order.key] > b[order.key] ? 1 : 0) * (order.asc ? 1 : -1));
            if (q.limit != null) hit = hit.slice(0, q.limit);
            result = { data: copy(hit), error: null, count: hit.length };
          }
          const after = state.after[key]; if (after) { state.after[key] = undefined; after(); }
          return result;
        };
        const one = () => { const r = run(); return Promise.resolve({ data: r.data ? r.data[0] ?? null : null, error: r.error }); };
        const b: any = {
          select: () => b, insert: (v: any) => { q.op = "insert"; q.values = v; return b; }, update: (v: any) => { q.op = "update"; q.values = v; return b; },
          delete: () => { q.op = "delete"; return b; },
          eq: (k: string, v: unknown) => { q.filters.push((r) => r[k] === v); return b; }, neq: (k: string, v: unknown) => { q.filters.push((r) => r[k] !== v); return b; },
          in: (k: string, vs: unknown[]) => { q.filters.push((r) => vs.includes(r[k])); return b; }, not: (k: string) => { q.filters.push((r) => r[k] != null); return b; },
          order: (k: string, o?: { ascending?: boolean }) => { q.order = { key: k, asc: o?.ascending !== false }; return b; }, limit: (n: number) => { q.limit = n; return b; },
          maybeSingle: one, single: one, then: (resolve: (v: unknown) => unknown, reject: (e: unknown) => unknown) => Promise.resolve(run()).then(resolve, reject),
        };
        return b;
      },
      rpc(name: string, args: any) { state.rpcCalls.push({ name, args: copy(args) }); const fn = state.rpc[name]; return Promise.resolve(fn ? fn(args) : { data: null, error: null }); },
    };
  }
  return { state, client, copy };
});
vi.mock("next/cache", () => ({ revalidatePath: vi.fn() }));
vi.mock("@/lib/analytics/server", () => ({ trackLater: vi.fn() }));
vi.mock("@/lib/errors/report", () => ({ reportError: vi.fn() }));
vi.mock("@/lib/supabase/server", () => ({ currentUser: async () => ({ id: "u1", email: "u1@example.com" }), supabaseServer: async () => mocks.client() }));
vi.mock("@/lib/supabase/admin", () => ({ supabaseAdmin: () => mocks.client() }));
vi.mock("@/lib/talks", () => ({ currentTalk: async () => ({ id: "t1" }) }));
vi.mock("@/lib/ai/deps", () => ({ realAiDeps: () => mocks.state.deps.current }));

const S = mocks.state;
const lintSchema = JSON.stringify(outputSchema("linter"));
function sample(schema: any): unknown {
  if (schema.type === "object") return Object.fromEntries((schema.required ?? Object.keys(schema.properties ?? {})).map((k: string) => [k, sample(schema.properties[k])]));
  if (schema.type === "array") return [sample(schema.items ?? { type: "string" })];
  if (schema.type === "string") return schema.enum?.[0] ?? "A plain sentence about the idea.";
  if (schema.type === "integer" || schema.type === "number") return schema.minimum ?? 1;
  if (schema.type === "boolean") return false;
  return null;
}
// The model and the metering, in memory. `generations` counts model calls per action (the linter apart).
function fakeAi(opts: { lint?: unknown; reserveError?: string } = {}) {
  const ai = { reserved: [] as any[], released: [] as number[], cache: new Map<string, unknown>(), generations: {} as Record<string, number> };
  const actionFor = (schema: unknown) => ["personalization", "pitch_pack", "idea_generator", "idea_scorecard", "idea_expansion", "throughline_refine", "prior_stages_framing", "experience_summary", "readiness_review"].find((k) => JSON.stringify(outputSchema(k)) === JSON.stringify(schema)) ?? "other";
  const deps: AiDeps = {
    flagEnabled: async () => true,
    reserveUsage: async (r) => { if (opts.reserveError) throw new Error(opts.reserveError); ai.reserved.push(r); return { ledgerId: ai.reserved.length, credits: r.credits, allowanceTaken: !!r.allowanceKey, fairUseTaken: !!r.fairUseKey }; },
    releaseUsage: async (id) => { ai.released.push(id); },
    finishUsage: async (done) => { if (done.cacheKey) ai.cache.set(`${done.userId}:${done.cacheKey}`, done.result); },
    callModel: async (_m, _s, _u, schema) => {
      const linter = JSON.stringify(schema) === lintSchema;
      if (!linter) { const key = actionFor(schema); ai.generations[key] = (ai.generations[key] ?? 0) + 1; }
      const out = linter ? (opts.lint !== undefined ? opts.lint : { flags: [], self_promotion_score: 0, blocking: false }) : sample(schema);
      return { text: JSON.stringify(out), inputTokens: 10, outputTokens: 10, latencyMs: 1 };
    },
    logCall: async () => `llm_${++S.seq}`,
    getCachedResult: async (u, k) => (ai.cache.get(`${u}:${k}`) as any) ?? null,
  };
  S.deps.current = deps;
  return ai;
}
const reservedFor = (ai: ReturnType<typeof fakeAi>, action: string) => ai.reserved.filter((r) => r.action === action).length;

// save_application_answers as migrations 33 and 34 define it: lock, merge entry by entry, refuse a stale `expected`,
// and for source "auto" work the source out from the AI original stored at that moment.
function saveApplicationAnswers({ p_application, p_entries, p_only_empty }: { p_application: string; p_entries: any[]; p_only_empty: boolean }) {
  const fail = (message: string) => ({ data: null, error: { message } });
  const app = (S.store.applications ?? []).find((a) => a.id === p_application && a.user_id === "u1");
  if (!app) return fail("APPLICATION_NOT_FOUND");
  if (p_entries.some((e) => e.source === "llm") && app.events?.ai_policy === "prohibited") return fail("AI_PROHIBITED_BY_ORGANIZER");
  const answers = { ...app.answers }, sources = { ...app.answer_sources }, originals = { ...app.ai_originals };
  let changed = 0;
  for (const e of p_entries) {
    const present = answers[e.key] ?? "";
    if (p_only_empty && present.trim() !== "") continue;
    if ("expected" in e && present !== (e.expected ?? "") && present !== e.text) return fail("ANSWER_CONFLICT");
    let source = e.source;
    if (source === "auto") {
      const original = String(e.ai_original ?? originals[e.key] ?? "").trim();
      source = !original ? "user" : e.text.trim() === original ? "llm" : "ai_assisted";
      if (source === "llm" && app.events?.ai_policy === "prohibited") return fail("AI_PROHIBITED_BY_ORGANIZER");
    }
    if (answers[e.key] === e.text && sources[e.key] === source && (e.ai_original == null || originals[e.key] === e.ai_original)) continue;
    answers[e.key] = e.text; sources[e.key] = source; if (e.ai_original != null) originals[e.key] = e.ai_original;
    changed++;
  }
  if (changed) {
    Object.assign(app, { answers, answer_sources: sources, ai_originals: originals, authorship: {} });
    if (["planned", "researching"].includes(app.status)) app.status = "drafting";
    if (app.status === "ready") Object.assign(app, { status: "drafting", readiness_passed: false, readiness: null });   // the ASTRA-19 trigger
  }
  return { data: mocks.copy({ answers: app.answers, answer_sources: app.answer_sources, ai_originals: app.ai_originals, status: app.status, changed }), error: null };
}

const research = { theme_in_own_words: "x".repeat(25), past_talk_watched: "y".repeat(25), why_this_audience: "z".repeat(25) };
const aiBio = "Ash is an award winning leader who transforms hospitals across the nation.";
const ownBio = "I run night shifts in Pune and wrote the stop rule our theatre uses.";
const application = (patch: Record<string, unknown> = {}) => ({ id: "a1", user_id: "u1", talk_id: "t1", event_id: "e1", status: "drafting", answers: {}, answer_sources: {}, ai_originals: {}, authorship: {}, research_answers: research, readiness: null, readiness_passed: false, pitch_variant_id: null, applied_at: null, events: { id: "e1", name: "TEDxPune", ai_policy: "allowed", form_fields: null }, ...patch });
const app = () => S.store.applications[0];
const ideaRow = { id: "i1", user_id: "u1", talk_id: "t1", status: "locked", title_working: "The stop rule", throughline: "Checklists fail when juniors cannot stop the room", dossier_id: null };

beforeEach(() => {
  S.seq = 0; S.fail = {}; S.after = {}; S.rpcCalls = []; S.writes = [];
  S.store = {
    applications: [application()],
    events: [{ id: "e1", ai_policy: "allowed", curator_verified: true }],
    user_roles: [{ user_id: "u1", role: "member" }], memberships: [{ user_id: "u1", plan: "regular" }],
    profiles: [{ user_id: "u1", ai_enabled: true, display_name: "Ash" }],
    pitch_packs: [{ id: "pack-1", user_id: "u1", talk_id: "t1", version: 1, fields: { one_sentence: "Checklists fail when juniors cannot stop the room", bio_150: aiBio, links: "https://example.org/ash" }, ai_fields: { one_sentence: "Checklists fail when juniors cannot stop the room", bio_150: aiBio }, field_sources: { one_sentence: "llm", bio_150: "llm", links: "user" } }],
    pitch_variants: [], ideas: [mocks.copy(ideaRow)], idea_expansions: [], idea_dossiers: [{ id: "d1", user_id: "u1", talk_id: "t1", answers: { why: "x".repeat(400) }, pasted_material: "", updated_at: "2026-01-01" }],
    prior_stages: [{ id: "s1", user_id: "u1", year: 2025, organization: "Rotary", topic: "Night shifts" }], writing_samples: [],
  };
  S.rpc = {
    has_member_access: () => ({ data: true, error: null }),
    save_application_answers: saveApplicationAnswers,
    mark_application_applied: ({ p_application, p_expected_status }) => { const a = S.store.applications.find((x) => x.id === p_application); if (!a || a.status !== p_expected_status) return { data: null, error: { message: "APPLICATION_NOT_FOUND_OR_MOVED" } }; a.status = "applied"; return { data: { id: a.id, counts_toward_100: false }, error: null }; },
    next_pitch_pack_version: () => ({ data: S.store.pitch_packs.length + 1, error: null }),
    trial_limit_check: () => ({ data: true, error: null }),
    follow_up_allowed: () => ({ data: "OK", error: null }),
  };
  fakeAi();
});

describe("ASTRA-6 answers are merged in the database, and a stale tab gets a conflict", () => {
  it("two saves of different fields made from the same stale screen both persist", async () => {
    // Both tabs opened the application when it was empty.
    expect(await saveAnswer("a1", "bio", ownBio, "")).toMatchObject({ ok: true });
    expect(await saveAnswer("a1", "why_you", "I wrote the rule.", "")).toMatchObject({ ok: true });
    expect(app().answers).toEqual({ bio: ownBio, why_you: "I wrote the rule." });
    expect(app().answer_sources).toEqual({ bio: "user", why_you: "user" });
    // Nothing writes a whole answers object or a status taken from an earlier read.
    expect(S.writes.filter((w) => w.table === "applications")).toEqual([]);
    expect(S.rpcCalls.filter((c) => c.name === "save_application_answers")[0].args).toEqual({ p_application: "a1", p_entries: [{ key: "bio", text: ownBio, source: "auto", expected: "" }], p_only_empty: false });
  });
  it("a save from a tab that is behind is refused with the reload message and changes nothing", async () => {
    await saveAnswer("a1", "bio", "Written in the other tab.", "");
    const r = await saveAnswer("a1", "bio", ownBio, "");
    expect(r).toEqual({ ok: false, code: "ANSWER_CONFLICT", message: "This answer changed in another tab. Reload to see the latest." });
    expect(app().answers.bio).toBe("Written in the other tab.");
    // Saving the value the server already holds is not a conflict (a retry of a save that did land).
    expect(await saveAnswer("a1", "bio", "Written in the other tab.", "")).toMatchObject({ ok: true });
  });
  it("whether the text is the member's or an edited AI draft is decided by the database, inside the one save", async () => {
    // Another tab accepted an AI suggestion for this field a moment ago. This tab never read the originals.
    Object.assign(app(), { answers: { bio: aiBio }, answer_sources: { bio: "llm" }, ai_originals: { bio: aiBio } });
    expect(await saveAnswer("a1", "bio", `${aiBio} I also teach.`)).toMatchObject({ ok: true });
    expect(app().answer_sources.bio).toBe("ai_assisted");
    const calls = S.rpcCalls.filter((c) => c.name === "save_application_answers");
    // One call, with the source left to the database: there is no second write to correct it.
    expect(calls.map((c) => c.args.p_entries[0].source)).toEqual(["auto"]);
    // Typed back to exactly the AI text, it is the AI's text again.
    expect(await saveAnswer("a1", "bio", aiBio)).toMatchObject({ ok: true });
    expect(app().answer_sources.bio).toBe("llm");
  });
  it("a first answer moves Planned to Drafting inside the database, and the draft limit is reported in plain words", async () => {
    app().status = "planned";
    await saveAnswer("a1", "bio", ownBio, "");
    expect(app().status).toBe("drafting");
    S.rpc.save_application_answers = () => ({ data: null, error: { message: "DRAFT_LIMIT_REACHED: finish or park one of your 5 drafts first." } });
    expect(await saveAnswer("a1", "bio", "x", ownBio)).toEqual({ ok: false, code: "DRAFT_LIMIT_REACHED", message: DRAFT_LIMIT_MESSAGE });
    S.rpc.save_application_answers = () => ({ data: null, error: { message: "APPLICATION_NOT_FOUND" } });
    expect(await prefillFromPack("a1")).toMatchObject({ ok: false, code: "NOT_FOUND" });
  });
  it("a move decided on a status that has since changed is a conflict, not an overwrite", async () => {
    app().status = "planned";
    S.after["applications:select"] = () => { app().status = "drafting"; };   // another tab moved it after this one read it
    expect(await moveStatus("a1", "researching")).toEqual({ ok: false, code: "MOVE_CONFLICT", message: "This application was moved in another tab. Reload to see where it is now." });
    expect(app().status).toBe("drafting");
    // Not stale: the move goes through.
    expect(await moveStatus("a1", "applied", { confirmed: true })).toMatchObject({ ok: true });
    expect(app().status).toBe("applied");
    // The applied path reports the same conflict from the database's expected-status check.
    Object.assign(app(), { status: "drafting" });
    S.after["applications:select"] = () => { app().status = "ready"; };
    expect(await moveStatus("a1", "applied", { confirmed: true })).toMatchObject({ ok: false, code: "MOVE_CONFLICT" });
  });
  it("an outcome or a sent follow-up is written only from the status it was decided on", async () => {
    app().status = "applied";
    S.after["applications:select"] = () => { app().status = "accepted"; };
    expect(await logOutcome("a1", "declined", "2026-12-01", "full")).toMatchObject({ ok: false, code: "MOVE_CONFLICT" });
    expect(app()).toMatchObject({ status: "accepted" }); expect(app().outcome).toBeUndefined();

    app().status = "follow_up_due";
    S.after["applications:select"] = () => { app().status = "declined"; };
    expect(await markFollowUpSent("a1")).toMatchObject({ ok: false, code: "MOVE_CONFLICT" });
    expect(app().status).toBe("declined"); expect(app().follow_up_sent_at).toBeUndefined();

    app().status = "follow_up_due";
    expect(await markFollowUpSent("a1")).toEqual({ ok: true });
    expect(app().status).toBe("applied");
    expect(await logOutcome("a1", "declined", "2026-12-01", "full", null, true)).toMatchObject({ ok: true });
    expect(app()).toMatchObject({ status: "declined", outcome: "declined" });
  });
  it("the follow-up draft and the feedback mark are written to the member's own row and checked", async () => {
    app().status = "applied";
    expect(await draftFollowUp("a1")).toMatchObject({ ok: true });
    expect(app().follow_up_draft).toContain("TEDxPune");
    S.store.applications.push(application({ id: "a2", user_id: "someone-else" }));
    expect(await markFeedbackRequested("a2")).toMatchObject({ ok: false, code: "SAVE_FAILED" });
    expect(S.store.applications[1].feedback_requested_at).toBeUndefined();
    expect(await markFeedbackRequested("a1")).toEqual({ ok: true });
    // A draft that matched no row is reported, not passed off as saved.
    S.after["applications:select"] = () => { app().user_id = "someone-else"; };
    expect(await draftFollowUp("a1")).toMatchObject({ ok: false, code: "SAVE_FAILED" });
  });
  it("the screen sends the value this tab last knew the server to hold", () => {
    const known = knownAnswers({ bio: "v0" });
    expect(expectedAnswer(known, "bio")).toBe("v0"); expect(expectedAnswer(known, "why_you")).toBe("");
    noteSaved(known, "bio", "v1"); noteSaved(known, "bio", "v2");
    expect(expectedAnswer(known, "bio")).toBe("v2");
    // The refreshed page for the first save arrives after the second save: an echo, not a newer value.
    noteServer(known, { bio: "v1" });
    expect(expectedAnswer(known, "bio")).toBe("v2");
    noteServer(known, { bio: "v2" });
    expect(expectedAnswer(known, "bio")).toBe("v2");
    // A value this tab never saved was written elsewhere: that is now what the member sees and edits.
    noteServer(known, { bio: "from the other tab", why_you: "new" });
    expect(expectedAnswer(known, "bio")).toBe("from the other tab"); expect(expectedAnswer(known, "why_you")).toBe("new");
    const page = readFileSync(join(process.cwd(), "components/pipeline/ApplicationDetail.tsx"), "utf8");
    expect(page).toContain("saveAnswer(app.id, key, text, expected)");
    // P2-L8: typing and leaving the box go through the serialised autosave, which sends the confirmed value as `expected`.
    expect(page).toContain("autosave.change(`a:${f.key}`, nv, expectedAnswer(known.current, f.key))");
    expect(page).toContain('if (key.startsWith("a:")) return persist("Edit", saveField(name, value));');
  });
});

describe("ASTRA-11 a generation that could not be saved is not charged again on retry", () => {
  it("personalize: failed save then retry is one generation and one reservation; after it is attached the next click is a new one", async () => {
    const ai = fakeAi();
    S.fail["pitch_variants:insert"] = "insert failed";
    expect(await personalize("a1")).toEqual({ ok: false, code: "SAVE_FAILED", message: "Personalized but not saved. Try again; you were charged once." });
    S.fail = {};
    const second = await personalize("a1");
    expect(second).toMatchObject({ ok: true, data: { notice: null } });
    expect(ai.generations.personalization).toBe(1); expect(reservedFor(ai, "personalization")).toBe(1);
    expect(app().pitch_variant_id).toBe(S.store.pitch_variants[0].id);
    // Attached: the same click now asks for a fresh personalization.
    expect(await personalize("a1")).toMatchObject({ ok: true });
    expect(ai.generations.personalization).toBe(2); expect(reservedFor(ai, "personalization")).toBe(2);
  });
  it("personalize: a failure attaching the saved variant is also retried without a second charge", async () => {
    const ai = fakeAi();
    S.fail["applications:update"] = "update failed";
    expect(await personalize("a1")).toMatchObject({ ok: false, code: "SAVE_FAILED" });
    S.fail = {};
    expect(await personalize("a1")).toMatchObject({ ok: true });
    expect(ai.generations.personalization).toBe(1);
  });
  it("generatePack: failed save then retry is one generation; a saved pack makes the next click a regeneration", async () => {
    const ai = fakeAi();
    S.fail["pitch_packs:insert"] = "insert failed";
    expect(await generatePack()).toEqual({ ok: false, code: "SAVE_FAILED", message: "Generated but not saved. Try again; you were charged once." });
    S.fail = {};
    expect(await generatePack()).toMatchObject({ ok: true, data: { version: 2 } });
    expect(ai.generations.pitch_pack).toBe(1); expect(reservedFor(ai, "pitch_pack")).toBe(1);
    expect(await generatePack()).toMatchObject({ ok: true, data: { version: 3 } });
    expect(ai.generations.pitch_pack).toBe(2);
  });
  it("generateIdeas and expandIdea: the attempt is the batch or expansion the new one would follow", async () => {
    const ai = fakeAi();
    S.fail["ideas:insert"] = "insert failed";
    expect(await generateIdeas("t1")).toMatchObject({ ok: false, code: "SAVE_FAILED" });
    S.fail = {};
    const batch = await generateIdeas("t1");
    expect(batch).toMatchObject({ ok: true, data: { count: 1 } });
    expect(ai.generations.idea_generator).toBe(1); expect(reservedFor(ai, "idea_generator")).toBe(1);
    expect(await generateIdeas("t1")).toMatchObject({ ok: true });
    expect(ai.generations.idea_generator).toBe(2);

    S.fail["idea_expansions:insert"] = "insert failed";
    expect(await expandIdea("i1")).toEqual({ ok: false, code: "SAVE_FAILED", message: "Generated but not saved. Try again; you were charged once." });
    S.fail = {};
    expect(await expandIdea("i1")).toMatchObject({ ok: true });
    expect(ai.generations.idea_expansion).toBe(1);
    expect(await expandIdea("i1")).toMatchObject({ ok: true });
    expect(ai.generations.idea_expansion).toBe(2);
  });
  it("results that are shown and not saved: the same request returns the saved result; replacing the one on screen is new", async () => {
    const ai = fakeAi();
    const first = await refineThroughline("i1", "shorter");
    const retry = await refineThroughline("i1", "shorter");
    expect(first.ok && retry.ok && first.data?.generation === retry.data?.generation).toBe(true);
    expect(ai.generations.throughline_refine).toBe(1);
    const next = await refineThroughline("i1", "shorter", first.ok ? first.data?.generation : undefined);
    expect(ai.generations.throughline_refine).toBe(2);
    expect(next.ok && first.ok && next.data?.generation !== first.data?.generation).toBe(true);

    const framing = await generateFraming("t1");
    await generateFraming("t1");
    expect(ai.generations.prior_stages_framing).toBe(1);
    await generateFraming("t1", framing.ok ? framing.data?.generation : undefined);
    expect(ai.generations.prior_stages_framing).toBe(2);
    const summary = await generateExperienceSummary("t1");
    await generateExperienceSummary("t1", summary.ok ? summary.data?.generation : undefined);
    expect(ai.generations.experience_summary).toBe(2);
  });
  it("no screen or action invents an attempt id any more", () => {
    const root = process.cwd();
    const files = ["components/pipeline/ApplicationDetail.tsx", "components/pipeline/PitchStudio.tsx", "app/(app)/find/applications/actions.ts", "app/(app)/find/pitch/actions.ts", "app/(app)/find/idea-lab/actions.ts", "app/(app)/find/prior-stages/actions.ts",
      ...["components/idea-lab", "components/prior-stages"].flatMap((dir) => readdirSync(join(root, dir)).map((f) => `${dir}/${f}`))];
    for (const file of files) expect(readFileSync(join(root, file), "utf8"), file).not.toContain("randomUUID");
  });
});

describe("ASTRA-12 the notice travels with a draft the checker could not check", () => {
  it("personalize and generatePack return the notice when the linter reply is not a verdict", async () => {
    fakeAi({ lint: {} });
    expect(await personalize("a1")).toMatchObject({ ok: true, data: { notice: COMPLIANCE_NOTICE } });
    expect(await generatePack()).toMatchObject({ ok: true, data: { notice: COMPLIANCE_NOTICE } });
  });
  it("a blocked personalization is an error and nothing is saved", async () => {
    fakeAi({ lint: { flags: [{ rule: "R2", quote: "my book", why: "selling", fix: "the research" }], self_promotion_score: 3, blocking: true } });
    expect(await personalize("a1")).toMatchObject({ ok: false, code: "COMPLIANCE_BLOCKED" });
    expect(S.store.pitch_variants).toHaveLength(0); expect(app().pitch_variant_id).toBeNull();
  });
});

describe("ASTRA-14 the free plan includes one Pitch Pack", () => {
  it("a paused paying member gets a dated pause response before the free-plan limit", async () => {
    const ai = fakeAi();
    const until = new Date(Date.now() + 30 * 86400000).toISOString();
    S.rpc.has_member_access = () => ({ data: false, error: null });
    S.rpc.has_paid_plan = () => ({ data: true, error: null });
    S.store.memberships[0].paused_until = until;
    expect(await generatePack()).toMatchObject({ ok: false, code: "PLAN_PAUSED", message: expect.stringContaining("paused until") });
    expect(ai.reserved).toHaveLength(0);
    expect(S.store.pitch_packs).toHaveLength(1);
  });
  it("a free member with a pack is refused before any model work; the pack stays", async () => {
    const ai = fakeAi();
    S.rpc.has_member_access = () => ({ data: false, error: null });
    expect(await generatePack()).toEqual({ ok: false, code: "SPARK_PACK_LIMIT", message: "The free plan includes one Pitch Pack. Your pack stays here; members regenerate as they like." });
    expect(ai.generations.pitch_pack).toBeUndefined(); expect(ai.reserved).toHaveLength(0); expect(S.store.pitch_packs).toHaveLength(1);
    // A pack on another talk counts too, as the database counts it.
    S.store.pitch_packs[0].talk_id = "another-talk";
    expect(await generatePack()).toMatchObject({ ok: false, code: "SPARK_PACK_LIMIT" });
  });
  it("a free member with no pack gets the one pack, and a refusal from the database reads the same", async () => {
    S.rpc.has_member_access = () => ({ data: false, error: null });
    S.store.pitch_packs = []; S.store.memberships[0].plan = "spark";
    expect(await generatePack()).toMatchObject({ ok: true, data: { version: 1 } });
    S.store.pitch_packs = [];
    fakeAi({ reserveError: "SPARK_PACK_LIMIT: the free plan includes one Pitch Pack" });
    expect(await generatePack("warmer")).toMatchObject({ ok: false, code: "SPARK_PACK_LIMIT", message: "The free plan includes one Pitch Pack. Your pack stays here; members regenerate as they like." });
  });
  it("a paid member regenerates as before, and a plan that cannot be read sends nothing", async () => {
    const ai = fakeAi();
    expect(await generatePack()).toMatchObject({ ok: true });
    S.rpc.has_member_access = () => ({ data: null, error: { message: "timeout" } });
    expect(await generatePack("plainer")).toMatchObject({ ok: false, code: "TRY_AGAIN" });
    expect(ai.generations.pitch_pack).toBe(1);
  });
});

describe("ASTRA-17 the organizer's AI restriction covers prefill, personalization and accepting a suggestion", () => {
  const prohibit = () => { app().events.ai_policy = "prohibited"; S.store.events[0].ai_policy = "prohibited"; };
  it("one decision for every surface", () => {
    expect(aiDraftingProhibited({ ai_policy: "prohibited" })).toBe(true);
    for (const policy of ["allowed", "restricted", "unknown", null, undefined]) expect(aiDraftingProhibited({ ai_policy: policy })).toBe(false);
    expect(aiDraftingProhibited(null)).toBe(false);
  });
  it("prefill copies only the pack fields the member wrote and skips AI text", async () => {
    prohibit();
    app().events.form_fields = [{ key: "one_sentence", label: "Your idea in one sentence" }, { key: "bio", label: "Short bio", limit_type: "words", limit: 150 }, { key: "site", label: "Your website" }];
    Object.assign(S.store.pitch_packs[0], { fields: { ...S.store.pitch_packs[0].fields, bio_150: ownBio }, field_sources: { one_sentence: "llm", bio_150: "user", links: "user" } });
    expect(await prefillFromPack("a1")).toEqual({ ok: true, data: { filled: 2 } });
    expect(app().answers).toEqual({ bio: ownBio, site: "https://example.org/ash" });   // the AI one-sentence idea is not copied
    expect(app().answer_sources).toEqual({ bio: "user", site: "user" });
    expect(S.rpcCalls.find((c) => c.name === "save_application_answers")?.args.p_entries.every((e: any) => e.source === "user")).toBe(true);
  });
  it("prefill with nothing the member wrote is refused with the reason", async () => {
    prohibit();
    S.store.pitch_packs[0].field_sources.links = "llm";   // nothing in the pack is the member's own words (P2-L2: links feeds the Links field)
    expect(await prefillFromPack("a1")).toMatchObject({ ok: false, code: "AI_PROHIBITED_BY_ORGANIZER" });
    expect(app().answers).toEqual({});
  });
  it("accepting a suggestion is refused by the action, and by the database if the action is bypassed", async () => {
    prohibit();
    expect(await acceptVariantField("a1", "bio", aiBio)).toMatchObject({ ok: false, code: "AI_PROHIBITED_BY_ORGANIZER" });
    expect(S.rpcCalls.some((c) => c.name === "save_application_answers")).toBe(false);
    expect(saveApplicationAnswers({ p_application: "a1", p_entries: [{ key: "bio", text: aiBio, source: "llm" }], p_only_empty: false }).error).toEqual({ message: "AI_PROHIBITED_BY_ORGANIZER" });
    expect(app().answers).toEqual({});
    // The member's own typing is still saved.
    expect(await saveAnswer("a1", "bio", ownBio, "")).toMatchObject({ ok: true });
  });
  it("personalization is refused with no feature flag involved and no model call", async () => {
    const ai = fakeAi();
    (S.deps.current as AiDeps).flagEnabled = async () => false;   // organizer_ai_policy_gate off
    prohibit();
    expect(await personalize("a1")).toMatchObject({ ok: false, code: "AI_PROHIBITED_BY_ORGANIZER" });
    // The gate inside the AI door refuses too, if the screen's event view were ever out of step with the catalogue.
    app().events.ai_policy = "allowed";
    expect(await personalize("a1")).toMatchObject({ ok: false, code: "AI_PROHIBITED_BY_ORGANIZER" });
    expect(ai.generations.personalization).toBeUndefined(); expect(ai.reserved).toHaveLength(0);
  });
  it("where AI is allowed, prefill and accept work as before", async () => {
    expect(await prefillFromPack("a1")).toEqual({ ok: true, data: { filled: 3 } });
    expect(app().answer_sources).toEqual({ one_sentence: "llm", bio: "llm", links: "user" });   // P2-L2: the Links field is filled from the pack
    expect(await acceptVariantField("a1", "why_you", "A personalized line.")).toEqual({ ok: true });
    expect(app().answer_sources.why_you).toBe("llm"); expect(app().ai_originals.why_you).toBe("A personalized line.");
    const page = readFileSync(join(process.cwd(), "components/pipeline/ApplicationDetail.tsx"), "utf8");
    expect(page).toContain('aiOff ? "Fill empty fields from the parts of my Pitch Pack I wrote" : "Fill empty fields from my Pitch Pack"');
  });
});

describe("ASTRA-18 authorship follows who wrote each Pitch Pack field", () => {
  const bioField = DEFAULT_FORM_FIELDS.filter((f) => f.key === "bio");
  it("a bio the member wrote in Pitch Studio is 100% member-written in the application", async () => {
    Object.assign(S.store.pitch_packs[0], { fields: { bio_150: ownBio }, field_sources: { bio_150: "user" } });
    expect(await prefillFromPack("a1")).toEqual({ ok: true, data: { filled: 1 } });
    expect(app().answer_sources.bio).toBe("user");
    expect(authorship(app().answers, app().answer_sources, app().ai_originals)).toMatchObject({ your_words_pct: 100, ai_kept_chars: 0 });
  });
  it("a mixed pack gives a split, measured against the AI's own text", async () => {
    Object.assign(S.store.pitch_packs[0], { fields: { one_sentence: "Checklists fail when juniors cannot stop the room", bio_150: ownBio }, field_sources: { one_sentence: "llm", bio_150: "user" } });
    await prefillFromPack("a1");
    expect(app().answer_sources).toEqual({ one_sentence: "llm", bio: "user" });
    expect(app().ai_originals.one_sentence).toBe("Checklists fail when juniors cannot stop the room");
    const a = authorship(app().answers, app().answer_sources, app().ai_originals);
    expect(a.your_words_pct).toBeGreaterThan(0); expect(a.your_words_pct).toBeLessThan(100);
    expect(a.by_field.bio).toEqual({ typed: ownBio.length, kept: 0 });
  });
  it("prefill carries sources and originals; text marked as the member's that is still the AI text stays AI text", () => {
    const own = prefill(bioField, { bio_150: ownBio }, { bio_150: "user" }, { bio_150: aiBio });
    expect(own.sources.bio).toBe("user"); expect(own.originals.bio).toBeUndefined();
    const ai = prefill(bioField, { bio_150: aiBio }, { bio_150: "llm" }, { bio_150: aiBio });
    expect(ai.sources.bio).toBe("llm"); expect(ai.originals.bio).toBe(aiBio);
    expect(prefill(bioField, { bio_150: aiBio }, { bio_150: "user" }, { bio_150: aiBio }).sources.bio).toBe("llm");
    // The original is cut to the field's limit like the answer, so the meter compares like with like.
    const long = Array.from({ length: 200 }, (_, i) => `word${i}`).join(" ");
    const cut = prefill(bioField, { bio_150: long }, { bio_150: "llm" }, { bio_150: long });
    expect(cut.originals.bio.split(" ")).toHaveLength(150); expect(cut.originals.bio).toBe(cut.answers.bio);
    // Called the old way (no sources), everything from the pack is an AI draft.
    expect(prefill(bioField, { bio_150: ownBio }).sources.bio).toBe("llm");
  });
  it("the member's words copied into a field clear an AI original left there earlier", async () => {
    Object.assign(app(), { ai_originals: { bio: aiBio } });
    Object.assign(S.store.pitch_packs[0], { fields: { bio_150: ownBio }, field_sources: { bio_150: "user" } });
    await prefillFromPack("a1");
    expect(app().ai_originals.bio).toBe("");
    await saveAnswer("a1", "bio", `${ownBio} More.`, ownBio);
    expect(app().answer_sources.bio).toBe("user");
  });
  it("the note and the export use the live value, never the stored copy", async () => {
    Object.assign(app(), { answers: { bio: ownBio }, answer_sources: { bio: "user" }, ai_originals: {}, authorship: { your_words_pct: 0, typed_chars: 0, ai_kept_chars: 70, by_field: {} } });
    const note = await authorshipNoteFor("a1");
    expect(note.ok && note.data?.note).toBe(authorshipNote(authorship({ bio: ownBio }, { bio: "user" }, {})));
    expect(note.ok && note.data?.note).toContain("100% of the characters");
    const res = await exportApplication(new Request("https://example.org/api/export/application/a1.txt"), { params: Promise.resolve({ appId: "a1.txt" }) });
    expect(await res.text()).toContain("100% of the characters in this application were typed by the applicant");
    // No action writes the stored copy.
    await saveAnswer("a1", "bio", `${ownBio} More.`);
    await prefillFromPack("a1"); await acceptVariantField("a1", "why_you", "x");
    expect(S.writes.some((w) => w.table === "applications" && w.values && "authorship" in w.values)).toBe(false);
    expect(readFileSync(join(process.cwd(), "components/pipeline/ApplicationDetail.tsx"), "utf8")).not.toContain("app.authorship");
  });
});

describe("ASTRA-19 the readiness panel never shows a pass the database has withdrawn", () => {
  const scores = (levels: number[]) => levels.map((level, i) => ({ criterion: i + 1, level: level as 1 | 2 | 3 | 4, reason: "r" }));
  const passing: Readiness = { scores: scores([3, 3, 3, 3, 3, 3, 3, 3]), gate_passed: true, linter: { flags: [], blocking: false }, rewrites: [], organizer_eyes: "" };
  it("no stored result is not checked", () => {
    expect(readinessPanel(null, false).state).toBe("not_checked");
    expect(readinessPanel(null, true).state).toBe("not_checked");
    expect(readinessPanel({ ...passing, scores: [] }, false).state).toBe("not_checked");
  });
  it("a retained rubric that would pass, without the stored pass, is out of date and not a pass", () => {
    const panel = readinessPanel(passing, false);
    expect(panel.state).toBe("out_of_date"); expect(panel.reason).toMatch(/earlier version/);
    expect(readinessPanel(passing, true).state).toBe("passed");
    expect(readinessPanel({ ...passing, scores: scores([2, 3, 3, 3, 3, 3, 3, 3]) }, false)).toMatchObject({ state: "not_ready", reason: expect.stringContaining("Idea statement") });
    // A failing rubric is never a pass, whatever the flag says.
    expect(readinessPanel({ ...passing, scores: scores([2, 3, 3, 3, 3, 3, 3, 3]) }, true).state).toBe("not_ready");
  });
  it("an edit to a Ready application comes back as Drafting with the result cleared", async () => {
    Object.assign(app(), { status: "ready", readiness_passed: true, readiness: passing, answers: { bio: "v1" }, answer_sources: { bio: "user" } });
    expect(await saveAnswer("a1", "bio", ownBio, "v1")).toMatchObject({ ok: true });
    expect(app()).toMatchObject({ status: "drafting", readiness_passed: false, readiness: null });
    expect(readinessPanel(app().readiness, app().readiness_passed).state).toBe("not_checked");
  });
  it("the screen reads the panel state, not the retained scores", () => {
    const page = readFileSync(join(process.cwd(), "components/pipeline/ApplicationDetail.tsx"), "utf8");
    expect(page).toContain("const panel = readinessPanel(app.readiness, app.readiness_passed);");
    expect(page).toContain('panel.state === "passed" ? "passes"');
    expect(page).not.toContain("readinessPassed(app.readiness)");
  });
});

it("refreshes the Pitch Pack, applications and scorecard after removing a prior stage", async () => {
  vi.mocked(revalidatePath).mockClear();
  S.store.prior_stages = [{ id: "own", user_id: "u1" }, { id: "other", user_id: "u2" }];
  expect(await deleteStage("other")).toMatchObject({ ok: false, code: "NOT_FOUND" });
  expect(revalidatePath).not.toHaveBeenCalled();
  expect(await deleteStage("own")).toMatchObject({ ok: true });
  expect(S.store.prior_stages).toEqual([{ id: "other", user_id: "u2" }]);
  for (const path of ["/find/prior-stages", "/find/pitch", "/find/applications", "/journey/scorecard"]) {
    expect(revalidatePath).toHaveBeenCalledWith(path);
  }
});
