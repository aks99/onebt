import { beforeEach, describe, expect, it, vi } from "vitest";
import { discardDraft, setTalkLength, startScript, undoDraftStart } from "@/app/(app)/write/actions";
import { complianceFlags } from "@/lib/amplify/rules";
import { checkOutput } from "@/lib/ai/outputChecks";
import { readLengthInput, usableLength, SLOT_RANGE, WPM_RANGE } from "@/lib/write/length";
import { skeletonFromOutline } from "@/lib/write/draft";
import type { OutlineDoc, ScriptDoc } from "@/lib/write/rules";

// Fable 38, write and deliver: P2-M2, P2-L3, P2-L4 (server side).

const mocks = vi.hoisted(() => ({ from: vi.fn(), rpc: vi.fn() }));
vi.mock("next/cache", () => ({ revalidatePath: vi.fn() }));
vi.mock("@/lib/analytics/server", () => ({ trackLater: vi.fn() }));
vi.mock("@/lib/supabase/server", () => ({
  currentUser: async () => ({ id: "member", email: "member@example.com" }),
  supabaseServer: async () => ({ from: mocks.from, rpc: mocks.rpc }),
}));
vi.mock("@/lib/talks", () => ({ currentTalk: vi.fn() }));

type Result = { data: unknown; error: { message: string; code?: string } | null };
function table(...results: Partial<Result>[]) {
  const queue = results.map((r) => ({ data: r.data ?? null, error: r.error ?? null }));
  const next = () => (queue.length > 1 ? queue.shift()! : queue[0] ?? { data: null, error: null });
  const t: Record<string, any> = {};
  for (const method of ["select", "eq", "in", "is", "not", "order", "limit", "update", "insert", "upsert", "delete"]) t[method] = vi.fn(() => t);
  t.single = vi.fn(async () => next());
  t.maybeSingle = vi.fn(async () => next());
  t.then = (done: (value: Result) => unknown) => Promise.resolve(next()).then(done);
  return t;
}
function tables(map: Record<string, ReturnType<typeof table>>) { mocks.from.mockImplementation((n: string) => map[n] ?? (map[n] = table({ data: null }))); return map; }

const outline: OutlineDoc = { sections: [{ id: "hook", kind: "hook", purpose: "Open", target_seconds: 60, ending_point: false, talking_points: [] }, { id: "close", kind: "close", purpose: "Close", target_seconds: 60, ending_point: true, talking_points: [] }] } as unknown as OutlineDoc;
const empty = skeletonFromOutline(outline);
const written: ScriptDoc = { sections: empty.sections.map((s, i) => (i === 0 ? { ...s, text: "Written." } : s)) };

beforeEach(() => { vi.resetAllMocks(); });

describe("P2-M2 a failed first section leaves the member on their finished script", () => {
  it("startScript hands back what Draft again replaced", async () => {
    const scripts = table({ data: { id: "s1", outline_version_id: "ov-old", draft_doc: written, draft_id: "d-old", draft_started_at: "2026-12-01T00:00:00Z" } }, { data: { id: "s1" } });
    tables({ outline_versions: table({ data: { id: "ov-new", doc: outline } }), scripts });
    const r = await startScript("talk");
    expect(r.ok && r.data?.undo).toMatchObject({ prev: { outlineVersionId: "ov-old", draftDoc: written, draftId: "d-old", draftStartedAt: "2026-12-01T00:00:00Z" } });
    expect(r.ok && r.data?.undo?.draftId).toMatch(/[0-9a-f-]{36}/);
  });

  it("puts the earlier outline, draft and draft id back, guarded on the draft this request made", async () => {
    const scripts = table({ data: { draft_doc: empty, draft_id: "mine" } }, { data: { id: "s1" } });
    tables({ scripts });
    const r = await undoDraftStart("s1", { draftId: "mine", prev: { outlineVersionId: "ov-old", draftDoc: written, draftId: "d-old", draftStartedAt: "t0" } });
    expect(r.ok).toBe(true);
    expect(scripts.update).toHaveBeenCalledWith({ outline_version_id: "ov-old", draft_doc: written, draft_id: "d-old", draft_started_at: "t0", draft_outline_version_id: null });
    expect(scripts.eq).toHaveBeenCalledWith("draft_id", "mine");
  });

  it("does nothing when another tab has moved on to a different draft, or the draft has text", async () => {
    const other = table({ data: { draft_doc: empty, draft_id: "someone-elses" } });
    tables({ scripts: other });
    await undoDraftStart("s1", { draftId: "mine", prev: { outlineVersionId: "ov-old", draftDoc: null, draftId: null, draftStartedAt: null } });
    expect(other.update).not.toHaveBeenCalled();
    const typed = table({ data: { draft_doc: written, draft_id: "mine" } });
    tables({ scripts: typed });
    await undoDraftStart("s1", { draftId: "mine", prev: { outlineVersionId: "ov-old", draftDoc: null, draftId: null, draftStartedAt: null } });
    expect(typed.update).not.toHaveBeenCalled();
  });

  it("when the earlier outline is no longer final it keeps a partly written earlier draft and never errors", async () => {
    const scripts = table({ data: { draft_doc: empty, draft_id: "mine" } }, { error: { message: "OUTLINE_NOT_FINAL: finalize" } }, { data: { id: "s1" } });
    tables({ scripts });
    const r = await undoDraftStart("s1", { draftId: "mine", prev: { outlineVersionId: "ov-old", draftDoc: written, draftId: "d-old", draftStartedAt: "t0" } });
    expect(r.ok).toBe(true);
    expect(scripts.update).toHaveBeenLastCalledWith({ draft_doc: written, draft_id: "d-old", draft_started_at: "t0", draft_outline_version_id: null });
  });

  it("discard clears only the draft, guarded on its id", async () => {
    const scripts = table({ data: null });
    tables({ scripts });
    expect((await discardDraft("s1", "d1")).ok).toBe(true);
    expect(scripts.update).toHaveBeenCalledWith({ draft_doc: null, draft_id: null, draft_started_at: null });
    expect(scripts.eq).toHaveBeenCalledWith("draft_id", "d1");
    expect(mocks.from).toHaveBeenCalledTimes(1);
    expect(mocks.from).toHaveBeenCalledWith("scripts");
  });
});

describe("P2-L3 the no re-upload rule", () => {
  const blocks = (t: string) => complianceFlags(t).some((f) => f.rule === "no re-upload" && f.blocking);
  it("lets ordinary words through", () => {
    for (const t of ["Look in the mirror and ask what you believe.", "TEDxBoston will upload the talk in the spring.", "The organizers upload the video within weeks.", "A mirror image of the problem."]) expect(blocks(t), t).toBe(false);
  });
  it("still blocks real re-uploads", () => {
    for (const t of ["I will upload my talk to my channel.", "We'll upload the video to our site.", "Mirror the video on my channel.", "Please re-upload it.", "Upload your talk to YouTube.", "Download the talk and share it.", "I plan to mirror the talk on Vimeo."]) expect(blocks(t), t).toBe(true);
  });
});

describe("P2-L3 a draft the app refuses is released before the charge settles", () => {
  it("checkOutput throws for blocked launch copy and for a clip over 60 seconds", () => {
    expect(() => checkOutput("launch_copy", { personal_email: "I will upload my talk to my channel.", linkedin_post: "Watch it." })).toThrow();
    expect(() => checkOutput("upload_pack", { titles: ["Fine"], description: "Mirror the video on my channel", bio: "x" })).toThrow();
    expect(() => checkOutput("launch_copy", { personal_email: "Look in the mirror.", linkedin_post: "Look in the mirror." })).not.toThrow();
    const clip = { title: "t", start_cue: "a", end_cue: "b", duration_seconds: 75, hook: "h", quotable_line: "q", post_text: "p" };
    expect(() => checkOutput("clip_plan", { clips: [clip] })).toThrow(/60 seconds/);
    expect(() => checkOutput("clip_plan", { clips: [{ ...clip, duration_seconds: 45 }] })).not.toThrow();
  });
});

describe("P2-L4 talk length and pace", () => {
  it("reads a typed value without turning empty into 0", () => {
    expect(readLengthInput("", SLOT_RANGE, "length")).toEqual({ kind: "empty" });
    expect(readLengthInput("  ", WPM_RANGE, "pace")).toEqual({ kind: "empty" });
    expect(readLengthInput("12", SLOT_RANGE, "length")).toEqual({ kind: "ok", n: 12 });
    expect(readLengthInput("25", SLOT_RANGE, "length")).toMatchObject({ kind: "clamped", n: 18 });
    expect(readLengthInput("60", WPM_RANGE, "pace")).toMatchObject({ kind: "clamped", n: 110 });
  });
  it("the server ignores empty values and returns what it saved", () => {
    expect(usableLength(null, SLOT_RANGE)).toBeNull(); expect(usableLength(0, SLOT_RANGE)).toBeNull(); expect(usableLength(Number.NaN, WPM_RANGE)).toBeNull();
    expect(usableLength(25, SLOT_RANGE)).toBe(18);
  });
  it("setTalkLength saves only a usable value and answers with the stored one", async () => {
    const talks = table({ data: { slot_minutes: 18, target_wpm: 150 } });
    tables({ talks });
    const r = await setTalkLength("t1", 25, null);
    expect(talks.update).toHaveBeenCalledWith({ slot_minutes: 18 });
    expect(r).toEqual({ ok: true, data: { slotMinutes: 18, targetWpm: 150 } });
    const none = table({ data: { slot_minutes: 10, target_wpm: 150 } });
    tables({ talks: none });
    expect(await setTalkLength("t1", null, null)).toEqual({ ok: true, data: { slotMinutes: 10, targetWpm: 150 } });
    expect(none.update).not.toHaveBeenCalled();
  });
});
