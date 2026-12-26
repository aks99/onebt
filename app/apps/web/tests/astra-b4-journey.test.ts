import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { signOut } from "@/app/(auth)/login/actions";
import { saveRun } from "@/app/(app)/deliver/actions";
import { GET as calendarFeed } from "@/app/api/calendar/[token]/route";
import { GET as pipelineCsv } from "@/app/api/export/pipeline.csv/route";
import { briefReady, computeJourney, nextBestAction, type JourneyInput } from "@/lib/journey/recommender";
import { fitToTime, loadJourneyInput, type Talk } from "@/lib/talks";

// Batch 4, stream 4B (Deliver, Today, auth, exports): ASTRA-2 (saved runs), 32, 36, 37, 38, 39.

const mocks = vi.hoisted(() => ({ from: vi.fn(), rpc: vi.fn(), adminRpc: vi.fn(), signOut: vi.fn(), getSession: vi.fn(), redirect: vi.fn() }));
vi.mock("next/cache", () => ({ revalidatePath: vi.fn() }));
vi.mock("next/navigation", () => ({ redirect: mocks.redirect }));
vi.mock("@/lib/analytics/server", () => ({ trackLater: vi.fn() }));
vi.mock("@/lib/ai/server", () => ({ runActionForUser: vi.fn() }));
vi.mock("@/lib/supabase/server", () => ({
  currentUser: async () => ({ id: "member", email: "member@example.com" }),
  supabaseServer: async () => ({ from: mocks.from, rpc: mocks.rpc, auth: { signOut: mocks.signOut, getSession: mocks.getSession } }),
}));
vi.mock("@/lib/supabase/admin", () => ({ supabaseAdmin: () => ({ rpc: mocks.adminRpc }) }));

type Result = { data?: unknown; error?: { message: string } | null; count?: number | null };
function table(result: Result = {}) {
  const value = { data: result.data ?? null, error: result.error ?? null, count: result.count ?? null };
  const t: Record<string, any> = {};
  for (const method of ["select", "eq", "neq", "gte", "is", "in", "order", "limit"]) t[method] = vi.fn(() => t);
  t.maybeSingle = vi.fn(async () => value);
  t.then = (done: (v: typeof value) => unknown) => Promise.resolve(value).then(done);
  return t;
}
const read = (file: string) => readFileSync(resolve(process.cwd(), file), "utf8");

beforeEach(() => vi.resetAllMocks());

const base: JourneyInput = {
  path: "apply", stage: "write", ideaCount: 0, ideaLocked: true, dossierChars: 900, trackedEvents: 0, applications: [], priorStages: 0,
  briefChars: 0, briefSaved: false, outlineFinal: false, scriptLocked: false, fitToTime: null, beatsMastered: 0, beatsTotal: 0, eventDate: null, published: false,
  launchSteps: 0, weekCompleted: 0, weekTarget: 3, weekPaused: false, now: new Date("2026-12-24T12:00:00Z"),
};

describe("ASTRA-32 practice readiness is about the script that is locked now", () => {
  const slot = 10 * 60;
  it("a run counts only when it timed the locked version", () => {
    expect(fitToTime([{ duration_s: 500, script_version_id: "locked" }], "locked", slot)).toBe(true);
    expect(fitToTime([{ duration_s: 700, script_version_id: "locked" }], "locked", slot)).toBe(false);
    // Timed from notes before any script was locked, or on a version that was replaced: not a run of this script.
    expect(fitToTime([{ duration_s: 500, script_version_id: null }], "locked", slot)).toBeNull();
    expect(fitToTime([{ duration_s: 500, script_version_id: "earlier" }], "locked", slot)).toBeNull();
    expect(fitToTime([{ duration_s: 500, script_version_id: null }], null, slot)).toBeNull();
    // The newest run of the locked version decides, whatever older or unrelated runs say.
    expect(fitToTime([{ duration_s: 400, script_version_id: "earlier" }, { duration_s: 700, script_version_id: "locked" }, { duration_s: 500, script_version_id: "locked" }], "locked", slot)).toBe(false);
  });

  const talk: Talk = { id: "talk", user_id: "member", title: "Talk", path: "apply", stage: "rehearse", idea_id: null, slot_minutes: 10, target_wpm: 150, measured_wpm: null, event_id: null, event_date: null, publication: "not_delivered", published_url: null, archived_at: null, created_at: "2026-01-01" };
  function journeyTables(runs: unknown[], script: unknown, brief: unknown = { char_count: 900, is_draft: false }) {
    const timed = table({ data: runs });
    const briefs = table({ data: brief });
    mocks.from.mockImplementation((name: string) => name === "timed_runs" ? timed : name === "scripts" ? table({ data: script }) : name === "idea_briefs" ? briefs
      : name === "prior_stages" ? table({ count: 0 }) : name === "outline_versions" ? table({ data: { id: "final" } }) : table({ data: name === "ideas" || name === "target_list" || name === "applications" ? [] : null }));
    mocks.rpc.mockReturnValue(table({ data: { mastered: 0, total: 0, due: 0 } }));
    return { timed, briefs };
  }

  it("a run made before the script was locked leaves the locked script untimed, and Today asks for a timed run", async () => {
    const { timed } = journeyTables([{ duration_s: 300, script_version_id: null }, { duration_s: 280, script_version_id: "earlier" }], { locked_version_id: "locked" });
    const input = await loadJourneyInput("member", talk);
    expect(timed.select).toHaveBeenCalledWith("duration_s, script_version_id");
    expect(input).toMatchObject({ scriptLocked: true, fitToTime: null });
    expect(nextBestAction({ ...input, ideaLocked: true, applications: [{ status: "accepted", eventName: "TEDxPune" }] })).toMatchObject({ title: "Do a timed run", reason: "because your script is locked and you have not timed it yet" });
  });

  it("once the locked version is timed under the slot it fits, and an earlier fit is dropped when another version is locked", async () => {
    journeyTables([{ duration_s: 540, script_version_id: "locked" }], { locked_version_id: "locked" });
    expect((await loadJourneyInput("member", talk)).fitToTime).toBe(true);
    journeyTables([{ duration_s: 540, script_version_id: "locked" }], { locked_version_id: "relocked" });
    expect((await loadJourneyInput("member", talk)).fitToTime).toBeNull();
    journeyTables([{ duration_s: 540, script_version_id: "locked" }], { locked_version_id: null });
    expect((await loadJourneyInput("member", talk)).fitToTime).toBeNull();
  });

  it("with the slot met and no beat map, the next step is the beat map, never 'every beat is mastered'", () => {
    const ready = { ...base, applications: [{ status: "accepted", eventName: "TEDxPune" }], briefChars: 900, briefSaved: true, outlineFinal: true, scriptLocked: true, fitToTime: true };
    expect(nextBestAction(ready)).toMatchObject({ title: "Build your beat map", href: "/deliver/memorize" });
    expect(nextBestAction(ready).reason).not.toContain("mastered");
    expect(nextBestAction({ ...ready, beatsTotal: 8, beatsMastered: 8 })).toMatchObject({ title: "Keep your talk cold with a short run", reason: "because you fit the slot and every beat is mastered" });
    expect(computeJourney(ready).find((s) => s.stage === "rehearse")).toMatchObject({ state: "in_progress", note: "not started" });
  });
});

describe("ASTRA-38 an acceptance logged by hand counts as an acceptance", () => {
  const accepted = { ...base, applications: [{ status: "accepted", eventName: "TEDxPune (typed by the member)" }] };
  it("apply path, locked idea, manual acceptance, no tracked events: the Idea Brief, not 'find three events'", () => {
    const a = nextBestAction(accepted);
    expect(a).toMatchObject({ title: "Write your Idea Brief", href: "/write/brief" });
    expect(a.reason).toContain("you have been accepted");
    expect(nextBestAction({ ...base })).toMatchObject({ title: "Find three events that fit your idea" });
  });
  it("Discover and Apply are done on the Journey", () => {
    const stages = computeJourney(accepted);
    expect(stages.find((s) => s.stage === "discover")).toMatchObject({ state: "done", note: "accepted" });
    expect(stages.find((s) => s.stage === "apply")).toMatchObject({ state: "done" });
    expect(stages.find((s) => s.stage === "write")).toMatchObject({ state: "in_progress" });
    expect(computeJourney(base).find((s) => s.stage === "discover")).toMatchObject({ state: "in_progress", note: "0 saved" });
  });
});

describe("ASTRA-39 the outline is recommended only once the brief is saved", () => {
  const accepted = { ...base, trackedEvents: 2, applications: [{ status: "accepted", eventName: "TEDxPune" }] };
  it("a 500-character draft is asked to be saved, not sent to the outline", () => {
    expect(briefReady({ briefChars: 500, briefSaved: false })).toBe(false);
    expect(briefReady({ briefChars: 500, briefSaved: true })).toBe(true);
    expect(briefReady({ briefChars: 499, briefSaved: true })).toBe(false);
    for (const input of [{ ...accepted, briefChars: 500 }, { ...base, path: "invited" as const, briefChars: 820 }]) {
      expect(nextBestAction(input)).toEqual({ title: "Save your Idea Brief", minutes: 2, reason: "because the outline is written only from the saved brief", href: "/write/brief" });
    }
    expect(nextBestAction({ ...accepted, briefChars: 500, briefSaved: true })).toMatchObject({ title: "Finalize your outline" });
    expect(nextBestAction({ ...accepted, briefChars: 200 })).toMatchObject({ title: "Write your Idea Brief" });
    expect(computeJourney({ ...accepted, briefChars: 500 }).find((s) => s.stage === "write")?.note).toBe("brief not saved yet");
  });
  it("a brief edited again after the outline is final does not pull the member back", () => {
    expect(nextBestAction({ ...accepted, briefChars: 900, briefSaved: false, outlineFinal: true })).toMatchObject({ title: "Work on your script" });
  });
  it("the saved state is read from the latest brief, the row the Outline Builder reads", async () => {
    const talk: Talk = { id: "talk", user_id: "member", title: null, path: "apply", stage: "write", idea_id: null, slot_minutes: 10, target_wpm: 150, measured_wpm: null, event_id: null, event_date: null, publication: "not_delivered", published_url: null, archived_at: null, created_at: "2026-01-01" };
    const briefs = table({ data: { char_count: 640, is_draft: true } });
    mocks.from.mockImplementation((name: string) => name === "idea_briefs" ? briefs : name === "prior_stages" ? table({ count: 0 }) : table({ data: ["ideas", "target_list", "applications", "timed_runs"].includes(name) ? [] : null }));
    mocks.rpc.mockReturnValue(table({ data: null }));
    expect(await loadJourneyInput("member", talk)).toMatchObject({ briefChars: 640, briefSaved: false });
    expect(briefs.order).toHaveBeenCalledWith("version", { ascending: false });
    expect(read("lib/journey/progress.ts")).toContain("ok: briefReady(s)");
    expect(read("app/(app)/today/page.tsx")).toContain("readinessItems(input)");
  });
});

describe("ASTRA-36 a failed read is not an empty export", () => {
  it("the calendar feed answers 503 without a calendar body, and is not cached", async () => {
    mocks.adminRpc.mockResolvedValue({ data: null, error: { message: "connection reset" } });
    const failed = await calendarFeed(new Request("https://example.com"), { params: Promise.resolve({ token: "tok.ics" }) });
    expect(failed.status).toBe(503);
    expect(failed.headers.get("cache-control")).toBe("no-store");
    expect(failed.headers.get("retry-after")).toBe("300");
    expect(failed.headers.get("content-type")).not.toContain("text/calendar");
    expect(await failed.text()).not.toContain("BEGIN:VCALENDAR");
  });
  it("a calendar that really is empty is a 200 with an empty calendar", async () => {
    mocks.adminRpc.mockResolvedValue({ data: [], error: null });
    const empty = await calendarFeed(new Request("https://example.com"), { params: Promise.resolve({ token: "tok" }) });
    expect(empty.status).toBe(200);
    const body = await empty.text();
    expect(body).toContain("BEGIN:VCALENDAR");
    expect(body).not.toContain("BEGIN:VEVENT");
    mocks.adminRpc.mockResolvedValue({ data: [{ event_id: "e1", event_name: "TEDxPune", deadline: "2027-02-01", city: "Pune", country_code: "IN" }], error: null });
    expect(await (await calendarFeed(new Request("https://example.com"), { params: Promise.resolve({ token: "tok" }) })).text()).toContain("TEDxPune: application deadline");
  });
  it("the applications CSV answers 503 on a failed read and a header-only file for a member with none", async () => {
    mocks.from.mockReturnValue(table({ error: { message: "timeout" } }));
    const failed = await pipelineCsv();
    expect(failed.status).toBe(503);
    expect(failed.headers.get("cache-control")).toBe("no-store");
    expect(failed.headers.get("content-disposition")).toBeNull();
    mocks.from.mockReturnValue(table({ data: [] }));
    const empty = await pipelineCsv();
    expect(empty.status).toBe(200);
    expect((await empty.text()).trim().split("\n")).toHaveLength(1);
  });
});

describe("ASTRA-37 signing out ends this device's session only, and says so only when it did", () => {
  it("asks for the local scope and reports success once no session is left", async () => {
    mocks.signOut.mockResolvedValue({ error: null });
    mocks.getSession.mockResolvedValue({ data: { session: null }, error: null });
    await signOut();
    expect(mocks.signOut).toHaveBeenCalledExactlyOnceWith({ scope: "local" });
    expect(mocks.redirect).toHaveBeenCalledExactlyOnceWith("/login?out=1");
  });
  it.each([
    ["the sign-out is refused", () => mocks.signOut.mockResolvedValue({ error: { message: "network" } })],
    ["the sign-out throws", () => mocks.signOut.mockRejectedValue(new Error("fetch failed"))],
    ["a session is still there afterwards", () => { mocks.signOut.mockResolvedValue({ error: null }); mocks.getSession.mockResolvedValue({ data: { session: { access_token: "t" } }, error: null }); }],
  ])("when %s the page says it could not sign out", async (_why, arrange) => {
    arrange();
    await signOut();
    expect(mocks.redirect).toHaveBeenCalledExactlyOnceWith("/login?out=error");
  });
  it("the login page has the message for a failed sign-out and keeps the success line for a real one", () => {
    const page = read("app/(auth)/login/page.tsx");
    expect(page).toContain("We could not sign you out. Try again.");
    expect(page).toContain('const signOutFailed = sp.out === "error";');
    expect(page).toContain("{sp.out && !signOutFailed && !isSent &&");
  });
});

describe("ASTRA-2 a run the database refuses for an ended plan is explained", () => {
  it("MEMBERSHIP_REQUIRED keeps its code and gets the membership message", async () => {
    mocks.rpc.mockResolvedValue({ data: null, error: { message: "MEMBERSHIP_REQUIRED" } });
    expect(await saveRun("talk", 412, 6, null)).toEqual({ ok: false, code: "MEMBERSHIP_REQUIRED", message: "Saving runs is part of membership." });
    expect(mocks.rpc).toHaveBeenCalledWith("save_timed_run", { p_talk: "talk", p_duration_s: 412, p_beat_reached: 6, p_mode: "timer", p_script_version: null });
    const screen = read("components/deliver/TimerScreen.tsx");
    expect(screen).toContain('gateFor(res.code, res.message, "Saved runs")');
    expect(screen).toContain("{gate && <Gate {...gate}");
  });
});
