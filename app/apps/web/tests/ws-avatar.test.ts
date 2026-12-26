import { beforeEach, describe, expect, it, vi } from "vitest";

// The organizer and audience profile: the pure helpers, then the three actions against a small in-memory client so
// the tests look at what was written and charged, not at which calls were made.

type Row = Record<string, any>;
const world = vi.hoisted(() => ({
  user: { id: "u1" } as { id: string } | null,
  access: true,
  talks: [{ id: "t1", user_id: "u1" }, { id: "t2", user_id: "u2" }] as Row[],
  tables: {} as Record<string, Row[]>,
  failOn: {} as Record<string, string>,
  seq: 0,
  revalidated: [] as string[],
  generate: vi.fn(),
  touched: [] as string[],
}));

function client() {
  const builder = (name: string) => {
    const rows = (world.tables[name] ??= []);
    let op = "select"; let payload: any; let opts: any; const filters: ((r: Row) => boolean)[] = []; let one = false; let max = Infinity;
    world.touched.push(name);
    const q: any = {
      select: () => q,
      eq: (c: string, v: unknown) => { filters.push((r) => r[c] === v); return q; },
      not: (c: string, _o: string, v: unknown) => { filters.push((r) => r[c] !== v && r[c] !== undefined); return q; },
      order: () => q,
      limit: (n: number) => { max = n; return q; },
      maybeSingle: () => { one = true; return q; },
      insert: (p: any) => { op = "insert"; payload = p; return q; },
      update: (p: any) => { op = "update"; payload = p; return q; },
      upsert: (p: any, o: any) => { op = "upsert"; payload = p; opts = o; return q; },
      then: (a: any, b: any) => Promise.resolve(run()).then(a, b),
    };
    const run = () => {
      const failure = world.failOn[`${name}.${op}`];
      if (failure) return { data: null, error: { message: failure } };
      const hit = () => rows.filter((r) => filters.every((f) => f(r)));
      let out: Row[];
      if (op === "insert") { const r = { id: `${name}-${++world.seq}`, created_at: `2026-12-25T10:00:${String(world.seq).padStart(2, "0")}Z`, ...payload }; rows.push(r); out = [r]; }
      else if (op === "upsert") {
        const c = String(opts?.onConflict ?? "id");
        const found = rows.find((r) => r[c] === payload[c]);
        if (found) { Object.assign(found, payload, { updated_at: `u${++world.seq}` }); out = [found]; } else { const r = { notes: "", updated_at: `u${++world.seq}`, ...payload }; rows.push(r); out = [r]; }
      }
      else if (op === "update") { out = hit(); out.forEach((r) => Object.assign(r, payload, { updated_at: `u${++world.seq}` })); }
      else out = hit().slice(0, max);
      return { data: one ? out[0] ?? null : out, error: null };
    };
    return q;
  };
  return { from: builder, rpc: async () => ({ data: world.access, error: null }) };
}

vi.mock("next/cache", () => ({ revalidatePath: (p: string) => { world.revalidated.push(p); } }));
vi.mock("@/lib/supabase/server", () => ({ currentUser: async () => world.user, supabaseServer: async () => client() }));
vi.mock("@/lib/feature-flags", () => ({ requireFlag: async () => undefined }));
vi.mock("@/lib/access", () => ({ readPlanState: async () => null, pausedSentence: () => "paused", RESUME_HREF: "/billing" }));
vi.mock("@/lib/talks", () => ({
  TalkLoadError: class extends Error {},
  currentTalk: async (userId: string, talkId?: string) => world.talks.find((t) => t.user_id === userId && (!talkId || t.id === talkId)) ?? null,
}));
vi.mock("@/lib/ai/server", () => ({
  attemptToken: (parts: unknown[]) => JSON.stringify(parts.map((p) => p ?? null)),
  complianceNotice: (r: { linterRan: boolean }) => (r.linterRan ? null : "notice"),
}));
vi.mock("@/lib/workspace/generate", () => ({ runMemberGeneration: (...a: unknown[]) => world.generate(...a) }));

import { avatarEdited, avatarStale, avatarVars, parseAvatarProfile, AVATAR_MAX_INPUT_CHARS } from "@/lib/workspace/avatar";
import { inputSizeError } from "@/lib/ai/runAiAction";
import { actionSpec } from "@onebigtalk/prompts";
import { generateAvatar, resetAvatar, saveAvatarNotes } from "@/app/(app)/find/avatar/actions";

const PROFILE = {
  organizer: { looks_for: ["A clear idea"], rejects: [{ reason: "Too broad", tied_to: "your belief line" }] },
  audience: { who: "Local people.", cares_about: ["Hope"] },
  myths: [{ myth: "Myth one", how_the_talk_answers: "By story" }],
  pitch_angles: ["a", "b", "c"], needs_from_speaker: ["A proof story"],
};
const out = (output: unknown = PROFILE) => ({ ok: true, result: { output, linterRan: true, llmCallId: "c1" } });
const seed = () => {
  world.tables = {
    feature_flags: [{ key: "workspace_v2", enabled: true }],
    ideas: [{ id: "i1", talk_id: "t1", status: "locked", revision: 2, title_working: "My idea", throughline: "Why" }],
    idea_dossiers: [{ talk_id: "t1", answers: {}, pasted_material: "pasted words" }],
    talk_sentences: [{ talk_id: "t1", key: "promise", sentence: "I help X do Y.", complete: true }],
    story_bank: [{ talk_id: "t1", title: "Core", takeaway: "Keep going", story_type: "origin" }, { talk_id: "t1", title: "Loose", takeaway: "x", story_type: null }],
    target_list: [{ talk_id: "t1", priority: 1, events: { name: "TEDxOne", theme: "Change", city: "Leeds" } }],
    organizer_research: [{ talk_id: "t1", event_name: "TEDxOne", theme: "Change", past_talks_notes: "short talks" }],
    organizer_contacts: [{ talk_id: "t1", name: "Secret Person" }],
    audience_avatars: [], field_versions: [],
  };
};
beforeEach(() => {
  world.user = { id: "u1" }; world.access = true; world.failOn = {}; world.seq = 0; world.revalidated = []; world.touched = [];
  world.generate.mockReset(); world.generate.mockResolvedValue(out()); seed();
});

describe("avatarVars", () => {
  it("passes every variable the prompt names, as strings", () => {
    const v = avatarVars({ idea: { title_working: "T" }, positioning: "P", dossier: "D", events: [{ name: "N", theme: "Th", city: "C" }], research: [{ event_name: "E" }] });
    expect(Object.keys(v).sort()).toEqual(["dossier", "events", "idea_json", "positioning", "research_notes"]);
    for (const x of Object.values(v)) expect(typeof x).toBe("string");
    expect(v.events).toBe("N / Th / C");
  });
  it("reads none for what is not there", () => {
    const v = avatarVars({ idea: null });
    expect([v.positioning, v.dossier, v.events, v.research_notes]).toEqual(["none", "none", "none", "none"]);
  });
  it("applies the caps and stays under the action's limit even with huge input", () => {
    const big = "x".repeat(50000);
    const v = avatarVars({
      idea: Object.fromEntries(["title_working", "throughline", "belief_challenged", "antagonist", "evidence_notes", "audience_action", "why_this_speaker", "talk_type"].map((k) => [k, big])),
      positioning: big, dossier: big,
      events: Array.from({ length: 30 }, (_, i) => ({ name: big, theme: big, city: `c${i}` })),
      research: Array.from({ length: 12 }, () => ({ event_name: big, theme: big, past_talks_notes: big, audience_profile: big, angle_fit: big })),
    });
    expect(v.dossier.length).toBe(6000);
    expect(v.events.split("\n").length).toBeLessThanOrEqual(10);
    expect(v.research_notes.split("\n").length).toBeLessThanOrEqual(5);
    expect(Object.values(v).join("").length).toBeLessThan(AVATAR_MAX_INPUT_CHARS);
  });
  it.each([["quotes", '"'], ["backslashes", "\\"], ["control characters", "a\u0001"], ["halves of characters", "a\ud83d"], ["emoji", "a😀"]])("stays under the limit when everything is full of %s", (_name, unit) => {
    const big = unit.repeat(5000);
    const v = avatarVars({
      idea: Object.fromEntries(["title_working", "throughline", "belief_challenged", "antagonist", "evidence_notes", "audience_action", "why_this_speaker", "talk_type"].map((k) => [k, big])),
      positioning: big, dossier: big, events: Array.from({ length: 10 }, () => ({ name: big, theme: big, city: big })),
      research: Array.from({ length: 5 }, () => ({ event_name: big, theme: big, past_talks_notes: big, audience_profile: big, angle_fit: big })),
    });
    expect(inputSizeError(v, actionSpec("audience_avatar"))).toBeNull();
    expect(v.idea_json).not.toContain("\\u");
    for (const text of Object.values(JSON.parse(v.idea_json) as Record<string, string>)) expect(text.length).toBeGreaterThan(200);
  });
  it("ordinary idea text keeps its full 500 characters, a few quotes included", () => {
    const text = `She said "stop" and the room stopped. ${"x".repeat(462)}`;
    expect(JSON.parse(avatarVars({ idea: { throughline: text } }).idea_json).throughline).toBe(text);
  });
  it("sends at most 10 events and 5 research rows", () => {
    const v = avatarVars({ idea: {}, events: Array.from({ length: 15 }, (_, i) => ({ name: `E${i}` })), research: Array.from({ length: 8 }, (_, i) => ({ event_name: `R${i}` })) });
    expect(v.events.split("\n")).toHaveLength(10);
    expect(v.research_notes.split("\n")).toHaveLength(5);
  });
});

describe("avatarStale and avatarEdited", () => {
  const row = { idea_id: "i1", idea_revision: 2 };
  it("is stale when the idea id or the revision differs", () => {
    expect(avatarStale(row, { id: "i1", revision: 2 })).toBe(false);
    expect(avatarStale(row, { id: "i1", revision: 3 })).toBe(true);
    expect(avatarStale(row, { id: "i9", revision: 2 })).toBe(true);
    expect(avatarStale(null, { id: "i1", revision: 2 })).toBe(false);
    expect(avatarStale(row, null)).toBe(false);
  });
  it("offers the system version only when the profile differs", () => {
    expect(avatarEdited({ profile: { a: 1, b: 2 }, system_profile: { b: 2, a: 1 } })).toBe(false);
    expect(avatarEdited({ profile: { a: 1 }, system_profile: { a: 2 } })).toBe(true);
  });
});

describe("parseAvatarProfile", () => {
  it("returns null for junk and for {}", () => {
    for (const j of [null, undefined, 5, "x", [], {}, { organizer: 4, myths: "no" }]) expect(parseAvatarProfile(j)).toBeNull();
  });
  it("reads a profile with missing lists", () => {
    const p = parseAvatarProfile({ pitch_angles: ["one", 3, "  "], organizer: { looks_for: ["a"] } });
    expect(p?.pitch_angles).toEqual(["one"]);
    expect(p?.organizer.rejects).toEqual([]);
    expect(p?.myths).toEqual([]);
  });
});

describe("generateAvatar", () => {
  it("refuses a free member before any generation", async () => {
    world.access = false;
    const r = await generateAvatar("t1");
    expect(r).toMatchObject({ ok: false, code: "PLAN_REQUIRED" });
    expect(world.generate).not.toHaveBeenCalled();
  });
  it("refuses another member's talk", async () => {
    expect(await generateAvatar("t2")).toMatchObject({ ok: false, code: "NOT_FOUND" });
    expect(world.generate).not.toHaveBeenCalled();
  });
  it("refuses bad input and signed-out callers", async () => {
    expect(await generateAvatar({} as never)).toMatchObject({ ok: false, code: "BAD_INPUT" });
    world.user = null;
    expect(await generateAvatar("t1")).toMatchObject({ ok: false, code: "NOT_AUTHENTICATED" });
  });
  it("needs a locked idea and says so", async () => {
    world.tables.ideas = [];
    const r = await generateAvatar("t1");
    expect(r).toMatchObject({ ok: false, code: "IDEA_NOT_LOCKED" });
    expect((r as any).message).toMatch(/Lock your idea/);
    expect(world.generate).not.toHaveBeenCalled();
  });
  it("stops before generating when the existing row cannot be read", async () => {
    world.failOn["audience_avatars.select"] = "boom";
    const r = await generateAvatar("t1");
    expect(r).toMatchObject({ ok: false, code: "TRY_AGAIN" });
    expect(world.generate).not.toHaveBeenCalled();
  });
  it("writes the profile, builds all variables from saved rows and never touches organizer_contacts", async () => {
    const r = await generateAvatar("t1");
    expect(r).toEqual({ ok: true, data: { notice: null } });
    const req = world.generate.mock.calls[0][1];
    expect(world.generate.mock.calls[0][0]).toBe("audience_avatar");
    expect(req.idempotencyKey).toBe("avatar:t1");
    expect(Object.keys(req.vars).sort()).toEqual(["dossier", "events", "idea_json", "positioning", "research_notes"]);
    expect(req.vars.events).toBe("TEDxOne / Change / Leeds");
    expect(req.vars.positioning).toContain("Core: Keep going");
    expect(req.vars.positioning).not.toContain("Loose");
    expect(JSON.stringify(req)).not.toContain("Secret Person");
    expect(world.touched).not.toContain("organizer_contacts");
    expect(world.tables.audience_avatars[0]).toMatchObject({ talk_id: "t1", user_id: "u1", idea_id: "i1", idea_revision: 2, profile: PROFILE, system_profile: PROFILE });
    expect(world.revalidated).toEqual(expect.arrayContaining(["/find/avatar", "/today", "/find/pitch", "/journey"]));
  });
  it("keeps the member's notes when it writes again", async () => {
    await generateAvatar("t1");
    await saveAvatarNotes("t1", "my notes");
    world.generate.mockResolvedValue(out({ ...PROFILE, pitch_angles: ["new1", "new2", "new3"] }));
    await generateAvatar("t1");
    expect(world.tables.audience_avatars[0].notes).toBe("my notes");
    expect(world.tables.audience_avatars[0].profile.pitch_angles[0]).toBe("new1");
  });
  it("says it was written but not saved, and that a retry is not charged again", async () => {
    world.failOn["audience_avatars.upsert"] = "disk";
    const r = await generateAvatar("t1");
    expect(r).toMatchObject({ ok: false, code: "SAVE_FAILED" });
    expect((r as any).message).toMatch(/written but not saved/);
    expect((r as any).message).toMatch(/not charged again/);
  });
  it("keeps the same retry identity after a failed save, even when notes were saved in between", async () => {
    await generateAvatar("t1");
    await saveAvatarNotes("t1", "first");
    world.generate.mockClear();
    world.failOn["audience_avatars.upsert"] = "disk";
    await generateAvatar("t1");
    const a1 = world.generate.mock.calls[0][1].attempt;
    delete world.failOn["audience_avatars.upsert"];
    const before = world.tables.audience_avatars[0].updated_at;
    expect((await saveAvatarNotes("t1", "second, typed after the failure")).ok).toBe(true);
    expect(world.tables.audience_avatars[0].updated_at).not.toBe(before);
    await generateAvatar("t1");
    expect(world.generate.mock.calls[1][1].attempt).toBe(a1);
  });
  it("uses a new identity once a result has been saved", async () => {
    await generateAvatar("t1");
    world.generate.mockResolvedValue(out({ ...PROFILE, pitch_angles: ["x", "y", "z"] }));
    await generateAvatar("t1");
    world.generate.mockClear();
    await generateAvatar("t1");
    const first = world.generate.mock.calls[0][1].attempt;
    world.generate.mockResolvedValue(out({ ...PROFILE, pitch_angles: ["p", "q", "r"] }));
    await generateAvatar("t1");
    await generateAvatar("t1");
    expect(world.generate.mock.calls[2][1].attempt).not.toBe(first);
  });
  it("passes a generation refusal through as it is", async () => {
    world.generate.mockResolvedValue({ ok: false, code: "PREVIEW_READ_ONLY", message: "preview words" });
    expect(await generateAvatar("t1")).toEqual({ ok: false, code: "PREVIEW_READ_ONLY", message: "preview words" });
  });
});

describe("saveAvatarNotes and resetAvatar", () => {
  it("refuses notes over 4000 characters and does not cut them", async () => {
    await generateAvatar("t1");
    const r = await saveAvatarNotes("t1", "x".repeat(4001));
    expect(r).toMatchObject({ ok: false, code: "TOO_LONG" });
    expect(world.tables.audience_avatars[0].notes).toBe("");
    expect((await saveAvatarNotes("t1", "x".repeat(4000))).ok).toBe(true);
  });
  it("needs the profile first", async () => {
    const r = await saveAvatarNotes("t1", "hello");
    expect(r).toMatchObject({ ok: false, code: "NO_PROFILE" });
    expect((r as any).message).toMatch(/profile first/);
  });
  it("records a version with the source it was given, and reports a failed write", async () => {
    await generateAvatar("t1");
    await saveAvatarNotes("t1", "polished words", "polish");
    expect(world.tables.field_versions[0]).toMatchObject({ field_key: "avatar.notes", value: "polished words", source: "polish" });
    world.failOn["audience_avatars.update"] = "x";
    expect(await saveAvatarNotes("t1", "more")).toMatchObject({ ok: false, code: "SAVE_FAILED" });
  });
  it("refuses a free member and another member's talk", async () => {
    await generateAvatar("t1");
    expect(await saveAvatarNotes("t2", "x")).toMatchObject({ ok: false, code: "NOT_FOUND" });
    world.access = false;
    expect(await saveAvatarNotes("t1", "x")).toMatchObject({ ok: false, code: "PLAN_REQUIRED" });
    expect(await resetAvatar("t1")).toMatchObject({ ok: false, code: "PLAN_REQUIRED" });
  });
  it("puts the system version back", async () => {
    await generateAvatar("t1");
    world.tables.audience_avatars[0].profile = { organizer: { looks_for: ["edited"], rejects: [] } };
    expect((await resetAvatar("t1")).ok).toBe(true);
    expect(world.tables.audience_avatars[0].profile.organizer.looks_for).toEqual(["A clear idea"]);
  });
  it("says the profile is needed when there is none to put back", async () => {
    expect(await resetAvatar("t1")).toMatchObject({ ok: false, code: "NO_PROFILE" });
  });
});
