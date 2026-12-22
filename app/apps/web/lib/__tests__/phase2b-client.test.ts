import { afterEach, describe, expect, it, vi } from "vitest";
import { INTERVIEW_QUESTIONS, PLACEMENT_LABELS, STAGE_TYPE_LABELS, STORY_PROMPTS, callPhase2bAi, computeActiveCelebrations, postPhase2b } from "@/lib/phase2b-client";

const base = { ideaLocked: false, applicationsCount: 0, scriptLocked: false, talkPublished: false, dismissedKeys: [] as string[] };

describe("computeActiveCelebrations", () => {
  it("returns nothing when no milestone is earned", () => expect(computeActiveCelebrations(base)).toEqual([]));
  it("returns earned milestones in order with a next-step link", () => {
    const r = computeActiveCelebrations({ ...base, ideaLocked: true, applicationsCount: 2, scriptLocked: true, talkPublished: true });
    expect(r.map((c) => c.key)).toEqual(["idea_locked", "first_application", "script_locked", "talk_published"]);
    for (const c of r) { expect(c.title).toBeTruthy(); expect(c.body).toBeTruthy(); expect(c.href).toMatch(/^\//); }
  });
  it("hides dismissed milestones", () => {
    const r = computeActiveCelebrations({ ...base, ideaLocked: true, applicationsCount: 1, dismissedKeys: ["idea_locked"] });
    expect(r.map((c) => c.key)).toEqual(["first_application"]);
  });
  it("tolerates null dismissed keys", () => expect(computeActiveCelebrations({ ...base, ideaLocked: true, dismissedKeys: null })).toHaveLength(1));
});

describe("banks and labels", () => {
  it("has 4-5 unique story prompts including custom", () => {
    expect(STORY_PROMPTS.length).toBeGreaterThanOrEqual(4); expect(STORY_PROMPTS.length).toBeLessThanOrEqual(5);
    expect(new Set(STORY_PROMPTS.map((p) => p.key)).size).toBe(STORY_PROMPTS.length);
    expect(STORY_PROMPTS.some((p) => p.key === "custom")).toBe(true);
  });
  it("has 6-8 interview questions", () => { expect(INTERVIEW_QUESTIONS.length).toBeGreaterThanOrEqual(6); expect(INTERVIEW_QUESTIONS.length).toBeLessThanOrEqual(8); });
  it("labels every stage type and placement", () => {
    expect(Object.keys(STAGE_TYPE_LABELS).sort()).toEqual(["community", "local_talk", "panel", "podcast", "workshop"]);
    expect(Object.keys(PLACEMENT_LABELS).sort()).toEqual(["backup", "close", "hook", "middle"]);
  });
});

describe("fetch helpers", () => {
  afterEach(() => vi.unstubAllGlobals());
  const stub = (ok: boolean, body: any) => vi.stubGlobal("fetch", vi.fn(async () => ({ ok, json: async () => body, status: ok ? 200 : 400 })));
  it("postPhase2b returns data on success", async () => { stub(true, { ok: true, data: { id: "1" } }); expect(await postPhase2b({ kind: "story_delete", talkId: "t", id: "1" })).toEqual({ ok: true, data: { id: "1" } }); });
  it("postPhase2b surfaces error messages", async () => { stub(false, { error: "bad_request" }); const r = await postPhase2b({ kind: "x", talkId: "t" }); expect(r.ok).toBe(false); if (!r.ok) expect(r.message).toBe("bad_request"); });
  it("postPhase2b handles network failure", async () => { vi.stubGlobal("fetch", vi.fn(async () => { throw new Error("x"); })); const r = await postPhase2b({ kind: "x", talkId: "t" }); expect(r.ok).toBe(false); if (!r.ok) expect(r.message).toMatch(/network/i); });
  it("callPhase2bAi unwraps output and posts to the action route", async () => {
    stub(true, { output: { strength: "s" } });
    const r = await callPhase2bAi("interview_feedback", "t", { question: "q" });
    expect(r).toEqual({ ok: true, data: { strength: "s" } });
    expect((fetch as any).mock.calls[0][0]).toBe("/api/ai/interview_feedback");
  });
  it("callPhase2bAi reports failure", async () => { stub(false, { message: "limit reached", code: "LIMIT" }); const r = await callPhase2bAi("stage_ladder", "t", {}); expect(r.ok).toBe(false); if (!r.ok) expect(r.message).toBe("limit reached"); });
});
