import { readFileSync, readdirSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { actionSpec, promptBody, registry } from "@onebigtalk/prompts";
import { runAiAction, type Member } from "@/lib/ai/runAiAction";
import { PRICING } from "@/lib/product";
import { freeIdeasLine } from "@/lib/access";
import { asAll, promptVars, validOutput, world } from "./recs-b-support";

// Astra P2 priority 1: the plan-limit matrix. It walks the real action registry and the real migrations, so an action
// added without being classified here fails, and the numbers a member is promised (pricing page, product file) are
// checked against the numbers the database enforces.

const root = join(__dirname, "../../..");
const migrationsDir = join(root, "packages/db/supabase/migrations");
const migrations = readdirSync(migrationsDir).filter((f) => f.endsWith(".sql")).sort().map((f) => readFileSync(join(migrationsDir, f), "utf8"));
// The newest migration that defines the function wins, as it does in the database.
const latest = (re: RegExp) => { for (const sql of [...migrations].reverse()) { const m = sql.match(re); if (m) return m; } throw new Error(`not found in any migration: ${re}`); };

type Limit = "none" | `allowance:${string}` | `allowance:${string}/once:${string}` | `fair:${string}:${number}`;
// Every action, classified by hand: who may call it, what it costs, and what limits it. Adding an action to the registry
// without a line here fails the first test below.
const CLASSIFIED: Record<string, { plan: "public" | "spark" | "member" | "curator"; credits: number; limit: Limit }> = {
  linter: { plan: "spark", credits: 0, limit: "none" },
  idea_generator: { plan: "spark", credits: 10, limit: "allowance:idea_batch" },
  idea_scorecard: { plan: "spark", credits: 5, limit: "fair:scorecards:60" },
  idea_expansion: { plan: "spark", credits: 10, limit: "fair:expansions:60" },
  throughline_refine: { plan: "spark", credits: 3, limit: "fair:scorecards:60" },
  brief_completeness: { plan: "spark", credits: 2, limit: "none" },
  prior_stages_framing: { plan: "member", credits: 5, limit: "fair:framing:20" },
  experience_summary: { plan: "member", credits: 5, limit: "fair:framing:20" },
  readiness_review: { plan: "member", credits: 5, limit: "fair:readiness:60" },
  script_rubric: { plan: "member", credits: 5, limit: "fair:readiness:60" },
  pitch_pack: { plan: "spark", credits: 15, limit: "none" },
  personalization: { plan: "member", credits: 15, limit: "allowance:tailored_application" },
  outline: { plan: "member", credits: 20, limit: "allowance:outline" },
  script_section: { plan: "member", credits: 60, limit: "allowance:script_draft/once:script_version" },
  editing_pass: { plan: "member", credits: 25, limit: "allowance:editing_pass" },
  factcheck: { plan: "member", credits: 10, limit: "fair:factcheck:10" },
  beat_map: { plan: "member", credits: 2, limit: "none" },
  run_log_summary: { plan: "member", credits: 1, limit: "none" },
  clip_plan: { plan: "member", credits: 10, limit: "none" },
  launch_copy: { plan: "member", credits: 15, limit: "none" },
  upload_pack: { plan: "member", credits: 5, limit: "none" },
  launch_plan: { plan: "member", credits: 5, limit: "none" },
  bio_updater: { plan: "spark", credits: 3, limit: "none" },
  event_tagging: { plan: "curator", credits: 0, limit: "none" },
  idea_test: { plan: "public", credits: 0, limit: "none" },
  quote_carousel: { plan: "member", credits: 10, limit: "none" },
  article_pitches: { plan: "member", credits: 15, limit: "none" },
  story_extract: { plan: "member", credits: 5, limit: "none" },
  title_workshop: { plan: "member", credits: 5, limit: "none" },
  interview_feedback: { plan: "member", credits: 5, limit: "none" },
  stage_ladder: { plan: "member", credits: 5, limit: "none" },
  sentence_suggest: { plan: "member", credits: 3, limit: "none" },
  polish_grammar: { plan: "member", credits: 1, limit: "none" },
  polish_stronger: { plan: "member", credits: 2, limit: "none" },
  audience_avatar: { plan: "member", credits: 10, limit: "none" },
  story_card: { plan: "member", credits: 5, limit: "none" },
  readiness_scorecard: { plan: "member", credits: 5, limit: "none" },
  visibility_review: { plan: "member", credits: 3, limit: "none" },
  stage_plan: { plan: "member", credits: 5, limit: "none" },
};
const limitOf = (a: { allowance?: string; allowanceOncePer?: string; fairUse?: { key: string; cap: number } }): Limit =>
  a.allowance ? (a.allowanceOncePer ? `allowance:${a.allowance}/once:${a.allowanceOncePer}` : `allowance:${a.allowance}`) : a.fairUse ? `fair:${a.fairUse.key}:${a.fairUse.cap}` : "none";
const KEYS = Object.keys(registry.actions);

describe("every action is classified", () => {
  it("the registry and this table name exactly the same actions", () => {
    expect(KEYS.filter((k) => !(k in CLASSIFIED)), "classify each new action in CLASSIFIED (plan, credits, limit)").toEqual([]);
    expect(Object.keys(CLASSIFIED).filter((k) => !(k in registry.actions)), "CLASSIFIED names an action that is gone").toEqual([]);
  });
  it.each(KEYS)("%s: plan, price and limit are as classified", (key) => {
    const a = registry.actions[key];
    expect({ plan: a.plan, credits: a.credits, limit: limitOf(a) }).toEqual(CLASSIFIED[key]);
  });
  it("an action that charges credits is never public, and every priced action has a prompt and a result rule", () => {
    for (const key of KEYS) if (registry.actions[key].plan === "public") expect(registry.actions[key].credits).toBe(0);
    for (const key of KEYS) expect(promptBody(key).length).toBeGreaterThan(0);
  });
});

describe("plan gating, asked of runAiAction for every action", () => {
  const as = (role: Member["role"], plan: Member["plan"], hasMemberAccess: boolean, aiEnabled = true): Member => ({ id: "u1", role, plan, hasMemberAccess, aiEnabled });
  const people = { spark: as("member", "spark", false), founding: as("member", "founding", true), regular: as("member", "regular", true), admin: as("admin", "regular", true), curator: as("curator", "regular", true) };
  // Past the plan check the request meets the size limit first, so an oversized input shows that the plan check let it through.
  const attempt = async (key: string, member: Member | null) => {
    const limit = actionSpec(key).maxInputChars ?? 40_000;
    const { deps, state } = world({ reply: () => ({}) });
    deps.flagEnabled = async () => true;
    const err = await runAiAction(key, { big: "x".repeat(limit + 1) }, member, asAll, "k", deps).then(() => null, (e) => e as { code: string });
    expect(state.reserved).toHaveLength(0);
    return err?.code;
  };
  const expected = (plan: string, who: keyof typeof people | "visitor") => {
    if (plan === "public") return true;
    if (who === "visitor") return false;
    if (plan === "spark") return true;
    if (plan === "member") return who !== "spark";
    return who === "admin" || who === "curator";   // curator-only actions
  };
  it.each(KEYS)("%s", async (key) => {
    const plan = registry.actions[key].plan;
    for (const [who, member] of [...Object.entries(people), ["visitor", null]] as [keyof typeof people | "visitor", Member | null][]) {
      const code = await attempt(key, member);
      if (expected(plan, who)) expect(code, `${key} for ${who}`).toBe("INPUT_TOO_LARGE");
      else expect(code, `${key} for ${who}`).toBe(plan !== "public" && !member ? "NOT_AUTHENTICATED" : "PLAN_REQUIRED");
    }
    if (plan !== "public") expect(await attempt(key, as("member", "founding", true, false))).toBe("AI_DISABLED");
  });
  it("member access is decided by has_member_access, which needs a paid plan, a trial or an extension, and admits active curators and admins", () => {
    const fn = latest(/create or replace function public\.has_member_access\([\s\S]*?\n\$\$;/)[0];
    expect(fn).toMatch(/role in \('curator',\s*'admin'\)/);
    expect(fn).toMatch(/has_paid_plan/);
  });
  it("an action behind a feature flag is off until the flag is on", async () => {
    for (const key of KEYS.filter((k) => registry.actions[k].flag && registry.actions[k].plan !== "public")) {
      const { deps } = world({ reply: () => ({}) });
      deps.flagEnabled = async () => false;
      const err = await runAiAction(key, {}, people.admin, asAll, "k", deps).then(() => null, (e) => e as { code: string });
      expect(err?.code, key).toBe("FEATURE_OFF");
    }
  });
});

describe("what each paid action asks the database to reserve", () => {
  it.each(KEYS.filter((k) => registry.actions[k].credits > 0 || registry.actions[k].allowance || registry.actions[k].fairUse))("%s", async (key) => {
    const spec = actionSpec(key);
    const { deps, state } = world({ reply: () => validOutput(key) });
    const member: Member = { id: "u1", role: "member", plan: "founding", hasMemberAccess: true, aiEnabled: true };
    const r = await runAiAction(key, promptVars(key, promptBody(key)), member, asAll, "same-key", deps);
    expect(state.reserved).toHaveLength(1);
    const req = state.reserved[0];
    expect(req).toMatchObject({ action: key, credits: spec.credits, allowanceKey: spec.allowance, fairUseKey: spec.fairUse?.key, fairUseCap: spec.fairUse?.cap });
    expect(req.allowanceScope).toBe(spec.allowance && spec.allowanceOncePer ? `${spec.allowanceOncePer}:scope-1` : undefined);
    // Every attempt reserves under its own ledger key, so a failed attempt can be released and a new one made.
    expect(req.idempotencyKey).toMatch(/^same-key:attempt:[0-9a-f-]{36}$/);
    expect(r.creditsCharged).toBe(spec.credits);
    // The same request again is the saved result: nothing more is reserved, so nothing more is charged or counted.
    await runAiAction(key, promptVars(key, promptBody(key)), member, asAll, "same-key", deps);
    expect(state.reserved).toHaveLength(1);
  });
  it("an action that uses an allowance once per piece of work cannot run without saying which piece", async () => {
    const { deps } = world({ reply: () => validOutput("script_section") });
    const { allowanceScopeId: _drop, ...noScope } = asAll;
    const err = await runAiAction("script_section", promptVars("script_section", promptBody("script_section")), { id: "u1", role: "member", plan: "founding", hasMemberAccess: true, aiEnabled: true }, noScope, "k", deps).then(() => null, (e) => e as Error);
    expect(err?.message).toMatch(/SCOPE_REQUIRED/);
  });
});

describe("the advertised numbers are the enforced numbers, and the credit headroom covers them", () => {
  const defaults = latest(/function public\.allowance_defaults\([\s\S]*?select case when p in \('founding','regular'\) or trialing then (\d+) else (\d+) end,\s*case when p in \('founding','regular'\) or trialing then (\d+) else (\d+) end,\s*case when p in \('founding','regular'\) or trialing then (\d+) else (\d+) end,\s*case when p in \('founding','regular'\) or trialing then (\d+) else (\d+) end,\s*case when p in \('founding','regular'\) or trialing then (\d+) else (\d+) end/);
  const n = (i: number) => Number(defaults[i]);
  const paid: Record<string, number> = { idea_batch: n(1), tailored_application: n(3), outline: n(5), script_draft: n(7), editing_pass: n(9) };
  const free: Record<string, number> = { idea_batch: n(2), tailored_application: n(4), outline: n(6), script_draft: n(8), editing_pass: n(10) };
  const pricing = readFileSync(join(__dirname, "../app/pricing/page.tsx"), "utf8");

  it("the pricing page promises what allowance_defaults gives a paid plan", () => {
    const say = (re: RegExp) => Number(pricing.match(re)?.[1]);
    expect(say(/(\d+) idea batches a month/)).toBe(paid.idea_batch);
    expect(say(/(\d+) tailored applications a month/)).toBe(paid.tailored_application);
    expect(say(/(\d+) outlines,/)).toBe(paid.outline);
    expect(say(/(\d+) script drafts,/)).toBe(paid.script_draft);
    expect(say(/(\d+) editing passes/)).toBe(paid.editing_pass);
  });
  it("the free plan gets one set of ideas and nothing else, as product.ts and the screens say", () => {
    expect(free).toEqual({ idea_batch: PRICING.trial.ideas, tailored_application: 0, outline: 0, script_draft: 0, editing_pass: 0 });
    expect(freeIdeasLine(false)).toMatch(/one set of ideas/);
  });
  it("every allowance key in the registry is one the database has, and a free plan's allowance matches the plan the action needs", () => {
    for (const [key, a] of Object.entries(registry.actions)) {
      if (!a.allowance) continue;
      expect(Object.keys(paid), `${key} names an allowance the database does not default`).toContain(a.allowance);
      // An action open to the free plan needs a free allowance; a member action must not be silently unlimited for free.
      if (a.plan === "spark") expect(free[a.allowance], key).toBeGreaterThan(0);
      else expect(free[a.allowance], key).toBe(0);
    }
  });
  it("the list of actions the database counts as named matches the registry", () => {
    const listed = [...latest(/function public\.uses_named_allowance\([\s\S]*?array\[([\s\S]*?)\]\)/)[1].matchAll(/'([a-z_]+)'/g)].map((m) => m[1]).sort();
    const named = KEYS.filter((k) => registry.actions[k].allowance || registry.actions[k].fairUse).sort();
    expect(listed).toEqual(named);
  });
  it("a month of everything advertised fits under the named ceiling, and every other action fits under the extra one", () => {
    const named = Number(latest(/function public\.monthly_credit_ceiling\(\) returns integer\s+language sql[^$]*\$\$ select (\d+)/)[1]);
    const extra = Number(latest(/function public\.monthly_extra_credit_ceiling\(\) returns integer\s+language sql[^$]*\$\$ select (\d+)/)[1]);
    let total = 0;
    for (const [allowance, count] of Object.entries(paid)) total += count * Math.max(...Object.values(registry.actions).filter((a) => a.allowance === allowance).map((a) => a.credits));
    const caps = new Map<string, { cap: number; dearest: number }>();
    for (const a of Object.values(registry.actions)) if (a.fairUse) caps.set(a.fairUse.key, { cap: a.fairUse.cap, dearest: Math.max(a.credits, caps.get(a.fairUse.key)?.dearest ?? 0) });
    for (const { cap, dearest } of caps.values()) total += cap * dearest;
    expect(total).toBeLessThanOrEqual(named);
    for (const [key, a] of Object.entries(registry.actions)) if (!a.allowance && !a.fairUse) expect(a.credits, key).toBeLessThanOrEqual(extra);
  });
  it("fair-use actions that share a key share one cap", () => {
    const seen = new Map<string, number>();
    for (const a of Object.values(registry.actions)) if (a.fairUse) { expect(seen.get(a.fairUse.key) ?? a.fairUse.cap).toBe(a.fairUse.cap); seen.set(a.fairUse.key, a.fairUse.cap); }
  });
});
