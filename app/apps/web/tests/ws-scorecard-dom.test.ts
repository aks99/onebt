// @vitest-environment jsdom
import React from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { act, cleanup, fireEvent, render, screen, within } from "@testing-library/react";

const m = vi.hoisted(() => ({ run: vi.fn(), refresh: vi.fn(), screen: null as any }));
vi.mock("@/app/(app)/journey/scorecard/actions", () => ({ runScorecard: m.run }));
vi.mock("next/navigation", () => ({ useRouter: () => ({ refresh: m.refresh }) }));
vi.mock("@/lib/workspace/access", () => ({ openWorkspaceScreen: async () => m.screen }));

import { ScorecardView } from "@/components/scorecard/ScorecardView";
import ScorecardPage from "@/app/(app)/journey/scorecard/page";
import { dimensionRules, mergeScorecard } from "@/lib/workspace/scorecard";
import { DIMENSIONS, type RuleEvidence } from "@/lib/workspace/types";

const h = React.createElement;
const flush = () => act(async () => { for (let i = 0; i < 8; i++) await Promise.resolve(); });
beforeEach(() => {
  vi.resetAllMocks(); vi.stubGlobal("React", React);
  vi.stubGlobal("fetch", vi.fn(async () => new Response(JSON.stringify({ founding_seats_remaining: null, paused: false }))));
});
afterEach(() => { cleanup(); vi.unstubAllGlobals(); document.body.innerHTML = ""; });

const EMPTY: RuleEvidence = {
  ideaLocked: false, ideaGatePassed: false, beliefChallenged: "", ideaSentence: "", whyYou: "", partySaved: false, promiseComplete: false, coreStories: [], bio: "", priorStages: 0,
  pitchVideoLink: false, shotsTicked: 0, selfReviewAnswers: 0, trackedEvents: 0, savedEventsActionable: 0, avatarSaved: false, pitchPack: false, pitchPackStale: false,
  ideaStatementWords: 0, briefReady: false, accepted: false, scriptLocked: false, fitToTime: null, beatsMastered: 0, beatsTotal: 0,
};
const row = (id: string, created: string, ev: Partial<RuleEvidence> = {}, model = false) => ({
  id, created_at: created,
  ...mergeScorecard(dimensionRules({ ...EMPTY, ...ev }), model ? DIMENSIONS.map((key) => ({ key, level: 2, reason: `Because of ${key} words`, fix: `Do the ${key} thing` })) : null),
});
const view = (latest: unknown, previous: unknown[] = []) => render(h(ScorecardView, { talkId: "t1", latest, previous } as never));

describe("empty state", () => {
  it("has the heading, one run button with its note, and the standing line and footer", () => {
    view(null);
    expect(screen.getByRole("heading", { level: 1, name: "Readiness Scorecard" })).toBeTruthy();
    expect(screen.getByRole("button", { name: "Run my scorecard" })).toBeTruthy();
    expect(document.querySelector("[data-ai-note]")).toBeTruthy();
    expect(screen.getByText("This score is a guide to your material. It does not predict any organizer's decision.")).toBeTruthy();
    expect(screen.queryByText("Top 3 Fixes")).toBeNull();
    expect(screen.getByRole("link", { name: /Back: Your journey/ }).getAttribute("href")).toBe("/journey");
    expect(screen.getByRole("link", { name: /Next: 30-Day Stage Plan/ }).getAttribute("href")).toBe("/journey/plan");
  });
  it("runs once on a double press, then refreshes", async () => {
    let done!: (v: unknown) => void;
    m.run.mockReturnValue(new Promise((r) => { done = r; }));
    view(null);
    const b = screen.getByRole("button", { name: "Run my scorecard" });
    fireEvent.click(b); fireEvent.click(b);
    expect(m.run).toHaveBeenCalledTimes(1); expect(m.run).toHaveBeenCalledWith("t1");
    await act(async () => { done({ ok: true, data: { id: "s", unchanged: false, method: "system", note: null } }); });
    await flush();
    expect(m.refresh).toHaveBeenCalled();
  });
});

describe("a saved score", () => {
  const latest = row("s2", "2026-12-20T15:00:00Z", { ideaLocked: true, beliefChallenged: "x" }, true);
  const prev = Array.from({ length: 3 }, (_, i) => row(`p${i}`, `2026-1${i}-05T15:00:00Z`));
  it("shows the overall as text with date and method", () => {
    view(latest, prev);
    expect(screen.getByText(`${latest.overall} out of 100`, { selector: "[data-overall]" })).toBeTruthy();
    expect(screen.getByText(/Dec 20, 2026 · Scored by our system/)).toBeTruthy();
    view(row("s3", "2026-12-21T15:00:00Z"));
    expect(screen.getAllByText(/Dec 21, 2026 · Basic check/)).toHaveLength(1);
  });
  it("puts Top 3 Fixes first, each a link named by its title to the table link", () => {
    view(latest);
    const heading = screen.getByRole("heading", { name: "Top 3 Fixes" });
    const first = document.querySelector("h2");
    expect(first).toBe(heading);
    const list = heading.closest("section")!;
    const links = within(list).getAllByRole("link");
    expect(links).toHaveLength(3);
    expect(links[0].textContent).toBe(latest.top_fixes[0].title);
    expect(links.map((l) => l.getAttribute("href"))).toEqual(latest.top_fixes.map((f) => f.href));
  });
  it("says Top fixes with fewer than three, and says so when nothing is left", () => {
    const two: any = row("s4", "2026-12-21T15:00:00Z"); two.top_fixes = two.top_fixes.slice(0, 2);
    view(two);
    expect(screen.queryByRole("heading", { name: "Top 3 Fixes" })).toBeNull();
    expect(screen.getByRole("heading", { name: "Top fixes" })).toBeTruthy();
    cleanup();
    const full = { ...row("s5", "2026-12-21T15:00:00Z"), top_fixes: [] };
    view(full);
    expect(screen.getByRole("heading", { name: "Top fixes" })).toBeTruthy();
    expect(screen.getByText("Nothing is left to fix in this check.")).toBeTruthy();
  });
  it("shows eight rows with score text, three checks with Done or Not yet, the reason and an accessible Fix this", () => {
    view(row("s6", "2026-12-21T15:00:00Z", { ideaLocked: true, beliefChallenged: "a" }, true));
    const rows = screen.getAllByRole("heading", { level: 3 });
    expect(rows.map((r) => r.textContent)).toEqual(["Idea originality", "Hook clarity", "Story strength", "Bio authority", "Video presence", "Target list fit", "Pitch sharpness", "Stage readiness"]);
    const idea = rows[0].closest("li")!;
    expect(within(idea).getByText(/Score: \d+ out of 100/)).toBeTruthy();
    expect(within(idea).getAllByRole("listitem")).toHaveLength(3);
    expect(idea.textContent).toContain("Done: Your idea is locked");
    expect(idea.textContent).toContain("Not yet: Your idea passed the idea check");
    expect(within(idea).getByText("Because of idea_originality words")).toBeTruthy();
    expect(within(idea).getByRole("link", { name: "Fix this: Idea originality" }).getAttribute("href")).toBe("/find/idea-lab");
    expect(screen.getAllByRole("link", { name: /^Fix this: / })).toHaveLength(8);
  });
  it("ignores a link in a saved row and takes it from the table", () => {
    const bad: any = row("s7", "2026-12-21T15:00:00Z"); bad.dimensions[0].href = "https://evil.example"; bad.top_fixes[0].href = "https://evil.example";
    view(bad);
    expect(document.body.innerHTML).not.toContain("evil.example");
  });
  it("survives a malformed saved row with the empty state", () => {
    view({ id: 5, overall: "x" });
    expect(screen.getByRole("button", { name: "Run my scorecard" })).toBeTruthy();
  });
  it("lists previous scores with date and overall", () => {
    view(latest, prev);
    const list = screen.getByRole("heading", { name: "Previous scores" }).closest("section")!;
    expect(within(list).getAllByRole("listitem")).toHaveLength(3);
    expect(list.textContent).toContain("Nov 5, 2026");
    expect(list.textContent).toContain(`${prev[0].overall} out of 100`);
  });
  it("offers Run it again, and says nothing changed when the server says so", async () => {
    m.run.mockResolvedValue({ ok: true, data: { id: "s2", unchanged: true, method: "system", note: null } });
    view(latest);
    expect(screen.queryByText("Nothing has changed since your last score.")).toBeNull();
    fireEvent.click(screen.getByRole("button", { name: "Run it again" })); await flush();
    expect(screen.getByText("Nothing has changed since your last score.")).toBeTruthy();
  });
  it("shows the basic-check note from the server", async () => {
    m.run.mockResolvedValue({ ok: true, data: { id: "s2", unchanged: false, method: "rules", note: "Our system could not read your material this time, because it is busy. This is the basic check." } });
    view(latest);
    fireEvent.click(screen.getByRole("button", { name: "Run it again" })); await flush();
    expect(screen.getByText(/This is the basic check/)).toBeTruthy();
  });
  it("shows the preview message as it is, and a thrown action as a plain error", async () => {
    const msg = "This is a preview with sample data, so nothing is generated here. Log in to use this.";
    m.run.mockResolvedValueOnce({ ok: false, code: "PREVIEW_READ_ONLY", message: msg });
    view(latest);
    fireEvent.click(screen.getByRole("button", { name: "Run it again" })); await flush();
    expect(screen.getByRole("alert").textContent).toContain(msg);
    m.run.mockRejectedValueOnce(new Error("net"));
    fireEvent.click(screen.getByRole("button", { name: "Run it again" })); await flush();
    expect(screen.getByRole("alert").textContent).toContain("Nothing was lost");
  });
});

describe("the page", () => {
  const sbWith = (data: unknown[] | null, error: unknown = null) => {
    const q: any = { select: () => q, eq: () => q, order: () => q, limit: () => Promise.resolve({ data, error }) };
    return { from: () => q };
  };
  const open = (over: Record<string, unknown>) => { m.screen = { user: { id: "u1" }, talk: { id: "t1" }, access: true, plan: null, sb: sbWith([]), ...over }; };
  it("a free member sees the plans link, no run button and their old scores read only", async () => {
    open({ access: false, sb: sbWith([row("s1", "2026-11-05T10:00:00Z")]) });
    render(await ScorecardPage());
    expect(screen.getByRole("link", { name: "See the plans" }).getAttribute("href")).toBe("/pricing");
    expect(screen.queryByRole("button", { name: /Run/ })).toBeNull();
    expect(screen.getByRole("heading", { name: "Previous scores" })).toBeTruthy();
  });
  it("a free member with nothing saved sees no previous scores", async () => {
    open({ access: false });
    render(await ScorecardPage());
    expect(screen.queryByRole("heading", { name: "Previous scores" })).toBeNull();
  });
  it("tells a failed read from no scorecard yet", async () => {
    open({ sb: sbWith(null, { message: "x" }) });
    render(await ScorecardPage());
    expect(screen.getByRole("alert").textContent).toContain("could not load your scores");
    expect(screen.queryByRole("button", { name: "Run my scorecard" })).toBeNull();
    cleanup();
    open({ sb: sbWith([]) });
    render(await ScorecardPage());
    expect(screen.getByRole("button", { name: "Run my scorecard" })).toBeTruthy();
  });
  it("a member sees the latest and up to ten before it", async () => {
    open({ sb: sbWith(Array.from({ length: 11 }, (_, i) => row(`r${i}`, `2026-12-${String(20 - i).padStart(2, "0")}T10:00:00Z`))) });
    render(await ScorecardPage());
    expect(within(screen.getByRole("heading", { name: "Previous scores" }).closest("section")!).getAllByRole("listitem")).toHaveLength(10);
  });
});
