// @vitest-environment jsdom
import React from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { cleanup, render } from "@testing-library/react";

// The sample data a no-login visitor sees on the new screens: every row must be what the screens parse, the numbers
// in workspace_facts must be the tables' own, and each page must open for the paid role and show the plans to the free one.

const request = vi.hoisted(() => ({ headers: {} as Record<string, string> }));
vi.mock("next/headers", () => ({
  headers: async () => new Headers(request.headers),
  cookies: async () => ({ getAll: () => [], get: () => undefined, set: vi.fn(), delete: vi.fn() }),
}));
vi.mock("next/navigation", () => ({
  redirect: (to: string) => { throw new Error(`REDIRECT ${to}`); },
  notFound: () => { throw new Error("NOT_FOUND"); },
  useRouter: () => ({ refresh: vi.fn(), push: vi.fn() }),
  usePathname: () => "/",
}));
vi.mock("next/cache", () => ({ revalidatePath: vi.fn() }));
vi.mock("next/link", async () => (await import("./helpers/tour-mocks")).createNextLinkMock());
// The screens call these when pressed; nothing here presses anything.
vi.mock("@/app/(app)/find/avatar/actions", () => ({ generateAvatar: vi.fn(), resetAvatar: vi.fn(), saveAvatarNotes: vi.fn() }));
vi.mock("@/app/(app)/find/promise/actions", () => ({ saveSentence: vi.fn(), suggestSentence: vi.fn() }));
vi.mock("@/app/(app)/find/idea-lab/actions", () => ({ updateIdeaField: vi.fn() }));
vi.mock("@/app/(app)/find/pitch/actions", () => ({ updatePackField: vi.fn() }));
vi.mock("@/app/(app)/journey/plan/actions", () => ({ startPlan: vi.fn(), tailorPlan: vi.fn(), toggleAction: vi.fn(), saveWhereStart: vi.fn(), savePitchCheck: vi.fn(), resetPitchCheck: vi.fn() }));
vi.mock("@/app/(app)/journey/scorecard/actions", () => ({ runScorecard: vi.fn() }));
vi.mock("@/app/(app)/journey/visibility/actions", () => ({ reviewVisibility: vi.fn(), runVisibilityChecks: vi.fn(), saveSelfAudit: vi.fn(), saveVisibilityLinks: vi.fn() }));
vi.mock("@/app/(app)/journey/whats-new/actions", () => ({ addUpdate: vi.fn(), archiveUpdate: vi.fn(), editUpdate: vi.fn(), saveDraftToBank: vi.fn(), turnIntoStory: vi.fn() }));
vi.mock("@/app/(app)/write/stories/actions", () => ({ draftStoryFromNotes: vi.fn(), saveCoreStory: vi.fn() }));
vi.mock("@/app/(app)/write/actions", () => ({}));
vi.mock("@/lib/workspace/field-actions", () => ({ polishField: vi.fn(), listVersions: vi.fn(async () => ({ ok: true, data: [] })), restoreVersion: vi.fn(), skipStep: vi.fn() }));

import { PREVIEW_HEADER, PREVIEW_ROLES, type PreviewRole } from "@/lib/preview/gate";
import { PREVIEW_IDS, previewDataset, previewProfile } from "@/lib/preview/data";
import { previewClient } from "@/lib/preview/client";
import { currentTalk } from "@/lib/talks";
import { parseFacts, loadWorkspaceView } from "@/lib/workspace/load";
import { parseSavedScorecard } from "@/lib/workspace/scorecard";
import { readReview, toSnapshot } from "@/lib/workspace/visibility";
import { countDone, countTotal, parseWeeks } from "@/lib/workspace/plan";
import { avatarEdited, avatarStale, parseAvatarProfile } from "@/lib/workspace/avatar";
import { coreCount } from "@/lib/workspace/stories";
import { STEPS } from "@/lib/workspace/steps";
import type { SentenceKey } from "@/lib/workspace/types";

const NOW = new Date("2026-12-24T12:00:00Z");
const NEW_TABLES = ["talk_sentences", "audience_avatars", "story_bank", "whats_new_items", "readiness_scorecards", "visibility_checks", "stage_plans", "workspace_checklists", "field_versions", "workspace_step_marks"];
type Row = Record<string, unknown>;
const rows = (role: PreviewRole, table: string) => previewDataset(role, NOW).tables[table] as Row[];
const MEMBERS = ["paid", "admin"] as const;
const as = (role: PreviewRole) => { request.headers = { [PREVIEW_HEADER]: role }; };

beforeEach(() => { vi.stubGlobal("React", React); vi.stubEnv("ENABLE_DEV_PREVIEW", "1"); vi.stubEnv("VERCEL_ENV", "preview"); request.headers = {}; });
afterEach(() => { cleanup(); vi.unstubAllGlobals(); vi.unstubAllEnvs(); });

describe("the sample rows of migration 0041", () => {
  it.each(MEMBERS)("%s: every table has rows the screens accept", (role) => {
    const p = previewProfile(role);
    for (const t of NEW_TABLES.filter((t) => t !== "workspace_step_marks")) {
      expect(rows(role, t).length, t).toBeGreaterThan(0);
      for (const r of rows(role, t)) expect(r.talk_id, t).toBe(p.talkId);
    }
    expect(rows(role, "workspace_step_marks")).toEqual([]);
  });

  it.each(MEMBERS)("%s: two scorecard runs of eight points, newest first, one by our system and one basic", (role) => {
    const list = rows(role, "readiness_scorecards");
    expect(list).toHaveLength(2);
    const parsed = list.map((r) => parseSavedScorecard(r));
    for (const s of parsed) { expect(s).not.toBeNull(); expect(s!.dimensions).toHaveLength(8); expect(s!.dimensions.every((d) => d.checks.length === 3)).toBe(true); }
    expect(parsed.map((s) => s!.method)).toEqual(["system", "rules"]);
    expect(String(list[0].created_at) > String(list[1].created_at)).toBe(true);
    expect(parsed[0]!.topFixes.length).toBeGreaterThan(0);
    // The basic run scores from rules alone, so every point is a multiple of a third; the lowest point is named in the row.
    for (const r of list) {
      const lowest = Math.min(...(r.dimensions as { score: number }[]).map((d) => d.score));
      expect((r.dimensions as { key: string; score: number }[]).find((d) => d.key === r.lowest_dimension)!.score).toBe(lowest);
    }
  });

  it.each(MEMBERS)("%s: the visibility row reads back as the same score, pillars, review and history", (role) => {
    const row = rows(role, "visibility_checks")[0];
    const snap = toSnapshot(row);
    expect(snap.score).toBe(row.score);
    expect(snap.score).toBeGreaterThan(0);
    expect(snap.automated!.checks.length).toBe(10);
    expect(Object.keys(snap.selfAudit)).toHaveLength(9);
    expect(snap.history.length).toBeGreaterThanOrEqual(2);
    expect(snap.history.at(-1)!.score).toBe(snap.score);
    expect(readReview(row.review)).not.toBeNull();
    expect(snap.pillars.proof.total + snap.pillars.search.total + snap.pillars.positioning.total + snap.pillars.footprint.total).toBe(snap.score);
  });

  it.each(MEMBERS)("%s: the plan has four weeks of twelve actions, some ticked, counts matching the rows", (role) => {
    const plan = rows(role, "stage_plans");
    expect(plan).toHaveLength(1);
    expect(plan.filter((r) => r.status === "active")).toHaveLength(1);
    const weeks = parseWeeks(plan[0].weeks);
    expect(weeks).toHaveLength(4);
    expect(countTotal(weeks)).toBe(12);
    expect(plan[0].actions_total).toBe(12);
    expect(countDone(weeks)).toBe(plan[0].actions_done);
    expect(countDone(weeks)).toBeGreaterThan(0);
    expect(plan[0].scorecard_id).toBe(rows(role, "readiness_scorecards")[0].id);
    expect(String(plan[0].starts_on) <= NOW.toISOString().slice(0, 10)).toBe(true);
    expect(Object.keys(rows(role, "workspace_checklists")[0].ticks as object).length).toBeGreaterThan(0);
  });

  it.each(MEMBERS)("%s: the audience profile is full and is not stale against the locked idea", (role) => {
    const avatar = rows(role, "audience_avatars")[0];
    const profile = parseAvatarProfile(avatar.profile)!;
    expect(profile).not.toBeNull();
    expect(profile.organizer.looks_for.length).toBeGreaterThan(0);
    expect(profile.organizer.rejects.length).toBeGreaterThan(0);
    expect(profile.audience.who).not.toBe("");
    expect(profile.myths.length).toBeGreaterThan(0);
    expect(profile.pitch_angles).toHaveLength(3);
    const locked = rows(role, "ideas").find((i) => i.status === "locked")!;
    expect(avatar.idea_id).toBe(locked.id);
    expect(avatarStale(avatar as never, { id: String(locked.id), revision: locked.revision as number })).toBe(false);
    expect(avatarEdited(avatar)).toBe(false);
  });

  it.each(MEMBERS)("%s: sentences are complete exactly when the rules say so; the thesis is half filled", (role) => {
    const by = Object.fromEntries(rows(role, "talk_sentences").map((r) => [r.key, r])) as Record<SentenceKey, Row>;
    for (const k of ["promise", "divergent", "party", "hook", "bio"] as const) { expect(by[k].complete, k).toBe(true); expect(String(by[k].sentence)).not.toContain("["); }
    expect(by.thesis.complete).toBe(false);
    expect(String(by.thesis.sentence)).toContain("[");
    expect(new Set(rows(role, "talk_sentences").map((r) => r.source))).toEqual(new Set(["member", "system", "polish"]));
  });

  it.each(MEMBERS)("%s: four of seven core stories are written; What's new has one of each state, the saved one linked to a story", (role) => {
    const stories = rows(role, "story_bank") as { id: string; story_type: string | null; origin: string; themes: string[] }[];
    expect(coreCount(stories)).toBe(4);
    expect(stories.every((s) => Array.isArray(s.themes) && s.themes.length <= 5 && "origin" in s && "story_type" in s)).toBe(true);
    const items = rows(role, "whats_new_items") as { status: string; draft: unknown; story_id: string | null }[];
    expect(items.map((i) => i.status).sort()).toEqual(["drafted", "new", "saved"]);
    expect(items.find((i) => i.status === "drafted")!.draft).toBeTruthy();
    expect(stories.some((s) => s.id === items.find((i) => i.status === "saved")!.story_id)).toBe(true);
  });

  it.each(MEMBERS)("%s: earlier versions exist for a pitch box and a sentence, in all three sources", (role) => {
    const versions = rows(role, "field_versions") as { field_key: string; source: string }[];
    for (const key of ["pitch.one_sentence", "sentence.promise"]) expect(new Set(versions.filter((v) => v.field_key === key).map((v) => v.source))).toEqual(new Set(["system", "member", "polish"]));
  });

  it("trial: a free member has none of it", () => {
    for (const t of NEW_TABLES) expect(rows("trial", t), t).toEqual([]);
  });

  it("no date is fixed: the same data a year later moves with the day", () => {
    const later = new Date("2027-12-24T12:00:00Z");
    const a = previewDataset("paid", NOW), b = previewDataset("paid", later);
    expect(b.tables.stage_plans[0].starts_on).not.toBe(a.tables.stage_plans[0].starts_on);
    expect(String(b.tables.readiness_scorecards[0].created_at).startsWith("2027-12")).toBe(true);
    expect(String(b.tables.visibility_checks[0].checked_at).startsWith("2027-12")).toBe(true);
    expect(b.tables.whats_new_items.every((i) => String(i.happened_on).startsWith("2027-12"))).toBe(true);
  });
});

describe("workspace_facts", () => {
  it.each(MEMBERS)("%s: parseFacts accepts it and its numbers are the tables'", async (role) => {
    const p = previewProfile(role);
    const sb = previewClient(role, previewDataset(role, NOW));
    const { data, error } = await sb.rpc("workspace_facts", { p_talk: p.talkId });
    expect(error).toBeNull();
    const facts = parseFacts(data)!;
    expect(facts).not.toBeNull();
    const scorecards = rows(role, "readiness_scorecards"), plan = rows(role, "stage_plans")[0];
    expect(facts.scorecards).toBe(scorecards.length);
    expect(facts.latestScorecard).toMatchObject({ id: scorecards[0].id, overall: scorecards[0].overall, lowest: scorecards[0].lowest_dimension });
    expect(facts.visibilityScore).toBe(rows(role, "visibility_checks")[0].score);
    expect(facts.plan).toEqual({ id: plan.id, done: plan.actions_done, total: plan.actions_total, status: "active" });
    expect(facts.whatsNewOpen).toBe(rows(role, "whats_new_items").filter((i) => i.status === "new").length);
    expect(facts.coreStoryTypes).toHaveLength(coreCount(rows(role, "story_bank") as never));
    expect(facts.sentences).toEqual({ promise: true, divergent: true, party: true, hook: true, bio: true });
    expect(facts.avatar).toBe(true);
    expect(facts.pitchPack).toBe(rows(role, "pitch_packs").length > 0);
    expect(facts.skipped).toEqual([]);
  });

  it("is null for a talk that is not the member's own", async () => {
    for (const role of PREVIEW_ROLES) {
      const sb = previewClient(role, previewDataset(role, NOW));
      for (const other of [PREVIEW_IDS.talks.trial, PREVIEW_IDS.talks.paid, PREVIEW_IDS.talks.admin, "nope"].filter((t) => t !== previewProfile(role).talkId)) {
        expect((await sb.rpc("workspace_facts", { p_talk: other })).data).toBeNull();
      }
    }
  });

  it("trial: a valid answer with nothing in it, so the shell shows for a free member", async () => {
    const sb = previewClient("trial", previewDataset("trial", NOW));
    const facts = parseFacts((await sb.rpc("workspace_facts", { p_talk: previewProfile("trial").talkId })).data)!;
    expect(facts).toEqual({ sentences: {}, coreStoryTypes: [], avatar: false, pitchPack: false, scorecards: 0, latestScorecard: null, visibilityScore: null, plan: null, whatsNewOpen: 0, skipped: [] });
  });

  it.each(MEMBERS)("%s: the progress view has sixteen steps, some done", async (role) => {
    as(role);
    const p = previewProfile(role);
    const talk = (await currentTalk(p.userId))!;
    const flags = (previewDataset(role).tables.feature_flags as { key: string }[]).map((f) => f.key);
    expect(flags).toContain("workspace_v2");
    const view = (await loadWorkspaceView(p.userId, talk, flags, "Priya", true))!;
    expect(view).not.toBeNull();
    expect(view.total).toBe(16);
    expect(STEPS.filter((s) => s.counted)).toHaveLength(16);
    expect(view.stages.flatMap((s) => s.steps).filter((s) => s.state === "done").length).toBeGreaterThan(0);
    expect(view.done).toBeGreaterThan(0);
    expect(view.done).toBeLessThan(16);
  });

  it("the brand tools are open for the paid and admin previews and closed for the trial one, as the database would answer", async () => {
    for (const role of PREVIEW_ROLES) {
      const sb = previewClient(role, previewDataset(role, NOW));
      expect((await sb.rpc("has_paid_member_access", { p_user: previewProfile(role).userId })).data, role).toBe(role !== "trial");
      // The preview's answer leaves out the pause and the access extension. A sample member who gets one needs it added there.
      const [m] = previewDataset(role, NOW).tables.memberships;
      expect(m, role).toMatchObject({ paused_until: null, extension_active: false });
    }
  });

  it("trial: the view also builds, for the shell of a free member", async () => {
    as("trial");
    const p = previewProfile("trial");
    const talk = (await currentTalk(p.userId))!;
    const flags = (previewDataset("trial").tables.feature_flags as { key: string }[]).map((f) => f.key);
    const view = await loadWorkspaceView(p.userId, talk, flags, "Sam", false);
    expect(view).not.toBeNull();
    expect(view!.total).toBe(16);
  });
});

describe("the stand-in answers the queries the new code makes", () => {
  const sb = () => previewClient("paid", previewDataset("paid", NOW));
  const talk = previewProfile("paid").talkId;

  it("count and head, in, not, order by two columns and maybeSingle", async () => {
    const c = await sb().from("whats_new_items").select("id", { count: "exact", head: true }).eq("talk_id", talk).neq("status", "archived");
    expect(c).toMatchObject({ data: null, count: 3, error: null });
    const core = (await sb().from("story_bank").select("story_type, title").eq("talk_id", talk).not("story_type", "is", null)).data as unknown[];
    expect(core).toHaveLength(5);
    const some = (await sb().from("story_bank").select("story_type").in("story_type", ["origin", "proof"])).data as unknown[];
    expect(some).toHaveLength(2);
    const v = (await sb().from("field_versions").select("id, value").eq("talk_id", talk).eq("field_key", "pitch.one_sentence").order("created_at", { ascending: false }).order("id", { ascending: false }).limit(20)).data as { value: string }[];
    expect(v).toHaveLength(3);
    expect(v[0].value).toBe("Relationships are decided in the ninety seconds after the argument, not by the argument.");
    const plan = await sb().from("stage_plans").select("id").eq("talk_id", talk).eq("status", "active").limit(1).maybeSingle();
    expect((plan.data as { id: string }).id).toBe(PREVIEW_IDS.stagePlan);
    expect((await sb().from("audience_avatars").select("notes").eq("talk_id", talk).maybeSingle()).data).toMatchObject({ idea_id: PREVIEW_IDS.ideas[0] });
  });

  it("a write reports success and changes nothing; select after a write returns the rows", async () => {
    const client = sb();
    const upd = await client.from("whats_new_items").update({ status: "archived" }).eq("id", PREVIEW_IDS.whatsNew[0]).eq("talk_id", talk).select("id, status");
    expect(upd.error).toBeNull();
    expect(upd.data).toMatchObject([{ id: PREVIEW_IDS.whatsNew[0], status: "archived" }]);
    const ins = await client.from("story_bank").insert({ title: "x", talk_id: talk }).select("id");
    expect((ins.data as unknown[]).length).toBe(1);
    const up = await client.from("talk_sentences").upsert({ talk_id: talk, key: "hook", sentence: "x" }, { onConflict: "talk_id,key" }).select("key");
    expect((up.data as unknown[]).length).toBe(1);
    const again = (await client.from("whats_new_items").select("status").eq("id", PREVIEW_IDS.whatsNew[0])).data as { status: string }[];
    expect(again[0].status).toBe("new");
  });
});

// The six pages. A paid member opens each; a free member meets the members-only page with the way to the plans.
const PAGES: [string, string, () => Promise<{ default: () => Promise<React.ReactElement> }>][] = [
  ["Speaker Promise", "/find/promise", () => import("@/app/(app)/find/promise/page")],
  ["Organizer and audience", "/find/avatar", () => import("@/app/(app)/find/avatar/page")],
  ["What's new", "/journey/whats-new", () => import("@/app/(app)/journey/whats-new/page")],
  ["Readiness Scorecard", "/journey/scorecard", () => import("@/app/(app)/journey/scorecard/page")],
  ["Visibility Score", "/journey/visibility", () => import("@/app/(app)/journey/visibility/page")],
  ["30-Day Stage Plan", "/journey/plan", () => import("@/app/(app)/journey/plan/page")],
];

describe.each(PAGES)("%s page", (h1, _path, load) => {
  for (const role of MEMBERS) {
    it(`opens for ${role}: its h1 and no error note`, async () => {
      as(role);
      const Page = (await load()).default;
      const { container } = render(await Page());
      expect(Array.from(container.querySelectorAll("h1")).map((h) => h.textContent)).toEqual([h1]);
      expect(container.querySelector('[role="alert"]')).toBeNull();
      expect(container.textContent).not.toMatch(/could not be|could not load|We could not/);
      expect(container.querySelector("[data-members-only]")).toBeNull();
    });
  }
  it("shows the plans link to the free member", async () => {
    as("trial");
    const Page = (await load()).default;
    const { container } = render(await Page());
    expect(Array.from(container.querySelectorAll("h1")).map((h) => h.textContent)).toEqual([h1]);
    expect(container.querySelector("[data-members-only]")).not.toBeNull();
    expect(Array.from(container.querySelectorAll("a")).some((a) => a.getAttribute("href") === "/pricing")).toBe(true);
    expect(container.querySelector('[role="alert"]')).toBeNull();
  });
});

describe("the Story Bank page", () => {
  it("paid: the core section shows four of seven", async () => {
    as("paid");
    const Page = (await import("@/app/(app)/write/stories/page")).default;
    const { container } = render(await Page());
    expect(container.querySelector('[role="alert"]')).toBeNull();
    expect(container.textContent).toMatch(/4 of 7/);
  });
  it("trial: the plans link, no core stories", async () => {
    as("trial");
    const Page = (await import("@/app/(app)/write/stories/page")).default;
    const { container } = render(await Page());
    expect(Array.from(container.querySelectorAll("a")).some((a) => a.getAttribute("href") === "/pricing")).toBe(true);
  });
});
