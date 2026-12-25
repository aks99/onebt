import { createElement, isValidElement } from "react";
import { beforeEach, expect, it, vi } from "vitest";
import ReportsPage from "@/app/(app)/admin/reports/page";
import TimerPage from "@/app/(app)/deliver/timer/page";
import ScriptPage from "@/app/(app)/write/script/page";
import PressKitPage from "@/app/(app)/amplify/press-kit/page";
import { GET as exportPressKit } from "@/app/api/export/press-kit/[talkId]/route";
import { lockScript, runPass, scoreScript, startScript, writeNextSection } from "@/app/(app)/write/actions";
import { POST as aiPost } from "@/app/api/ai/[action]/route";
import { POST as checkoutPost } from "@/app/api/billing/checkout/route";
import { POST as amplifyPost } from "@/app/api/phase2/amplify/route";
import { POST as emailPost } from "@/app/api/public/email-capture/route";
import { loadJourneyInput, type Talk } from "@/lib/talks";
import { skeletonFromOutline } from "@/lib/write/draft";
import { cutPercent, outlineForBudget, wordBudget, type OutlineDoc } from "@/lib/write/rules";

const mocks = vi.hoisted(() => ({
  from: vi.fn(), rpc: vi.fn(), runAction: vi.fn(), admin: vi.fn(), checkout: vi.fn(), reportError: vi.fn(), runAI: vi.fn(),
}));
vi.mock("next/cache", () => ({ revalidatePath: vi.fn() }));
vi.mock("@/lib/analytics/server", () => ({ trackLater: vi.fn() }));
vi.mock("@/lib/supabase/server", () => ({
  currentUser: async () => ({ id: "member", email: "member@example.com" }),
  supabaseServer: async () => ({ from: mocks.from, rpc: mocks.rpc }),
}));
vi.mock("@/lib/supabase/admin", () => ({ supabaseAdmin: mocks.admin }));
vi.mock("@/lib/security/rateLimit", () => ({ LIMITS: {}, underLimit: async () => true }));
vi.mock("@/lib/phase2-gate", () => ({ phase2Gate: async () => ({ ok: true }), phase2MasterFlag: () => "enabled" }));
vi.mock("@/lib/phase2b-server", () => ({ cohortRows: async () => [], cohortRowsOrError: async () => ({ rows: [], failed: false, error: null }) }));
vi.mock("@/lib/ai/server", () => ({ runActionForUser: mocks.runAction, profileText: () => "profile", complianceNotice: () => null, attemptToken: (parts: unknown[]) => JSON.stringify(parts) }));
vi.mock("@/lib/ai/deps", () => ({ realAiDeps: () => ({}) }));
vi.mock("@/lib/ai/runAiAction", () => ({ runAiAction: mocks.runAI }));
vi.mock("@/lib/billing/checkout", () => ({ CheckoutError: class extends Error {}, createPlanCheckout: mocks.checkout }));
vi.mock("@/lib/errors/report", () => ({ reportError: mocks.reportError }));
vi.mock("@/components/write/ScriptStudio", () => ({ ScriptStudio: () => null }));
vi.mock("@/lib/feature-flags", () => ({ requireFlag: async () => undefined }));
vi.mock("@/components/amplify/PressKit", () => ({ PressKit: () => null }));
vi.mock("@/components/deliver/TimerScreen", () => ({ TimerScreen: () => null }));
vi.mock("@/components/find/CohortStatsPanel", () => ({ CohortStatsPanel: () => null }));
vi.mock("@/components/admin/ui", () => ({ AdminError: () => null, Stat: () => null, Table: () => null, td: "" }));

function query(data: unknown = null, error: unknown = null) {
  const result = { data, error };
  return {
    select: vi.fn().mockReturnThis(), eq: vi.fn().mockReturnThis(), is: vi.fn().mockReturnThis(), neq: vi.fn().mockReturnThis(),
    gte: vi.fn().mockReturnThis(), order: vi.fn().mockReturnThis(), limit: vi.fn().mockReturnThis(),
    update: vi.fn().mockReturnThis(), insert: vi.fn().mockReturnThis(), upsert: vi.fn().mockReturnThis(),
    single: vi.fn().mockResolvedValue(result), maybeSingle: vi.fn().mockResolvedValue(result),
    then: (resolve: (value: typeof result) => unknown) => Promise.resolve(result).then(resolve),
  };
}

const outline: OutlineDoc = { sections: [{
  id: "hook", kind: "hook", purpose: "Revised opening", story_slot: false, target_seconds: 60,
  target_words: 150, ending_point: false, talking_points: [],
}] };
const draft = skeletonFromOutline(outline);
const talk = { id: "talk", user_id: "member", slot_minutes: 5, target_wpm: 170, measured_wpm: 160, publication: "delivered", published_url: "https://example.com/stats" } as Talk;

beforeEach(() => {
  vi.stubGlobal("React", { createElement });
  vi.resetAllMocks();
  mocks.from.mockImplementation(() => query());
  mocks.rpc.mockImplementation(() => query());
});

it("BUG-12 rebinds an existing script and resets its draft even when the revised outline reuses section IDs", async () => {
  const read = query({ id: "script", outline_version_id: "old", draft_id: "old-draft", draft_doc: draft });
  const bind = query({ id: "script" });
  mocks.from.mockReturnValueOnce(query({ id: "final", doc: outline })).mockReturnValueOnce(read).mockReturnValueOnce(bind);
  // P2-M2: the call also hands back what it replaced, so a failed first section can restore it.
  expect(await startScript("talk")).toMatchObject({ ok: true, data: { scriptId: "script", undo: { prev: { outlineVersionId: "old", draftId: "old-draft" } } } });
  expect(bind.update).toHaveBeenCalledWith({
    outline_version_id: "final", draft_doc: draft, draft_id: expect.not.stringMatching(/^old-draft$/), draft_started_at: expect.any(String),
  });
  expect(bind.eq).toHaveBeenCalledWith("outline_version_id", "old");
  expect(mocks.from).not.toHaveBeenCalledWith("script_versions");
  expect(bind.insert).not.toHaveBeenCalled();
});

it("BUG-12 resumes the draft bound to the final outline and commits the result as a new version", async () => {
  const script = { id: "script", talk_id: "talk", outline_version_id: "final", draft_doc: draft, draft_id: "new-draft", draft_outline_version_id: "final", slot_minutes: 5, target_wpm: 170, outline_versions: { doc: outline, status: "final" } };
  mocks.from.mockReturnValueOnce(query({ id: "final", doc: outline })).mockReturnValueOnce(query(script)).mockReturnValueOnce(query(script));
  mocks.runAction.mockResolvedValue({ ok: true, result: { output: { text: "New opening" } } });
  const written = { sections: [{ ...draft.sections[0], text: "New opening" }] };
  mocks.rpc.mockImplementation((name: string) => query(name === "save_script_section" ? { doc: written, revision: 8 } : { id: "version-2", version: 2 }));
  expect(await startScript("talk")).toMatchObject({ ok: true });
  expect(await writeNextSection("script")).toMatchObject({ ok: true, data: { done: true, versionId: "version-2" } });
  expect(mocks.runAction).toHaveBeenCalledWith("script_section", expect.objectContaining({
    outlineVersionId: "final", allowanceScopeId: "new-draft", vars: expect.objectContaining({ outline_json: JSON.stringify(outlineForBudget(outline, 5, 170)) }),
  }));
  expect(mocks.rpc).toHaveBeenCalledWith("finish_script_draft", { p_script: "script", p_draft: "new-draft", p_revision: 8, p_metrics: expect.objectContaining({ word_count: 2 }) });
});

it("BUG-13 and NEW-2 write one section to the current slot and send only that section to be merged", async () => {
  const saved: OutlineDoc = { sections: [
    { ...outline.sections[0], id: "a", target_seconds: 180, target_words: 450 }, { ...outline.sections[0], id: "b", target_seconds: 360, target_words: 900 },
  ] };
  const script = { id: "script", talk_id: "talk", outline_version_id: "final", draft_doc: skeletonFromOutline(saved), draft_id: "draft", draft_outline_version_id: "final", draft_revision: 3,
    slot_minutes: 5, target_wpm: 170, talks: { measured_wpm: 150 }, outline_versions: { doc: saved, status: "final" } };
  const table = query(script);
  mocks.from.mockImplementation((name: string) => name === "scripts" ? table : query());
  mocks.runAction.mockResolvedValue({ ok: true, result: { output: { text: "Mine", covered_point_ids: ["p1"] } } });
  // Another tab finished section b while this one was being written.
  const merged = { sections: [{ ...script.draft_doc.sections[0], text: "Mine" }, { ...script.draft_doc.sections[1], text: "Theirs" }] };
  mocks.rpc.mockImplementation((name: string) => query(name === "save_script_section" ? { doc: merged, revision: 5 } : { id: "v1", version: 1 }));
  expect(await writeNextSection("script")).toMatchObject({ ok: true, data: { done: true, doc: merged, versionId: "v1" } });
  expect(mocks.runAction).toHaveBeenCalledWith("script_section", expect.objectContaining({
    vars: expect.objectContaining({ section_id: "a", target_words: String(Math.round(wordBudget(5, 150).target / 3)) }),
  }));
  expect(mocks.rpc).toHaveBeenCalledWith("save_script_section", {
    p_script: "script", p_draft: "draft", p_section: "a", p_patch: { text: "Mine", covered_point_ids: ["p1"], uncovered: [] },
  });
  expect(mocks.rpc).toHaveBeenCalledWith("finish_script_draft", expect.objectContaining({ p_revision: 5 }));
  expect(table.update).not.toHaveBeenCalled();

  mocks.rpc.mockImplementation(() => query(null, { message: "SCRIPT_DRAFT_CHANGED" }));
  expect(await writeNextSection("script")).toMatchObject({ ok: false, code: "SAVE_FAILED" });
});

it("BUG-13 stores a score with the settings it was made for and refuses one made for older settings", async () => {
  mocks.from.mockReturnValue(query({ id: "version", word_count: 700, doc: draft, scripts: { talk_id: "talk", slot_minutes: 5, target_wpm: 170, talks: { measured_wpm: 160 } } }));
  mocks.runAction.mockResolvedValue({ ok: true, result: { output: { scores: [] } } });
  mocks.rpc.mockImplementation(() => query("saved"));
  expect(await scoreScript("version")).toMatchObject({ ok: true });
  expect(mocks.rpc).toHaveBeenCalledWith("save_script_rubric", { p_version: "version", p_rubric: { scores: [] }, p_slot: 5, p_wpm: 160, p_requested_at: expect.any(String) });
  mocks.rpc.mockImplementation(() => query("settings_changed"));
  expect(await scoreScript("version")).toMatchObject({ ok: false, code: "SETTINGS_CHANGED" });
  mocks.rpc.mockImplementation(() => query(null, { message: "SCRIPT_SCORE_OUTDATED" }));
  expect(await lockScript("version")).toMatchObject({ ok: false, code: "SCRIPT_SCORE_OUTDATED", message: expect.stringContaining("Score the script again") });
});

it.each([
  { slot: 5, wpm: 160, stale: false }, { slot: 10, wpm: 160, stale: true }, { slot: 5, wpm: 150, stale: true }, { slot: null, wpm: null, stale: true },
])("BUG-13 Script Studio marks a score made for $slot minutes at $wpm wpm stale: $stale", async ({ slot, wpm, stale }) => {
  mocks.from.mockImplementation((table: string) => query({
    talks: talk, scripts: { id: "script" }, outline_versions: { id: "final", doc: outline },
    script_versions: [{ id: "v1", doc: draft, rubric: { scores: [] }, rubric_slot_minutes: slot, rubric_wpm: wpm }],
  }[table]));
  mocks.rpc.mockImplementation(() => query([]));
  const page = await ScriptPage({ searchParams: Promise.resolve({}) });
  expect(page.props.rubricStale).toBe(stale);
  expect(page.props.outline.sections[0].target_words).toBe(wordBudget(5, 160).target);
});

it("BUG-13 Script Studio and the rehearsal timer read the same current talk budget", async () => {
  mocks.from.mockImplementation((table: string) => query({
    talks: talk, scripts: { id: "script", slot_minutes: 10, target_wpm: 150 }, script_versions: [],
    outline_versions: { id: "final", doc: outline },
  }[table]));
  mocks.rpc.mockImplementation((name: string) => query(name === "has_member_access" ? true : []));
  const [studio, timer] = await Promise.all([
    ScriptPage({ searchParams: Promise.resolve({}) }), TimerPage({ searchParams: Promise.resolve({}) }),
  ]);
  for (const view of [studio, timer]) expect(view.props).toMatchObject({ slotMinutes: 5, targetWpm: 170, measuredWpm: 160 });
});

it("BUG-13 editing passes and scoring use the current budget and scope retries to those settings", async () => {
  const script = { id: "script", talk_id: "talk", slot_minutes: 5, target_wpm: 170, talks: { measured_wpm: 160 } };
  const version = { id: "version", word_count: 1200, doc: draft, scripts: script };
  mocks.from.mockImplementation((table: string) => query(table === "scripts" ? script : table === "script_versions" ? version : null));
  mocks.runAction.mockResolvedValue({ ok: false, code: "TEST", message: "Prompt captured" });
  await runPass("script", "cut_to_time", "version");
  await scoreScript("version");
  expect(mocks.runAction).toHaveBeenCalledWith("editing_pass", expect.objectContaining({
    idempotencyKey: expect.stringContaining(":5:160:"),
    vars: expect.objectContaining({ word_budget: String(wordBudget(5, 160).target), percent: String(cutPercent(1200, 5, 160)) }),
  }));
  expect(mocks.runAction).toHaveBeenCalledWith("script_rubric", expect.objectContaining({
    idempotencyKey: "rubric:version:5:160",
    vars: expect.objectContaining({ slot_minutes: "5", target_wpm: "160" }),
  }));
});

const request = (body: unknown) => new Request("https://example.com/api", { method: "POST", body: JSON.stringify(body) });

it("BUG-22 clearing a clip plan updates the current row and clearing a quote kit writes empty arrays", async () => {
  const plan = query({ id: "latest", revision: 2, clips: [{ title: "One" }] });
  const kit = query();
  mocks.from.mockImplementation((table: string) => ({ clip_plans: plan, quote_kits: kit, feature_flags: query({ enabled: true }), talks: query(talk) }[table]));
  expect((await amplifyPost(request({ resource: "clip_plan", talkId: talk.id, payload: { clips: [], plan_id: "latest", revision: 2 } }))).status).toBe(200);
  expect(plan.update).toHaveBeenCalledWith({ clips: [] });
  expect(plan.eq).toHaveBeenCalledWith("revision", 2);
  expect(plan.eq).toHaveBeenCalledWith("id", "latest");
  expect(plan.insert).not.toHaveBeenCalled();
  expect((await amplifyPost(request({ resource: "quote_kit", talkId: talk.id, payload: { quotes: [], carousel: [] } }))).status).toBe(200);
  expect(kit.upsert).toHaveBeenCalledWith({ talk_id: "talk", user_id: "member", quotes: [], carousel: [] });
});

it.each([
  ["another plan was saved since", { plan_id: "older", revision: 2 }],
  ["the same plan changed since", { plan_id: "latest", revision: 1 }],
  ["the editor started with no plan", { plan_id: null, revision: null }],
  ["the client names no plan", {}],
])("NEW-7 refuses to clear a clip plan when %s", async (_why, ref) => {
  const plan = query({ id: "latest", revision: 2, clips: [{ title: "One" }] });
  mocks.from.mockImplementation((table: string) => ({ clip_plans: plan, feature_flags: query({ enabled: true }), talks: query(talk) }[table]));
  const response = await amplifyPost(request({ resource: "clip_plan", talkId: talk.id, payload: { clips: [], ...ref } }));
  expect(response.status).toBe(409);
  expect(await response.json()).toEqual({ error: "CLIP_PLAN_CHANGED" });
  expect(plan.update).not.toHaveBeenCalled();
});

it("NEW-7 reports a conflict when the plan changes between the check and the clear", async () => {
  const plan = query({ id: "latest", revision: 2, clips: [{ title: "One" }] });
  plan.maybeSingle.mockResolvedValueOnce({ data: { id: "latest", revision: 2, clips: [{ title: "One" }] }, error: null }).mockResolvedValueOnce({ data: null, error: null });
  mocks.from.mockImplementation((table: string) => ({ clip_plans: plan, feature_flags: query({ enabled: true }), talks: query(talk) }[table]));
  expect((await amplifyPost(request({ resource: "clip_plan", talkId: talk.id, payload: { clips: [], plan_id: "latest", revision: 2 } }))).status).toBe(409);
});

it.each([
  { publication: "delivered", published_url: "https://youtu.be/abcdefg", official: "" },
  { publication: "published", published_url: "https://example.com/stats", official: "" },
  { publication: "published", published_url: "https://youtu.be/abcdefg", official: "https://youtu.be/abcdefg" },
])("BUG-23 the press kit shows, saves and exports only the validated link ($publication, $published_url)", async ({ official, ...state }) => {
  const legacy = { one_sentence_idea: "Idea", bio: "", abstract: "", pull_quotes: [], speaking_topics: [], prior_stages: [], contact_email: "a@example.com", official_video_url: "https://example.com/old-stats" };
  const kit = query({ content: legacy });
  mocks.from.mockImplementation((table: string) => ({ press_kits: kit, feature_flags: query({ enabled: true }), talks: query({ ...talk, ...state }), prior_stages: query([]) }[table] ?? query()));
  expect((await PressKitPage()).props.initial.official_video_url).toBe(official);
  expect((await amplifyPost(request({ resource: "press_kit", talkId: talk.id, payload: { content: legacy } }))).status).toBe(200);
  expect(kit.upsert).toHaveBeenCalledWith(expect.objectContaining({ content: expect.objectContaining({ official_video_url: official }) }));
  const text = await (await exportPressKit(new Request("https://example.com/?format=md"), { params: Promise.resolve({ talkId: "talk" }) })).text();
  expect(text).not.toContain("old-stats");
  expect(text.includes("https://youtu.be/abcdefg")).toBe(!!official);
});

it.each(["source_url", "published_url"])("BUG-23 stats accept %s as a reading source and never update publication", async (key) => {
  const stats = query();
  const talkRow = query(talk);
  mocks.from.mockImplementation((table: string) => ({ talk_stats: stats, talks: talkRow, feature_flags: query({ enabled: true }) }[table]));
  const result = await amplifyPost(request({
    resource: "talk_stat", talkId: talk.id, payload: { on_date: "2027-01-09", views: 25, [key]: talk.published_url },
  }));
  expect(result.status).toBe(200);
  expect(stats.upsert).toHaveBeenCalledWith(expect.objectContaining({ source_url: talk.published_url, views: 25 }), { onConflict: "talk_id,on_date" });
  expect(talkRow.update).not.toHaveBeenCalled();
});

it("BUG-23 Journey uses publication status even on a talk with a legacy stats URL", async () => {
  expect((await loadJourneyInput("member", talk)).published).toBe(false);
  expect((await loadJourneyInput("member", { ...talk, publication: "published" })).published).toBe(true);
});

it("BUG-24 the admin cohort displays qualified sends from the readiness metric", async () => {
  mocks.rpc.mockImplementation((name: string) => query(name === "admin_reports" ? { outcomes: { applied: 25, ready_sent: 11 } } : {}));
  const stats = new Map<string, number>();
  function collect(node: unknown) {
    if (Array.isArray(node)) node.forEach(collect);
    if (isValidElement<{ label?: string; value?: number; children?: unknown }>(node)) {
      if (node.props.label && node.props.value !== undefined) stats.set(node.props.label, node.props.value);
      collect(node.props.children);
    }
  }
  collect(await ReportsPage());
  expect(stats.get("Applied")).toBe(25);
  expect(stats.get("Ready and sent")).toBe(11);
});

it.each([null, [], 4, "text", true])("BUG-31 rejects a non-object body (%j) on every entry point", async (body) => {
  const results = await Promise.all([
    aiPost(request(body), { params: Promise.resolve({ action: "idea_test" }) }),
    aiPost(request(body), { params: Promise.resolve({ action: "clip_plan" }) }),
    checkoutPost(request(body)),
    emailPost(request(body)),
  ]);
  for (const result of results) {
    expect(result.status).toBe(400);
    expect(await result.json()).toEqual({ error: "INVALID" });
  }
  expect(mocks.checkout).not.toHaveBeenCalled();
  expect(mocks.admin).not.toHaveBeenCalled();
  expect(mocks.runAction).not.toHaveBeenCalled();
  expect(mocks.runAI).not.toHaveBeenCalled();
});

it("BUG-31 the checkout error handler safely reports an unexpected failure with a non-string kind", async () => {
  const error = new Error("Checkout provider unavailable");
  mocks.checkout.mockRejectedValue(error);
  const result = await checkoutPost(request({ kind: { toString: null }, period: "monthly" }));
  expect(result.status).toBe(500);
  expect(await result.json()).toMatchObject({ error: "CHECKOUT_FAILED" });
  expect(mocks.reportError).toHaveBeenCalledWith(error, "checkout", { kind: "plan" });
});
