import { readFileSync } from "node:fs";
import { join } from "node:path";
import { beforeEach, describe, expect, it, vi } from "vitest";

// Fable 38: paused plans (P1-M1), usage limits (P2-M8), one allowances reader (P2-M7), the checklist (P1-L1),
// border tokens (P1-L3) and the review form rule (P1-L9).

const mocks = vi.hoisted(() => ({ rpc: vi.fn(), from: vi.fn(), user: { current: { id: "u1" } as { id: string } | null } }));
vi.mock("@/lib/supabase/server", () => ({
  supabaseServer: async () => ({ rpc: mocks.rpc, from: mocks.from }),
  currentUser: async () => mocks.user.current,
}));

import { gateFor } from "@/components/Gate";
import { NO_PLAN_STATE, PLAN_PAUSED, freeIdeasLine, nextResetText, pausedSentence, readPlanState } from "@/lib/access";
import { phase2Gate } from "@/lib/phase2-gate";
import { AiActionError, runAiAction, type Member } from "@/lib/ai/runAiAction";
import { allowanceLeft, readAllowances } from "@/lib/allowances";
import { LAUNCH_DONE_STEPS, computeJourney, type JourneyInput } from "@/lib/journey/recommender";
import { buildChecklist } from "@/lib/journey/checklist";
import { canSubmitReview, hasReadableText } from "@/lib/reviews-ui";
import { JOURNEY_STATES } from "./helpers/tour-dom";

const read = (f: string) => readFileSync(join(process.cwd(), f), "utf8");
const FUTURE = new Date(Date.now() + 20 * 86400000).toISOString();

// A query chain that ends in `data` however it is asked.
function chain(data: unknown, error: unknown = null, seen?: (col: string, val: unknown) => void) {
  const q: any = { select: () => q, eq: (c: string, v: unknown) => { seen?.(c, v); return q; }, maybeSingle: async () => ({ data, error }), then: (res: any) => res({ data, error }) };
  return q;
}

beforeEach(() => { mocks.rpc.mockReset(); mocks.from.mockReset(); mocks.user.current = { id: "u1" }; });

describe("P1-M1: a paused plan is not the upgrade sheet", () => {
  it("readPlanState: paid and paused together is a pause; a stale date on a free account is not", async () => {
    mocks.rpc.mockResolvedValue({ data: true, error: null });
    mocks.from.mockReturnValue(chain({ paused_until: FUTURE }));
    const sb = { rpc: mocks.rpc, from: mocks.from };
    expect(await readPlanState(sb as any, "u1")).toEqual({ paid: true, paused: true, pausedUntil: FUTURE });
    mocks.rpc.mockResolvedValue({ data: false, error: null });
    expect(await readPlanState(sb as any, "u1")).toEqual({ paid: false, paused: false, pausedUntil: null });
    mocks.rpc.mockResolvedValue({ data: true, error: null });
    mocks.from.mockReturnValue(chain({ paused_until: new Date(Date.now() - 86400000).toISOString() }));
    expect((await readPlanState(sb as any, "u1")).paused).toBe(false);
  });
  it("a read that fails is thrown, never read as 'not paused'", async () => {
    mocks.rpc.mockResolvedValue({ data: null, error: { message: "boom" } });
    mocks.from.mockReturnValue(chain(null));
    await expect(readPlanState({ rpc: mocks.rpc, from: mocks.from } as any, "u1")).rejects.toThrow();
  });
  it("says the date, or that the pause has no end", () => {
    expect(pausedSentence("2027-02-03T00:00:00Z")).toBe("Your plan is paused until February 3, 2027.");
    expect(pausedSentence("9999-12-31T00:00:00Z")).toBe("Your plan is paused until you resume it.");
    expect(pausedSentence(null)).toBe("Your plan is paused.");
  });
  it("gateFor maps PLAN_PAUSED to the paused notice with the server's sentence", () => {
    expect(gateFor(PLAN_PAUSED, "Your plan is paused until March 1, 2027.", "Outlines")).toEqual({ what: "Outlines", reason: "Your plan is paused until March 1, 2027.", paused: true });
  });
  it("refuses member actions with PLAN_PAUSED when the plan is paused, and PLAN_REQUIRED when there is no plan", async () => {
    const member: Member = { id: "u1", role: "member", plan: "founding", hasMemberAccess: false, aiEnabled: true };
    const paused = { pausedUntil: async () => FUTURE } as any;
    await expect(runAiAction("readiness_review", {}, member, {}, "k", paused)).rejects.toMatchObject({ code: "PLAN_PAUSED" });
    await expect(runAiAction("readiness_review", {}, member, {}, "k", { pausedUntil: async () => null } as any)).rejects.toMatchObject({ code: "PLAN_REQUIRED" });
    await expect(runAiAction("readiness_review", {}, member, {}, "k", {} as any)).rejects.toMatchObject({ code: "PLAN_REQUIRED" });
    const e = (await runAiAction("readiness_review", {}, member, {}, "k", paused).catch((x) => x)) as AiActionError;
    expect(e.message).toMatch(/^Your plan is paused until /);
    expect(e.message).not.toMatch(/\$/);
  });
  it("phase2Gate says PLAN_PAUSED with the sentence for a paused member, MEMBERSHIP_REQUIRED for no plan", async () => {
    const db = (access: boolean, paid: boolean, until: string | null) => ({
      from: (t: string) => (t === "feature_flags" ? chain({ enabled: true }) : chain({ paused_until: until })),
      rpc: async (fn: string) => ({ data: fn === "has_member_access" ? access : paid, error: null }),
    });
    expect(await phase2Gate(db(false, true, FUTURE) as any, "u1", "phase2b")).toMatchObject({ ok: false, status: 403, error: "PLAN_PAUSED", message: expect.stringMatching(/^Your plan is paused until/) });
    expect(await phase2Gate(db(false, false, null) as any, "u1", "phase2b")).toMatchObject({ ok: false, error: "MEMBERSHIP_REQUIRED" });
    expect(await phase2Gate(db(true, true, null) as any, "u1", "phase2b")).toEqual({ ok: true });
  });
  it("the plan-state route answers own data, never cached, and 401 when signed out", async () => {
    const { GET } = await import("@/app/api/me/plan-state/route");
    mocks.rpc.mockResolvedValue({ data: true, error: null });
    mocks.from.mockReturnValue(chain({ paused_until: FUTURE }));
    const ok = await GET();
    expect(ok.headers.get("cache-control")).toBe("no-store");
    expect(await ok.json()).toEqual({ paid: true, paused: true, pausedUntil: FUTURE });
    mocks.user.current = null;
    expect((await GET()).status).toBe(401);
    expect(NO_PLAN_STATE.paused).toBe(false);
  });
  it("every caller renders Gate, so the one catch-all in Gate covers them: no screen draws GateNotice itself", () => {
    const { execSync } = require("node:child_process") as typeof import("node:child_process");
    const out = execSync("grep -rln '<GateNotice' app components lib || true", { cwd: process.cwd() }).toString().split("\n").filter(Boolean);
    expect(out.filter((f) => !f.startsWith("app/dev/") && f !== "components/Gate.tsx")).toEqual([]);
  });
  it("phase2 client text for PLAN_PAUSED offers to resume, not to choose a plan", () => {
    for (const f of ["lib/phase2-client.ts", "lib/phase2b-client.ts"]) expect(read(f)).toMatch(/PLAN_PAUSED: "Your plan is paused\. Resume it/);
  });
});

describe("P2-M8: limits every plan has", () => {
  it("FAIR_USE_REACHED and COST_CAP_REACHED become a neutral limit notice with the reset date", () => {
    for (const code of ["FAIR_USE_REACHED", "COST_CAP_REACHED"]) {
      const g = gateFor(code, "x", "Fact-check") as any;
      expect(g.limit).toEqual({ resetsOn: nextResetText() });
      expect(g.paused).toBeUndefined();
    }
  });
  it("the reset date is the first of next month, UTC", () => {
    expect(nextResetText(new Date("2026-12-25T10:00:00Z"))).toBe("January 1, 2027");
    expect(nextResetText(new Date("2026-03-31T23:59:59Z"))).toBe("April 1, 2026");
  });
  it("free limits still get the plans, and an exhausted allowance still has no buttons", () => {
    for (const code of ["TRIAL_LIMIT", "SPARK_PACK_LIMIT", "PLAN_REQUIRED"]) {
      const g = gateFor(code, "m", "Sets of ideas") as any;
      expect(g.limit).toBeUndefined(); expect(g.exhausted).toBeUndefined();
    }
    const ex = gateFor("ALLOWANCE_EXHAUSTED", "You have used this month's 10 sets of ideas. Resets Jan 1.", "Sets of ideas") as any;
    expect(ex.exhausted).toMatchObject({ allowed: 10, resetsOn: "Jan 1" });
  });
});

describe("P2-M7: one allowances reader", () => {
  const snap = { period_start: "2026-12-01", resets_at: "2027-01-01T00:00:00Z", idea_batches_allowed: 1, idea_batches_used: 1, tailored_applications_allowed: 0, tailored_applications_used: 0, outlines_allowed: 0, outlines_used: 0, script_drafts_allowed: 0, script_drafts_used: 0, editing_passes_allowed: 0, editing_passes_used: 0, free_plan: true };
  it("reads my_allowances() and returns rows, resetsOn and freePlan", async () => {
    mocks.rpc.mockResolvedValue({ data: snap, error: null });
    const r = await readAllowances("u1");
    expect(mocks.rpc).toHaveBeenCalledWith("my_allowances");
    expect(r.freePlan).toBe(true);
    expect(r.resetsOn).toBe("Jan 1");
    expect(r.rows[0]).toEqual({ key: "idea_batch", label: "Sets of ideas", used: 1, allowed: 1 });
    expect(r.rows).toHaveLength(5);
  });
  it("falls back to this month's row, never the newest of any month, when the rpc fails", async () => {
    mocks.rpc.mockResolvedValue({ data: null, error: { message: "no such function" } });
    const seen: [string, unknown][] = [];
    mocks.from.mockReturnValue(chain({ ...snap, free_plan: undefined }, null, (c, v) => seen.push([c, v])));
    const r = await readAllowances("u1");
    expect(seen).toContainEqual(["period_start", expect.stringMatching(/^\d{4}-\d{2}-01$/)]);
    expect(r.rows).toHaveLength(5);
    expect(r.freePlan).toBe(false);
    mocks.rpc.mockRejectedValue(new Error("network"));
    expect((await readAllowances("u1")).rows).toHaveLength(5);
  });
  it("no row at all gives no rows, and allowanceLeft says nothing", async () => {
    mocks.rpc.mockResolvedValue({ data: null, error: null });
    mocks.from.mockReturnValue(chain(null));
    expect((await readAllowances("u1")).rows).toEqual([]);
    expect(allowanceLeft(null, "outlines")).toBeNull();
    expect(allowanceLeft(snap, "script_drafts")).toBe(0);
  });
  it("the free-plan sentences", () => {
    expect(freeIdeasLine(false)).toBe("Your free plan includes one set of ideas.");
    expect(freeIdeasLine(true)).toBe("Your free plan included one set of ideas. You have used it.");
  });
  it("no screen reads the allowances table for the month's numbers any more", () => {
    for (const f of ["app/(app)/write/outline/page.tsx", "app/(app)/write/script/page.tsx", "app/(app)/find/applications/[appId]/page.tsx", "app/(app)/find/idea-lab/page.tsx"]) expect(read(f), f).not.toMatch(/from\("allowances"\)/);
  });
  it("the preview has a my_allowances handler", () => { expect(read("lib/preview/data.ts")).toMatch(/my_allowances: \(\) =>/); });
});

describe("P1-L1: the checklist cannot contradict itself", () => {
  const base = JOURNEY_STATES.emptyActive;
  const states: Record<string, JourneyInput> = {
    ...JOURNEY_STATES,
    launchFiveOfFifteen: { ...base, path: "published", published: true, launchSteps: 5, launchTotal: 15 },
    timedRunButBeatsOpen: { ...base, ideaLocked: true, trackedEvents: 1, scriptLocked: true, outlineFinal: true, briefChars: 600, briefSaved: true, fitToTime: true, beatsTotal: 10, beatsMastered: 3 },
    beatsKnownNoRun: { ...base, ideaLocked: true, trackedEvents: 1, scriptLocked: true, outlineFinal: true, briefChars: 600, briefSaved: true, fitToTime: null, beatsTotal: 10, beatsMastered: 10 },
    lockedScriptBriefDraft: { ...base, ideaLocked: true, trackedEvents: 1, scriptLocked: true, outlineFinal: false, briefChars: 100, briefSaved: false },
    acceptedByHand: { ...base, ideaLocked: true, trackedEvents: 0, applications: [{ status: "accepted", eventName: "A" }] },
  };
  it.each(Object.entries(states))("%s: every step box equals its tasks, and equals the Journey", (_n, input) => {
    const steps = buildChecklist(input, computeJourney(input));
    const journey = computeJourney(input);
    steps.forEach((s, i) => {
      if (s.note === null) expect(s.done, `${s.plain} box vs tasks`).toBe(s.items.length > 0 && s.items.every((t) => t.done));
      expect(s.done, `${s.plain} vs journey`).toBe(journey[i].state === "done");
    });
  });
  it("the launch rule is one number: five steps, whatever the plan's length", () => {
    const input = states.launchFiveOfFifteen;
    const amp = buildChecklist(input, computeJourney(input))[6];
    expect(LAUNCH_DONE_STEPS).toBe(5);
    expect(amp.done).toBe(true);
    expect(amp.items.every((t) => t.done)).toBe(true);
    const four = { ...input, launchSteps: 4 };
    expect(buildChecklist(four, computeJourney(four))[6].done).toBe(false);
  });
  it("step 5 holds the timed run and step 6 only the talk itself", () => {
    const steps = buildChecklist(base, computeJourney(base));
    expect(steps[4].items.map((t) => t.text)).toContain("Do a timed run that fits your talk length");
    expect(steps[5].items.map((t) => t.text).join()).not.toMatch(/timed run/);
  });
  it("the headline cannot say all done above an open box", () => {
    const page = read("app/(app)/journey/checklist/page.tsx");
    expect(page).toContain("steps.find((s) => !s.done)");
    expect(page).not.toContain("summarizePath");
  });
});

describe("P1-L3: field and option borders use the 3:1 token", () => {
  it.each([
    ["components/idea-lab/IdeaSpark.tsx", /<input[\s\S]{0,300}border-\[var\(--input\)\]/],
    ["components/idea-lab/IdeaGrid.tsx", /<input[^\n]*border-\[var\(--input\)\]/],
    ["components/today/WeekControls.tsx", /<select[^\n]*border-\[var\(--input\)\]/],
    ["components/ui/optionCard.tsx", /border-\[var\(--input\)\] hover/],
  ])("%s", (file, re) => {
    const src = read(file);
    expect(src).toMatch(re);
    expect(src).not.toMatch(/(<input|<select|<textarea)[^\n]*border-\[var\(--border\)\]/);
  });
});

describe("P1-L9: the review form matches the server", () => {
  it("text, or a chosen application or script; notes alone are not enough; punctuation is not text", () => {
    expect(canSubmitReview("My talk is about doors.", "")).toBe(true);
    expect(canSubmitReview("", "app-1")).toBe(true);
    expect(canSubmitReview("", "")).toBe(false);
    expect(canSubmitReview("   \n ", "")).toBe(false);
    expect(canSubmitReview("...", "")).toBe(false);
    expect(canSubmitReview("-- !! ??", "")).toBe(false);
    expect(hasReadableText("a")).toBe(true);
    expect(hasReadableText("7")).toBe(true);
    expect(hasReadableText("Ünï")).toBe(true);
  });
  it("the client no longer counts notes, and the route uses the same rule", () => {
    const ui = read("components/reviews/MemberReviews.tsx");
    expect(ui).not.toMatch(/!notes\.trim\(\)/);
    expect(ui).toContain("canSubmitReview(text, pick)");
    expect(read("app/api/reviews/[reviewId]/submit/route.ts")).toContain("!hasReadableText(submissionText)");
  });
});

describe("P2-M6: the review is marked opened by its owner", () => {
  it("the route calls mark_review_opened and needs a signed-in member", async () => {
    const { POST } = await import("@/app/api/reviews/[reviewId]/opened/route");
    const id = "11111111-1111-4111-8111-111111111111";
    mocks.rpc.mockResolvedValue({ data: null, error: null });
    expect((await POST(new Request("http://x"), { params: Promise.resolve({ reviewId: id }) })).status).toBe(200);
    expect(mocks.rpc).toHaveBeenCalledWith("mark_review_opened", { p_review: id });
    expect((await POST(new Request("http://x"), { params: Promise.resolve({ reviewId: "nope" }) })).status).toBe(400);
    mocks.rpc.mockResolvedValue({ data: null, error: { message: "x" } });
    expect((await POST(new Request("http://x"), { params: Promise.resolve({ reviewId: id }) })).status).toBe(500);
    mocks.user.current = null;
    expect((await POST(new Request("http://x"), { params: Promise.resolve({ reviewId: id }) })).status).toBe(401);
  });
  it("the preview answers mark_review_opened", () => { expect(read("lib/preview/data.ts")).toMatch(/mark_review_opened: \(\) =>/); });
});
