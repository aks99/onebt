// @vitest-environment jsdom
import React from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { act, cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";

// Fable 5.2 audit, on the screen: M2, M3, M4, M5, M7, L3, L7, L8, L9 and L10. The components are the real ones; the
// server actions, the network and the database are replaced.

const mocks = vi.hoisted(() => ({
  refresh: vi.fn(), path: { current: "/today" }, startTalk: vi.fn(), logExisting: vi.fn(), ai: vi.fn(), ai2b: vi.fn(), post: vi.fn(), post2b: vi.fn(), setRole: vi.fn(),
  tables: {} as Record<string, unknown>, rpcs: {} as Record<string, unknown>,
}));
vi.mock("next/link", async () => (await import("./helpers/tour-mocks")).createNextLinkMock());
vi.mock("next/navigation", () => ({ useRouter: () => ({ refresh: mocks.refresh }), usePathname: () => mocks.path.current, redirect: (to: string) => { throw new Error(`REDIRECT ${to}`); } }));
vi.mock("@/app/onboarding/actions", () => ({ startTalk: mocks.startTalk, logExistingApplication: mocks.logExisting, trackEvent: vi.fn() }));
vi.mock("@/app/(app)/find/idea-lab/actions", () => ({ pickIdea: vi.fn() }));
vi.mock("@/app/(app)/admin/actions", () => ({ setRole: mocks.setRole, setPlan: vi.fn(), grantExtension: vi.fn() }));
vi.mock("@/app/(auth)/login/actions", () => ({ signOut: vi.fn() }));
vi.mock("@/app/(app)/write/actions", () => ({ saveBrief: vi.fn(), briefCompleteness: vi.fn(), setStructure: vi.fn(), setTalkLength: vi.fn() }));
vi.mock("@/components/me/UiModeToggle", () => ({ UiModeToggle: () => null }));
vi.mock("@/lib/phase2-client", async (load) => ({ ...await load<typeof import("@/lib/phase2-client")>(), postAi: mocks.ai, postAmplify: mocks.post }));
vi.mock("@/lib/phase2b-client", async (load) => ({ ...await load<typeof import("@/lib/phase2b-client")>(), callPhase2bAi: mocks.ai2b, postPhase2b: mocks.post2b }));
vi.mock("@/lib/supabase/server", () => ({
  currentUser: async () => ({ id: "u1", email: "u1@example.com" }),
  supabaseServer: async () => ({
    from: (table: string) => {
      const data = mocks.tables[table] ?? null; const result = { data, error: null };
      const q: any = { then: (ok: any) => Promise.resolve(result).then(ok), maybeSingle: async () => result, single: async () => result };
      for (const m of ["select", "eq", "not", "gt", "order", "limit"]) q[m] = () => q;
      return q;
    },
    rpc: async (name: string) => ({ data: mocks.rpcs[name] ?? null, error: null }),
  }),
}));
vi.mock("@/lib/talks", () => ({ currentTalk: async () => null }));
vi.mock("@/lib/allowances", () => ({ readAllowances: async () => ({ rows: [], resetsOn: null }) }));

import PlanPage from "@/app/(app)/me/plan/page";
import { AppShell } from "@/components/AppShell";
import { MembersTable, type MemberRow } from "@/components/admin/MembersTable";
import { ArticlePitches } from "@/components/amplify/ArticlePitches";
import { ClipsQuotes, type ClipsQuotesProps } from "@/components/amplify/ClipsQuotes";
import { ClaimsQueue } from "@/components/curate/ClaimsQueue";
import { InterviewPrep } from "@/components/find/InterviewPrep";
import { StageLadder } from "@/components/find/StageLadder";
import { ExistingApplicationForm, PathAndQuestions } from "@/components/onboarding/Steps";
import { PauseControl, ResumeButton } from "@/components/PlanButtons";
import { MemberReviews } from "@/components/reviews/MemberReviews";
import { BriefForm } from "@/components/write/BriefForm";
import { StoryBank } from "@/components/write/StoryBank";
import { TitleWorkshop } from "@/components/write/TitleWorkshop";
import { OFFICIAL_LINK_ERROR, OFFICIAL_LINK_HINT } from "@/lib/amplify/rules";
import { savedMark } from "@/lib/ui/serverState";
import { readFileSync, readdirSync } from "node:fs";
import { join } from "node:path";

const h = React.createElement;
const click = (name: string | RegExp) => act(async () => { fireEvent.click(screen.getByRole("button", { name })); });
const type = (label: string | RegExp, value: string) => fireEvent.change(screen.getByLabelText(label), { target: { value } });
const json = (body: unknown, status = 200) => vi.fn(async (..._args: unknown[]) => new Response(JSON.stringify(body), { status }));

beforeEach(() => {
  vi.resetAllMocks();
  mocks.path.current = "/today"; mocks.tables = {}; mocks.rpcs = {};
  vi.stubGlobal("React", React);
  vi.stubGlobal("fetch", json({ founding_seats_remaining: 5 }));
});
afterEach(() => { cleanup(); vi.unstubAllGlobals(); vi.restoreAllMocks(); });

describe("M2: the published link in onboarding", () => {
  const fill = (url: string) => { type(/Your expertise/, "Patient safety in teams"); type(/^City/, "Leeds"); type(/^Country/, "GB"); type(/Link to the published talk/, url); };
  it("says which links work before anything is typed, and at the field when one does not", async () => {
    render(h(PathAndQuestions, { initialPath: "published" }));
    expect(screen.getByText(OFFICIAL_LINK_HINT)).toBeTruthy();
    fill("http://www.youtube.com/watch?v=abcDEF12345"); await click(/^Continue/);
    expect(screen.getByRole("alert").textContent).toContain(OFFICIAL_LINK_ERROR);
    expect(mocks.startTalk).not.toHaveBeenCalled();
  });
  it("shows the server's refusal once, at the field", async () => {
    mocks.startTalk.mockResolvedValue({ ok: false, code: "OFFICIAL_LINK_REQUIRED", message: OFFICIAL_LINK_ERROR, detail: { publishedUrl: OFFICIAL_LINK_ERROR } });
    render(h(PathAndQuestions, { initialPath: "published" }));
    fill("https://m.youtube.com/watch?v=abcDEF12345"); await click(/^Continue/);
    expect(mocks.startTalk).toHaveBeenCalledOnce();
    const alerts = screen.getAllByRole("alert");
    expect(alerts).toHaveLength(1);
    expect(alerts[0].textContent).toContain(OFFICIAL_LINK_ERROR);
  });
});

describe("L7: the plan limit in the quick application form", () => {
  it("shows the upgrade notice, and its buttons do not send the form again", async () => {
    mocks.logExisting.mockResolvedValue({ ok: false, code: "TRIAL_LIMIT", message: "Your free plan includes one application record. Become a member to log more." });
    render(h(ExistingApplicationForm, { talkId: "talk", onDone: vi.fn() }));
    type("Event", "TEDxLeeds"); await click("Save");
    expect(await screen.findByText(/one application record/)).toBeTruthy();
    const notNow = await screen.findByRole("button", { name: /Not now/i });
    expect(notNow.closest("form")).toBeNull();
    await act(async () => { fireEvent.click(notNow); });
    expect(screen.queryByText(/one application record/)).toBeNull(); expect(mocks.logExisting).toHaveBeenCalledOnce();
  });
  it("any other failure stays a plain message", async () => {
    mocks.logExisting.mockResolvedValue({ ok: false, code: "SAVE_FAILED", message: "Could not log it. Try again." });
    render(h(ExistingApplicationForm, { talkId: "talk", onDone: vi.fn() }));
    type("Event", "TEDxLeeds"); await click("Save");
    expect(screen.getByRole("alert").textContent).toContain("Could not log it. Try again.");
  });
});

describe("M3: Clips and quotes", () => {
  const clip = (title: string) => ({ title, start_cue: "", end_cue: "", duration_seconds: 30, hook: "", quotable_line: "", post_text: "@TEDx" });
  const props = (over: Partial<ClipsQuotesProps> = {}): ClipsQuotesProps => ({ talkId: "talk", initialClips: [], initialPlan: { id: null, revision: null }, initialQuotes: [], initialCarousel: [], scriptText: "words", scriptLocked: true, speakerName: "Ada", ...over });
  const replaced = () => mocks.ai.mock.calls.map((c) => c[3]);
  // The question is on the page, never the browser's own dialog.
  const question = () => screen.queryByRole("group", { name: "Confirm" });
  const yes = () => click("Yes, replace it"), no = () => click("No, keep mine");
  beforeEach(() => { vi.stubGlobal("confirm", () => { throw new Error("the browser dialog must not open"); }); });
  const title = () => (screen.getByLabelText("Title") as HTMLInputElement).value;

  it("each new draft names the one it replaces", async () => {
    mocks.ai.mockResolvedValueOnce({ ok: true, output: { clips: [clip("one")] }, generation: "g1" }).mockResolvedValueOnce({ ok: true, output: { clips: [clip("two")] }, generation: "g2" }).mockResolvedValueOnce({ ok: true, output: { clips: [clip("three")] }, generation: "g3" });
    render(h(ClipsQuotes, props()));
    await click("Draft clips with our system"); await click("Draft again"); await yes(); expect(title()).toBe("two"); expect(question()).toBeNull(); await click("Draft again"); await yes();
    expect(replaced()).toEqual([null, "g1", "g2"]); expect(title()).toBe("three");
  });
  it("after a reload the saved plan stands in for the id", async () => {
    mocks.ai.mockResolvedValue({ ok: true, output: { clips: [clip("new")] }, generation: "g1" });
    render(h(ClipsQuotes, props({ initialClips: [clip("saved")] })));
    await click("Draft again");
    expect(replaced()).toEqual([savedMark([clip("saved")])]); expect(title()).toBe("new");
  });
  it("asks before it replaces unsaved edits, and does nothing when the answer is no", async () => {
    render(h(ClipsQuotes, props({ initialClips: [clip("saved")] })));
    type("Title", "my edit"); await click("Draft again");
    expect(question()?.textContent).toContain("not saved"); await no(); expect(question()).toBeNull();
    expect(mocks.ai).not.toHaveBeenCalled(); expect(title()).toBe("my edit");
  });
  it("saved work is replaced without a question", async () => {
    mocks.ai.mockResolvedValue({ ok: true, output: { clips: [clip("new")] }, generation: "g1" });
    render(h(ClipsQuotes, props({ initialClips: [clip("saved")] }))); await click("Draft again");
    expect(question()).toBeNull(); expect(title()).toBe("new");
  });
  it("edits made while the draft was being written are kept, and the same draft can still be had", async () => {
    let done!: (v: unknown) => void;
    mocks.ai.mockReturnValue(new Promise((r) => { done = r; }));
    render(h(ClipsQuotes, props({ initialClips: [clip("saved")] })));
    await click("Draft again"); type("Title", "typed meanwhile");
    await act(async () => { done({ ok: true, output: { clips: [clip("new")] }, generation: "g1" }); });
    expect(question()?.textContent).toContain("while the new draft was being written"); expect(title()).toBe("typed meanwhile"); await no();
    expect(title()).toBe("typed meanwhile"); expect(screen.getByText(/Your edits were kept/)).toBeTruthy();
    mocks.ai.mockResolvedValue({ ok: true, output: { clips: [clip("new")] }, generation: "g1" });
    await click("Draft again"); await yes();
    expect(replaced()[1]).toBe(replaced()[0]);   // the same request: the saved draft, not a second charge
    expect(title()).toBe("new");
  });
  it("a refused plan moves on, so the next try is a new one", async () => {
    mocks.ai.mockResolvedValue({ ok: false, code: "INVALID_CLIP_PLAN", message: "Clip durations must be 60 seconds or less.", generation: "bad" });
    render(h(ClipsQuotes, props())); await click("Draft clips with our system"); await click("Draft clips with our system");
    expect(replaced()).toEqual([null, "bad"]);
  });
  it("quotes and carousel follow the same rules, on their own", async () => {
    mocks.ai.mockResolvedValueOnce({ ok: true, output: { quotes: [{ text: "q1" }], carousel: [] }, generation: "k1" });
    render(h(ClipsQuotes, props())); await click("Draft quotes with our system"); await click("Draft again");
    expect(question()).toBeTruthy(); expect(mocks.ai).toHaveBeenCalledOnce();
    mocks.ai.mockResolvedValueOnce({ ok: true, output: { quotes: [{ text: "q2" }], carousel: [] }, generation: "k2" });
    await yes();
    expect(replaced()).toEqual([null, "k1"]); expect((screen.getByLabelText("Quote") as HTMLTextAreaElement).value).toBe("q2");
  });
});

describe("M3: the other tools name what they replace", () => {
  const third = (mock: typeof mocks.ai2b) => mock.mock.calls.map((c) => c[3]);
  beforeEach(() => { vi.stubGlobal("confirm", () => true); });
  it("Pitches", async () => {
    mocks.ai.mockResolvedValue({ ok: true, output: { article_title: "T", article_body: "B", podcast_pitches: [] }, generation: "g1" });
    render(h(ArticlePitches, { talkId: "talk", initialTitle: "", initialBody: "", initialPitches: [] }));
    await click("Draft article and pitches with our system"); await click("Draft again"); await click("Yes, replace it"); expect(third(mocks.ai)).toEqual([null, "g1"]);
  });
  it("Titles", async () => {
    mocks.ai2b.mockResolvedValue({ ok: true, data: { candidates: [{ title: "T", catchphrase: "C", angle: "", tedx_compliant: true, notes: "" }] }, generation: "g1" });
    render(h(TitleWorkshop, { talkId: "talk", lockedIdea: "Idea", initialCandidates: [], initialWinner: null }));
    await click(/Draft titles/); await click(/Draft titles/); expect(third(mocks.ai2b)).toEqual([null, "g1"]);
  });
  it("Stories move on only when cards were saved", async () => {
    mocks.ai2b.mockResolvedValue({ ok: true, data: { stories: [{ title: "S", moment: "", turning_point: "", takeaway: "", placement: "hook" }] }, generation: "g1" });
    mocks.post2b.mockResolvedValueOnce({ ok: false, code: "SAVE_FAILED", message: "no" }).mockResolvedValue({ ok: true, data: { id: "s1" } });
    render(h(StoryBank, { talkId: "talk", initial: [], lockedIdea: "Idea" }));
    type("Your raw notes", "A long enough note about a turning point.");
    await click(/Draft story cards/); await click(/Draft story cards/); await click(/Draft story cards/);
    expect(third(mocks.ai2b)).toEqual([null, null, "g1"]);
  });
  it("Interview feedback", async () => {
    mocks.ai2b.mockResolvedValue({ ok: true, data: { strength: "a", tighten: "b", follow_up: "c", score: 3 }, generation: "g1" });
    render(h(InterviewPrep, { talkId: "talk", lockedIdea: "Idea", initial: [] }));
    type("Your typed answer", "An answer that is long enough to be read.");
    await click("Get feedback from our system"); await click("Get feedback from our system"); expect(third(mocks.ai2b)).toEqual([null, "g1"]);
  });
  it("Stage ladder moves on only when the steps were saved", async () => {
    mocks.ai2b.mockResolvedValue({ ok: true, data: { steps: [{ stage_type: "local_talk", title: "Library", why_it_helps: "", target_timing: "" }] }, generation: "g1" });
    mocks.post2b.mockResolvedValueOnce({ ok: false, code: "SAVE_FAILED", message: "no" }).mockResolvedValue({ ok: true });
    render(h(StageLadder, { talkId: "talk", lockedIdea: "Idea", priorStages: [], initial: [] }));
    for (let i = 0; i < 3; i++) await click(/Draft a stepping-stone plan with our system/);
    expect(third(mocks.ai2b)).toEqual([null, null, "g1"]);
  });
});

describe("M4 and M5: the Plan page", () => {
  const soon = "2027-06-10T00:00:00Z", member = { plan: "regular", billing_period: "monthly", founding_price: false, plan_ends_at: soon, paused_until: null, last_paused_at: null };
  const show = async (m: Record<string, unknown> = {}, s: Record<string, unknown> | null = {}, paid = true) => {
    mocks.tables = { memberships: { ...member, ...m }, subscriptions: s ? [{ id: "sub_1", status: "active", cancel_at: null, canceled_at: null, ...s }] : [], public_counts: { founding_seats_remaining: 5 } };
    mocks.rpcs = { has_paid_plan: paid, ready_applications_sent: 0 };
    return render(await PlanPage({ searchParams: Promise.resolve({}) })).container.textContent!;
  };
  beforeEach(() => { vi.useFakeTimers({ toFake: ["Date"], now: new Date("2027-05-20T12:00:00Z") }); });
  afterEach(() => { vi.useRealTimers(); });
  it("a running plan renews and can be paused", async () => {
    const text = await show();
    expect(text).toContain("Renews Jun 10, 2027."); expect(text).not.toContain("Ends "); expect(screen.getByRole("button", { name: "Pause" })).toBeTruthy();
  });
  it("a canceled plan ends, is not charged again and cannot be paused", async () => {
    const text = await show({}, { cancel_at: soon, canceled_at: "2027-05-19T00:00:00Z" });
    expect(text).toContain("Ends Jun 10, 2027. You will not be charged again."); expect(text).not.toContain("Renews"); expect(screen.queryByRole("button", { name: "Pause" })).toBeNull();
  });
  it("canceled_at alone is enough; the date is then the end of the period", async () => { expect(await show({}, { canceled_at: "2027-05-19T00:00:00Z" })).toContain("Ends Jun 10, 2027."); });
  it("an old, ended subscription says nothing about the plan of today", async () => { expect(await show({}, { status: "canceled", cancel_at: "2026-01-01T00:00:00Z", canceled_at: "2026-01-01T00:00:00Z" })).toContain("Renews Jun 10, 2027."); });
  it("a paused plan says until when and offers Resume, not Renews or Pause", async () => {
    const text = await show({ paused_until: "2027-07-20T12:00:00Z", last_paused_at: "2027-05-20T12:00:00Z" });
    expect(text).toContain("paused until July 20, 2027"); expect(text).not.toContain("Renews");
    expect(screen.getByRole("button", { name: "Resume now" })).toBeTruthy(); expect(screen.queryByRole("button", { name: "Pause" })).toBeNull();
  });
  it("a pause used this year says when the next one can start", async () => { expect(await show({ last_paused_at: "2027-01-01T00:00:00Z" })).toContain("You can pause again from January 1, 2028."); });
  it("explains why allowances are locked after an extension expires", async () => {
    const text = await show({ plan: "spark", extension_active: true, extension_until: "2027-05-19T00:00:00Z" }, null, false);
    expect(text).toContain("On the free plan the tools they count stay locked");
  });
  it("a plan without a subscription has nothing to pause", async () => { await show({}, null); expect(screen.queryByRole("button", { name: "Pause" })).toBeNull(); });
});

describe("M5: the buttons", () => {
  it("Pause opens the choice, and only the confirmation sends it", async () => {
    const fetchMock = json({ ok: true }); vi.stubGlobal("fetch", fetchMock);
    render(h(PauseControl, { nextPauseAt: null })); await click("Pause");
    expect(fetchMock).not.toHaveBeenCalled();
    expect(within(screen.getByLabelText("How long")).getAllByRole("option").map((o) => o.textContent)).toEqual(["One month", "Two months", "Three months"]);
    type("How long", "3"); await click("Pause my plan");
    expect(fetchMock.mock.calls[0][0]).toBe("/api/billing/pause"); expect(JSON.parse((fetchMock.mock.calls[0][1] as RequestInit).body as string)).toEqual({ action: "pause", months: 3 });
    expect(mocks.refresh).toHaveBeenCalledOnce();
  });
  it("a refusal is shown and nothing is refreshed", async () => {
    vi.stubGlobal("fetch", json({ error: "PAUSE_LIMIT", message: "You can pause once a year." }, 409));
    render(h(PauseControl, { nextPauseAt: null })); await click("Pause"); await click("Pause my plan");
    expect(screen.getByRole("alert").textContent).toContain("You can pause once a year."); expect(mocks.refresh).not.toHaveBeenCalled();
  });
  it("Resume sends resume", async () => {
    const fetchMock = json({ ok: true }); vi.stubGlobal("fetch", fetchMock);
    render(h(ResumeButton)); await click("Resume now");
    expect(JSON.parse((fetchMock.mock.calls[0][1] as RequestInit).body as string)).toEqual({ action: "resume" }); expect(mocks.refresh).toHaveBeenCalledOnce();
  });
});

describe("M7: the claims queue", () => {
  const claim = { id: "c1", status: "pending", claimant_name: "Ada", claimant_role: "Host", claimant_email: "ada@Stranger.example", proposed_updates: {} };
  const show = async (over: Record<string, unknown>) => { vi.stubGlobal("fetch", json({ claims: [{ ...claim, ...over }] })); const r = render(h(ClaimsQueue)); await screen.findByRole("heading", { level: 3 }); return r.container.textContent!; };
  it("names the event with its place and date, and shows both domains", async () => {
    const text = await show({ events: { name: "TEDxLeeds", city: "Leeds", country_code: "GB", event_date: "2027-03-01" }, official_domain: "tedxleeds.org", domain_matches_event: false });
    expect(screen.getByRole("heading", { level: 3 }).textContent).toBe("TEDxLeeds"); expect(text).toContain("Leeds, GB · Mar 1, 2027");
    expect(text).toContain("Claimant domainstranger.example"); expect(text).toContain("Official event domaintedxleeds.org"); expect(text).toContain("does not match");
  });
  it("does not call the claimant's domain official when the event has none", async () => {
    const text = await show({ events: { name: "TEDxLeeds", city: null, country_code: null, event_date: null }, official_domain: null, domain_matches_event: false });
    expect(text).toContain("none on file for this event"); expect(text).toContain("No official domain to compare with"); expect(text).not.toContain("does not match");
  });
  it("falls back to Event only without the event", async () => { await show({ events: null }); expect(screen.getByRole("heading", { level: 3 }).textContent).toBe("Event"); });
});

describe("L3: the access choice of an admin", () => {
  const row = { user_id: "u2", email: "m@example.com", display_name: "Mira", role: "member", access: "active", plan: "spark", billing_period: null, founding_price: false, trial_ends_at: null, plan_ends_at: null, extension_active: false, region: null, stage: null, path: null, ideas_locked: 0, prior_stages: 0, applications_sent: 0, ready_applications: 0, credits_this_month: 0, last_activity_at: null, created_at: "2026-12-01T00:00:00Z" } as MemberRow;
  const show = (access: string) => { render(h(MembersTable, { rows: [{ ...row, access }], query: "", selected: "u2", timeline: [], allowances: {}, nowIso: "2026-12-24T00:00:00Z" })); return screen.getByLabelText("Access") as HTMLSelectElement; };
  it("does not offer invited", () => { const s = show("active"); expect(Array.from(s.options).map((o) => o.value)).toEqual(["active", "paused", "removed"]); expect(s.value).toBe("active"); });
  it("shows an account that is still invited and asks for a new state before saving", () => {
    const s = show("invited");
    expect(s.value).toBe(""); expect(s.required).toBe(true); expect(s.options[0].disabled).toBe(true); expect(s.selectedOptions[0].textContent).toContain("invited"); expect(s.checkValidity()).toBe(false);
  });
});

describe("L8: buying a review", () => {
  const props = { applications: [], scripts: [] };
  it("a paying member sees the buttons", async () => { render(h(MemberReviews, { ...props, canBuy: true })); await waitFor(() => expect(screen.getAllByRole("button", { name: /Purchase review/ })).toHaveLength(2)); expect(screen.queryByText("See the plans")).toBeNull(); });
  it("anyone else sees the plans instead, and still reads a review they have", async () => {
    vi.stubGlobal("fetch", json({ reviews: [{ id: "r1", kind: "script_review", status: "returned", organizer_eyes: "Clear and warm.", edits: [], next_step: "Cut the opening." }] }));
    render(h(MemberReviews, { ...props, canBuy: false }));
    expect(screen.queryByRole("button", { name: /Purchase review/ })).toBeNull(); expect(screen.getByRole("link", { name: "See the plans" }).getAttribute("href")).toBe("/pricing");
    await waitFor(() => expect(within(screen.getByLabelText("Your reviews")).getAllByRole("heading", { level: 3 })).toHaveLength(1));
  });
});

describe("L9: numbers read the same on the server and in any browser", () => {
  it("the brief is written with en-US grouping whatever the browser's own locale is", () => {
    const own = Number.prototype.toLocaleString;
    vi.spyOn(Number.prototype, "toLocaleString").mockImplementation(function (this: number, locale?: any, o?: any) { return own.call(this, locale ?? "de-DE", o); });
    const html = renderToStaticMarkup(h(BriefForm, { talkId: "t", briefId: "b", initial: {}, isDraft: true, completeness: null, slotMinutes: 10, targetWpm: 150, measuredWpm: null, template: "classic" } as any));
    expect(html).toContain("1,500 to 3,000"); expect(html).not.toMatch(/\d\.\d{3}/);
  });
  it("no component formats a number without a locale", () => {
    const files = (dir: string): string[] => readdirSync(dir, { withFileTypes: true }).flatMap((e) => (e.isDirectory() ? files(join(dir, e.name)) : /\.tsx?$/.test(e.name) ? [join(dir, e.name)] : []));
    expect(files(join(__dirname, "../components")).filter((f) => /\.toLocaleString\(\s*\)/.test(readFileSync(f, "utf8")))).toEqual([]);
  });
});

describe("L10: staff links on a phone", () => {
  const links = (over: Record<string, unknown>) => { render(h(AppShell, { children: "x", ...over } as any)); const nav = screen.queryByRole("navigation", { name: "Staff" }); if (nav) expect(nav.className).toContain("md:hidden"); return nav ? within(nav).getAllByRole("link").map((a) => a.getAttribute("href")) : []; };
  it("a member has none", () => { expect(links({})).toEqual([]); });
  it("a curator reaches the console", () => { expect(links({ staff: true })).toEqual(["/curate"]); });
  it("an admin reaches both, and the open one is marked", () => {
    mocks.path.current = "/admin/members";
    expect(links({ staff: true, admin: true })).toEqual(["/curate", "/admin"]);
    expect(within(screen.getByRole("navigation", { name: "Staff" })).getByRole("link", { name: "Admin" }).getAttribute("aria-current")).toBe("page");
  });
});
