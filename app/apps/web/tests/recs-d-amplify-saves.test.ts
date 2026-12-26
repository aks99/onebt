import { beforeEach, describe, expect, it, vi } from "vitest";
import { datePlanFromLaunch, saveCopyKit, savePlanText, saveUploadPack, setItemDoneById, setPublication, updateBio, useStandardPlan } from "@/app/(app)/amplify/actions";
import { buildBeatMap, drillResult, setTargetWpm, updateBeat } from "@/app/(app)/deliver/actions";
import { POST as amplifyPost } from "@/app/api/phase2/amplify/route";

// Two tabs saving the same talk, saves that match no record, and saves that would be cut short. Each save must either
// change what the member sees saved or say plainly why it did not.

const mocks = vi.hoisted(() => ({ from: vi.fn(), rpc: vi.fn(), runAction: vi.fn() }));
vi.mock("next/cache", () => ({ revalidatePath: vi.fn() }));
vi.mock("@/lib/analytics/server", () => ({ trackLater: vi.fn() }));
vi.mock("@/lib/supabase/server", () => ({
  currentUser: async () => ({ id: "member", email: "member@example.com" }),
  supabaseServer: async () => ({ from: mocks.from, rpc: mocks.rpc }),
}));
vi.mock("@/lib/phase2-gate", () => ({ phase2Gate: async () => ({ ok: true }) }));
vi.mock("@/lib/ai/server", async (load) => ({ ...await load<typeof import("@/lib/ai/server")>(), runActionForUser: mocks.runAction }));

type Result = { data?: unknown; error?: { message: string } | null };
function table(...results: Result[]) {
  const queue = results.map((r) => ({ data: r.data ?? null, error: r.error ?? null }));
  const next = () => (queue.length > 1 ? queue.shift()! : queue[0] ?? { data: null, error: null });
  const t: Record<string, any> = {};
  for (const m of ["select", "eq", "order", "limit", "update", "insert", "upsert", "delete"]) t[m] = vi.fn(() => t);
  t.single = vi.fn(async () => next());
  t.maybeSingle = vi.fn(async () => next());
  t.then = (done: (v: unknown) => unknown) => Promise.resolve(next()).then(done);
  return t;
}
const NOT_FOUND = { message: "NOT_FOUND" };
const calls = (name: string) => mocks.rpc.mock.calls.filter(([n]) => n === name).map(([, a]) => a);
beforeEach(() => { vi.resetAllMocks(); mocks.rpc.mockResolvedValue({ data: null, error: null }); mocks.from.mockImplementation(() => table({ data: null })); });

describe("two tabs on the launch plan", () => {
  it("a tick and a wording edit made in different tabs each send only their own field, in either order", async () => {
    mocks.rpc.mockImplementation(async (name: string) => ({ data: name === "save_launch_plan_text" ? 1 : 3, error: null }));
    // Tab A ticks, tab B saves wording; the second request is answered first.
    const tick = setItemDoneById("talk", "i1", true);
    const words = savePlanText("talk", [{ id: "i2", text: "New wording" }]);
    expect(await words).toEqual({ ok: true, data: { saved: 1 } });
    expect(await tick).toEqual({ ok: true, data: { done: 3 } });
    expect(calls("set_launch_item_done_by_id")).toEqual([{ p_talk: "talk", p_item: "i1", p_done: true }]);
    expect(calls("save_launch_plan_text")).toEqual([{ p_talk: "talk", p_edits: [{ id: "i2", text: "New wording" }] }]);
  });

  it("a tick on an item that a newer plan has replaced says so and does not claim success", async () => {
    mocks.rpc.mockResolvedValue({ data: null, error: NOT_FOUND });
    const r = await setItemDoneById("talk", "old-item", true);
    expect(r).toMatchObject({ ok: false, code: "NOT_FOUND" });
    expect((r as { message: string }).message).toContain("no longer in the plan");
  });

  it("wording for items that are all gone is a conflict, not a save", async () => {
    mocks.rpc.mockResolvedValue({ data: 0, error: null });
    expect(await savePlanText("talk", [{ id: "gone", text: "Edited" }])).toMatchObject({ ok: false, code: "PLAN_CHANGED" });
  });

  it("dating the plan when another tab already dated it changes nothing and says so", async () => {
    mocks.from.mockImplementation(() => table({ data: { plan: [{ id: "i1", when: "launch day + 2", text: "Post", phase: "launch" }] } }));
    mocks.rpc.mockResolvedValue({ data: 0, error: null });
    expect(await datePlanFromLaunch("talk", "2027-01-04")).toMatchObject({ ok: false, code: "PLAN_CHANGED" });
  });

  it("a plan that could not be read is not reported as 'make a plan first'", async () => {
    mocks.from.mockImplementation(() => table({ error: { message: "timeout" } }));
    expect(await datePlanFromLaunch("talk", "2027-01-04")).toMatchObject({ ok: false, code: "TRY_AGAIN" });
    expect(mocks.rpc).not.toHaveBeenCalled();
  });

  it("wording over 500 characters is refused whole, never cut short", async () => {
    const r = await savePlanText("talk", [{ id: "i1", text: "ok" }, { id: "i2", text: "x".repeat(501) }]);
    expect(r).toMatchObject({ ok: false, code: "TOO_LONG" });
    expect(mocks.rpc).not.toHaveBeenCalled();
  });
});

describe("launch copy and bio lines saved from two tabs", () => {
  it("whichever finishes last, the copy save writes the copy part and the bio save writes the bio part", async () => {
    let finishCopy!: (v: unknown) => void;
    mocks.from.mockImplementation((name: string) => table({ data: name === "talks" ? { publication: "not_delivered", published_url: null } : { copy_kit: {} } }));
    mocks.rpc.mockImplementation((name: string, args: { p_part?: string }) => (args.p_part === "copy" ? new Promise((res) => { finishCopy = res; }) : Promise.resolve({ data: "saved", error: null })));
    mocks.runAction.mockResolvedValue({ ok: true, result: { output: { linkedin_about: "About", website_bio: "Bio", signature_line: "Sig" }, id: "g1" } });
    const copy = saveCopyKit("talk", { linkedin_post: "My post", bio_updates: { linkedin_about: "Stale about" } });
    await Promise.resolve(); await Promise.resolve(); await Promise.resolve();
    const bio = await updateBio("talk", { linkedin_about: "", website_bio: "", signature_line: "" });
    expect(bio).toMatchObject({ ok: true });
    finishCopy({ data: "saved", error: null });
    expect(await copy).toEqual({ ok: true });
    const parts = mocks.rpc.mock.calls.map(([, a]) => a.p_part).sort();
    expect(parts).toEqual(["bio", "copy"]);
    expect(mocks.rpc.mock.calls.find(([, a]) => a.p_part === "bio")![1].p_value).toEqual({ linkedin_about: "About", website_bio: "Bio", signature_line: "Sig" });
  });
});

describe("a save that matches no record says so", () => {
  it.each([
    ["the upload pack", () => saveUploadPack("talk", { titles: ["A calm title"], description: "A description.", bio: "A bio.", tags: ["tedx"] })],
    ["the standard plan", () => useStandardPlan("talk")],
    ["the publication", () => setPublication("talk", { state: "delivered" })],
    ["the launch copy", () => saveCopyKit("talk", { linkedin_post: "A post" })],
  ])("%s: a missing talk is a clear message, not 'Could not save'", async (_label, act) => {
    mocks.rpc.mockResolvedValue({ data: null, error: NOT_FOUND });
    const r = await act();
    expect(r).toMatchObject({ ok: false, code: "NOT_FOUND" });
    expect((r as { message: string }).message).toMatch(/could not be found, so nothing was saved/);
  });

  it("publication saved again after a partial failure is not reported as a clean save", async () => {
    mocks.from.mockImplementation((name: string) => table({ data: name === "launch_plans" ? { plan: [{ id: "i1", when: "launch day", text: "t", phase: "launch" }], copy_kit: {} } : { published_url: null } }));
    mocks.rpc.mockImplementation(async (name: string) => ({ data: null, error: name === "save_launch_plan_dates" ? { message: "timeout" } : null }));
    expect(await setPublication("talk", { state: "published", url: "https://youtu.be/aaaaaaAAAA1" })).toMatchObject({ ok: false, code: "PARTIAL_SAVE" });
  });
});

describe("the amplify save route", () => {
  const post = (resource: string, payload: unknown) => amplifyPost(new Request("https://example.com/api", { method: "POST", body: JSON.stringify({ resource, talkId: "talk", payload }) }));
  const world = (deleted: unknown) => mocks.from.mockImplementation((name: string) => (name === "talk_stats" || name === "outcomes" ? table({ data: deleted }) : table({ data: name === "feature_flags" ? { enabled: true } : { id: "talk", publication: "not_delivered", published_url: null } })));

  it("removing a reading or an outcome that is already gone is a 404 with a plain message, not a success", async () => {
    world([]);
    for (const [resource, payload] of [["talk_stat_delete", { on_date: "2026-12-01" }], ["outcome_delete", { id: "o1" }]] as const) {
      const res = await post(resource, payload);
      expect(res.status).toBe(404);
      expect(await res.json()).toMatchObject({ error: "NOT_FOUND" });
    }
  });
  it("removing one that exists is a success", async () => {
    world([{ on_date: "2026-12-01", id: "o1" }]);
    expect((await post("talk_stat_delete", { on_date: "2026-12-01" })).status).toBe(200);
    expect((await post("outcome_delete", { id: "o1" })).status).toBe(200);
  });
});

describe("deliver saves that match no record", () => {
  it("a drill result for a beat that a rebuilt beat map removed tells the member the script changed", async () => {
    mocks.rpc.mockResolvedValue({ data: null, error: NOT_FOUND });
    const r = await drillResult("old-beat", "hit");
    expect(r).toMatchObject({ ok: false, code: "NOT_FOUND" });
    expect((r as { message: string }).message).toContain("script may have changed");
    mocks.rpc.mockResolvedValue({ data: [], error: null });
    expect(await drillResult("old-beat", "hit")).toMatchObject({ ok: false, code: "NOT_FOUND" });
  });
  it("editing a cue on a removed beat says the same", async () => {
    mocks.rpc.mockResolvedValue({ data: null, error: NOT_FOUND });
    expect(await updateBeat("old-beat", { first_words: "New cue" })).toMatchObject({ ok: false, code: "NOT_FOUND" });
  });
  it("a pace saved to a talk that matched no row is not reported as saved", async () => {
    mocks.from.mockImplementation(() => table({ data: [] }));
    expect(await setTargetWpm("talk", 150)).toMatchObject({ ok: false, code: "NOT_FOUND" });
    mocks.from.mockImplementation(() => table({ data: [{ id: "talk" }] }));
    expect(await setTargetWpm("talk", 150)).toEqual({ ok: true });
  });
  it("building a beat map with no locked script is refused before anything is charged", async () => {
    mocks.from.mockImplementation(() => table({ data: { id: "s", locked_version_id: null } }));
    expect(await buildBeatMap("talk")).toMatchObject({ ok: false, code: "SCRIPT_NOT_LOCKED" });
    expect(mocks.runAction).not.toHaveBeenCalled();
  });
});
