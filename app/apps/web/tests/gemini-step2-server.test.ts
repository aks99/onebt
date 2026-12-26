import React from "react";
import { beforeEach, describe, expect, it, vi } from "vitest";

// Step 2 audit. G-1: a failed read shows a reload error, never an empty editor or list. G-3: a one-sheet export whose
// data could not be read answers 503. G-4: the locked idea never pushes a full but allowed text over the input limit.

type Row = Record<string, any>;
const world = vi.hoisted(() => ({ rows: {} as Record<string, any>, fail: "", reads: [] as { table: string; filters: Record<string, unknown> }[], run: vi.fn() }));
vi.mock("next/navigation", () => ({ redirect: (url: string) => { throw new Error(`REDIRECT ${url}`); }, useRouter: () => ({}) }));
vi.mock("@/lib/talks", () => ({ currentTalk: async () => ({ id: "t1", title: "My talk" }) }));
vi.mock("@/lib/feature-flags", () => ({ requireFlag: async () => undefined }));
vi.mock("@/lib/phase2-gate", () => ({ phase2Gate: async () => ({ ok: true }), phase2MasterFlag: () => "phase2b" }));
vi.mock("@/lib/ai/server", () => ({ runActionForUser: world.run, replacingAttempt: (x: string) => x, generationId: () => "gen" }));
vi.mock("@/lib/ai/deps", () => ({ realAiDeps: () => ({}) }));
vi.mock("@/lib/supabase/admin", () => ({ supabaseAdmin: () => ({}) }));
vi.mock("@/lib/supabase/server", () => {
  const from = (table: string) => {
    const read = { table, filters: {} as Record<string, unknown> };
    world.reads.push(read);
    let max = Infinity; let sort: { key: string; ascending: boolean } | null = null;
    const result = (one: boolean) => {
      if (world.fail === table) return { data: null, error: { message: "Connection lost" } };
      let data = world.rows[table] ?? (one ? null : []);
      if (Array.isArray(data)) {
        if (sort) { const { key, ascending } = sort; data = [...data].sort((a: Row, b: Row) => (ascending ? 1 : -1) * ((a[key] ?? 0) - (b[key] ?? 0))); }
        data = data.slice(0, max);
      }
      return { data, error: null };
    };
    const q: any = {
      select: () => q, limit: (n: number) => { max = n; return q; },
      order: (key: string, o?: { ascending?: boolean }) => { if (key === "year") sort = { key, ascending: o?.ascending !== false }; return q; },
      eq: (key: string, value: unknown) => { read.filters[key] = value; return q; },
      maybeSingle: async () => result(true),
      then: (a: any, b: any) => Promise.resolve(result(false)).then(a, b),
    };
    return q;
  };
  return { currentUser: async () => ({ id: "u1", email: "maya@example.org" }), supabaseServer: async () => ({ from, rpc: async () => ({ data: false, error: null }) }) };
});

import ClipsPage from "@/app/(app)/amplify/clips/page";
import PressKitPage from "@/app/(app)/amplify/press-kit/page";
import PitchesPage from "@/app/(app)/amplify/pitches/page";
import StatsPage from "@/app/(app)/amplify/stats/page";
import SlidesPage from "@/app/(app)/write/slides/page";
import StoriesPage from "@/app/(app)/write/stories/page";
import InterviewPrepPage from "@/app/(app)/find/interview-prep/page";
import ResearchPage from "@/app/(app)/find/research/page";
import { ErrorNote } from "@/components/ui/ErrorNote";
import { GET as exportOneSheet } from "@/app/api/export/one-sheet/[talkId]/route";
import { POST as aiPost } from "@/app/api/ai/[action]/route";
import { inputSizeError } from "@/lib/ai/runAiAction";
import { LOCKED_IDEA_CONTEXT_MAX, STORY_LIMITS, lockedIdeaContext } from "@/lib/phase2b/limits";
import { actionSpec } from "@onebigtalk/prompts";

const STAMP = "2026-12-25T09:00:00.123456+00:00";
beforeEach(() => { vi.stubGlobal("React", React); world.rows = {}; world.fail = ""; world.reads = []; world.run.mockReset(); });

describe("G-1 a failed read is not an empty page", () => {
  const cases: [string, string, () => Promise<any>][] = [
    ["clips", "clip_plans", ClipsPage], ["quotes", "quote_kits", ClipsPage], ["press kit", "press_kits", PressKitPage], ["article pitches", "pitch_articles", PitchesPage],
    ["slides checklist", "slides_checklists", SlidesPage], ["stories", "story_bank", StoriesPage], ["practice log", "interview_preps", InterviewPrepPage],
    ["research cards", "organizer_research", ResearchPage], ["stats", "talk_stats", StatsPage], ["outcomes", "outcomes", StatsPage],
  ];
  it.each(cases)("%s: the reload error replaces the screen, and no row still opens it", async (_name, table, page) => {
    world.fail = table;
    const failed = await page();
    expect(failed.type).toBe(ErrorNote);
    expect(failed.props.children).toMatch(/^Could not load your .+\. Reload the page and try again\.$/);
    world.fail = "";
    expect((await page()).type).not.toBe(ErrorNote);
    // talk_stats has no user_id: it belongs to the talk, which is the member's own.
    if (table !== "talk_stats") for (const read of world.reads.filter((r) => r.table === table)) expect(read.filters).toMatchObject({ talk_id: "t1", user_id: "u1" });
  });

  it("a saved row passes its stamp to the editor, and no row passes null", async () => {
    const stamps = async () => [(await ClipsPage()).props.kitUpdatedAt, (await PressKitPage()).props.updatedAt, (await PitchesPage()).props.updatedAt, (await SlidesPage()).props.children[1].props.updatedAt];
    expect(await stamps()).toEqual([null, null, null, null]);
    for (const t of ["quote_kits", "press_kits", "pitch_articles", "slides_checklists"]) world.rows[t] = { updated_at: STAMP };
    world.rows.clip_plans = { id: "p1", revision: 3, clips: [] };
    expect(await stamps()).toEqual([STAMP, STAMP, STAMP, STAMP]);
    expect((await ClipsPage()).props.initialPlan).toEqual({ id: "p1", revision: 3 });
  });
});

describe("G-3 the one-sheet export", () => {
  const get = (format = "md") => exportOneSheet(new Request(`https://example.org/api/export/one-sheet/t1?format=${format}`), { params: Promise.resolve({ talkId: "t1" }) });
  beforeEach(() => {
    world.rows = { talks: { id: "t1", title: "The stop rule", idea_id: "i1" }, ideas: { title_working: "Stop", throughline: "Anyone may stop the room." },
      speaker_one_sheets: { content: { speaker_name: "Maya Okafor" } }, prior_stages: Array.from({ length: 10 }, (_, i) => ({ organization: `Club ${i}`, topic: "Shifts", year: 2010 + i, city: "Lagos" })) };
  });
  it.each(["speaker_one_sheets", "talks", "prior_stages", "ideas"])("a failed read of %s answers 503 in both formats, never a blank file", async (table) => {
    world.fail = table;
    for (const format of ["md", "pdf"]) {
      const res = await get(format);
      expect(res.status).toBe(503);
      expect(res.headers.get("content-disposition")).toBeNull();
      expect(res.headers.get("cache-control")).toBe("no-store");
    }
  });
  it("prior stages are filled in as the builder shows them: newest first, eight at most", async () => {
    const res = await get();
    expect(res.status).toBe(200);
    const lines = (await res.text()).split("\n").filter((l) => l.startsWith("- Club"));
    expect(lines).toHaveLength(8);
    expect(lines[0]).toBe("- Club 9, Shifts, 2019, Lagos");
    expect(lines[7]).toBe("- Club 2, Shifts, 2012, Lagos");
  });
  it("the saved list wins, a PDF still downloads, and an unknown talk or format is refused", async () => {
    world.rows.speaker_one_sheets = { content: { prior_stages: ["Mine"] } };
    const text = await (await get()).text();
    expect(text).toContain("- Mine"); expect(text).not.toContain("Club");
    const pdf = await get("pdf");
    expect(pdf.headers.get("content-type")).toBe("application/pdf");
    expect(new TextDecoder().decode((await pdf.arrayBuffer()).slice(0, 5))).toBe("%PDF-");
    expect((await get("doc")).status).toBe(400);
    world.rows.talks = null;
    expect((await get()).status).toBe(404);
  });
});

describe("G-4 the locked idea sent as context", () => {
  it("full notes with the longest locked idea stay within what story_extract accepts", async () => {
    world.rows.talks = { id: "t1" };
    world.run.mockResolvedValue({ ok: true, result: { output: { stories: [] }, flags: [], linterRan: true } });
    const vars = { locked_idea: "i".repeat(4100), prompt_key: "turning_point", raw_notes: "n".repeat(STORY_LIMITS.raw_notes.max) };
    expect(inputSizeError(vars, actionSpec("story_extract"))?.code).toBe("INPUT_TOO_LARGE");
    const res = await aiPost(new Request("https://example.org/api/ai/story_extract", { method: "POST", body: JSON.stringify({ talkId: "t1", vars }) }), { params: Promise.resolve({ action: "story_extract" }) });
    expect(res.status).toBe(200);
    const sent = world.run.mock.calls[0][1].vars;
    expect(sent).toEqual({ ...vars, locked_idea: "i".repeat(LOCKED_IDEA_CONTEXT_MAX) });
    expect(inputSizeError(sent, actionSpec("story_extract"))).toBeNull();
  });
  it("a short idea is sent as it is, and a cut never leaves half a character", () => {
    expect(lockedIdeaContext("Anyone may stop the room.")).toBe("Anyone may stop the room.");
    expect(lockedIdeaContext(`${"i".repeat(LOCKED_IDEA_CONTEXT_MAX - 1)}😀`)).toBe("i".repeat(LOCKED_IDEA_CONTEXT_MAX - 1));
  });
});
