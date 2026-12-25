import { afterEach, describe, expect, it, vi } from "vitest";
import { actionSpec, promptBody, registry } from "@onebigtalk/prompts";
import { runAiAction } from "@/lib/ai/runAiAction";
import { USABLE } from "@/lib/ai/outputChecks";
import { asAll, emptied, founding, paidActions, promptVars, validOutput, world, WORDS } from "./recs-b-support";

// Fable P2 priority 3 and Astra P2 priority 2: every paid AI action, driven through runAiAction with injected
// dependencies, behaves the same way in the seven situations that matter for a member's money.

const run = (key: string, deps: ReturnType<typeof world>["deps"], idem = "k1") => runAiAction(key, promptVars(key, promptBody(key)), founding, asAll, idem, deps);
const outcome = async (key: string, deps: ReturnType<typeof world>["deps"]) => run(key, deps).then((r) => ({ r, e: null as null | { code: string } }), (e) => ({ r: null, e }));
afterEach(() => vi.unstubAllGlobals());

const PAID = paidActions();

describe("the table covers every paid action", () => {
  it("each paid action has a minimum usable result rule, or a check of its own", () => {
    const own = ["script_rubric", "outline", "script_section"];
    for (const key of PAID) expect(key in USABLE || own.includes(key), `${key} has no minimum usable result rule: add it to USABLE in lib/ai/outputChecks.ts`).toBe(true);
    for (const key of Object.keys(USABLE)) expect(registry.actions[key], `USABLE names an action that is not in the registry: ${key}`).toBeDefined();
  });
});

describe.each(PAID)("%s", (key) => {
  const spec = () => actionSpec(key);

  it("valid output: delivered, charged once at its price, saved for a retry", async () => {
    const { deps, state } = world({ reply: () => validOutput(key) });
    const { r, e } = await outcome(key, deps);
    expect(e).toBeNull();
    expect(r!.creditsCharged).toBe(spec().credits);
    expect(state.reserved).toHaveLength(1);
    expect(state.reserved[0]).toMatchObject({ action: key, credits: spec().credits });
    expect(state.finished).toHaveLength(1);
    expect(state.released).toHaveLength(0);
    expect(state.cache.size).toBe(1);
  });

  it("empty output: refused as BAD_OUTPUT, given back, not saved, not charged", async () => {
    const { deps, state } = world({ reply: () => emptied(validOutput(key)) });
    const { e } = await outcome(key, deps);
    expect(e?.code).toBe("BAD_OUTPUT");
    expect(state.released).toHaveLength(state.reserved.length);
    expect(state.finished).toHaveLength(0);
    expect(state.cache.size).toBe(0);
    expect(state.logs.at(-1)).toMatchObject({ actionKey: key, creditsCharged: 0, errorCode: "BAD_OUTPUT" });
  });

  it("incomplete output: each missing part is refused the same way", async () => {
    const valid = validOutput(key);
    const rule = USABLE[key] ?? {};
    const broken: Record<string, unknown>[] = [];
    if (rule.any) broken.push({ ...valid, ...Object.fromEntries([...(rule.words ?? []).map((k) => [k, ""]), ...(rule.lists ?? []).map((k) => [k, []])]) });
    else {
      for (const k of rule.words ?? []) broken.push({ ...valid, [k]: "   " });
      for (const k of rule.lists ?? []) broken.push({ ...valid, [k]: [] });
    }
    if (key === "script_rubric") broken.push({ ...valid, scores: (valid.scores as unknown[]).slice(0, 10) });
    if (key === "outline") broken.push({ ...valid, sections: [{ ...(valid.sections as any[])[0], purpose: " ", talking_points: [] }] });
    if (key === "script_section") broken.push({ ...valid, text: "  " });
    if (key === "clip_plan") broken.push({ clips: [{ ...(valid.clips as any[])[0], duration_seconds: 61 }] });
    expect(broken.length).toBeGreaterThan(0);
    for (const reply of broken) {
      const { deps, state } = world({ reply: () => reply });
      const { e } = await outcome(key, deps);
      expect(e?.code, JSON.stringify(reply).slice(0, 120)).toBe("BAD_OUTPUT");
      expect(state.finished).toHaveLength(0);
      expect(state.released).toHaveLength(state.reserved.length);
    }
  });

  it("prohibited wording: never delivered, saved or charged", async () => {
    if (spec().lint) {
      const { deps, state } = world({ reply: () => validOutput(key), linterBlocks: true });
      const { e } = await outcome(key, deps);
      expect(e?.code).toBe("COMPLIANCE_BLOCKED");
      expect(state.released).toHaveLength(state.reserved.length);
      expect(state.finished).toHaveLength(0);
      expect(state.cache.size).toBe(0);
    }
    if (["launch_copy", "upload_pack", "bio_updater"].includes(key)) {
      const { deps, state } = world({ reply: () => validOutput(key, "Please mirror the video on my channel.") });
      const { e } = await outcome(key, deps);
      expect(e?.code).toBe("BAD_OUTPUT");
      expect(state.finished).toHaveLength(0);
    }
    if (!spec().lint) expect(spec().lint).toBe(false);
  });

  it("a saved result is reused: no second model call, no second reservation", async () => {
    const { deps, state } = world({ reply: () => validOutput(key) });
    const first = await run(key, deps, "same");
    const calls = state.calls;
    const second = await run(key, deps, "same");
    expect(state.calls).toBe(calls);
    expect(state.reserved).toHaveLength(1);
    expect(second.llmCallId).toBe(first.llmCallId);
  });

  it("an interrupted request gives the reservation back, and the retry is charged once", async () => {
    const { deps, state } = world({ reply: () => validOutput(key), modelFailsFirst: true });
    const { e } = await outcome(key, deps);
    expect(e?.code).toBe("MODEL_FAILED");
    expect(state.released).toHaveLength(1);
    expect(state.finished).toHaveLength(0);
    const retry = await run(key, deps);
    expect(retry.creditsCharged).toBe(spec().credits);
    expect(state.finished).toHaveLength(1);
    expect(state.reserved).toHaveLength(2);
  });

  it("failed persistence: the member keeps the work, the ledger says nothing was charged, and the team is told", async () => {
    vi.stubGlobal("setTimeout", (fn: () => void) => { fn(); return 0; });
    const { deps, state } = world({ reply: () => validOutput(key), finishFails: true });
    const { r, e } = await outcome(key, deps);
    expect(e).toBeNull();
    expect(r!.output).toBeTruthy();
    expect(r!.creditsCharged).toBe(0);
    expect(state.finished).toHaveLength(0);
    expect(state.reports).toContain("ai_ledger");
  });

  it("saved results that cannot be read stop the request before anything is reserved", async () => {
    const { deps, state } = world({ reply: () => validOutput(key), cacheReadFails: true });
    const { e } = await outcome(key, deps);
    expect(e?.code).toBe("TRY_AGAIN");
    expect(state.reserved).toHaveLength(0);
    expect(state.calls).toBe(0);
  });
});

describe("a result saved before a rule existed is not handed out again", () => {
  it("an empty saved result is replaced by a fresh one", async () => {
    const { deps, state } = world({ reply: () => validOutput("title_workshop") });
    const first = await run("title_workshop", deps, "again");
    const [k] = [...state.cache.keys()];
    state.cache.set(k, { ...first, output: { candidates: [] } });
    const second = await run("title_workshop", deps, "again");
    expect((second.output as { candidates: unknown[] }).candidates.length).toBeGreaterThan(0);
    expect(WORDS).toBeTruthy();
  });
});

describe("an honest result with nothing to change is still a result", () => {
  it.each([
    ["editing_pass", { sections: [], notes: ["Nothing here reads as promotion."], removed: [] }],
    ["prior_stages_framing", { experience_sentences: "", first_time_sentence: "", overlap_warning: [{ entry_id: "e1", why: "The same topic as your idea." }] }],
    ["factcheck", { ...validOutput("factcheck"), claims: [] }],
  ])("%s is delivered", async (key, reply) => {
    const { deps } = world({ reply: () => reply });
    expect((await run(key, deps)).output).toEqual(reply);
  });
});
