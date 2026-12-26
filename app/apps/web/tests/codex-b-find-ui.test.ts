// @vitest-environment jsdom
import React from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { act, cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { IdeaCardDetail, type IdeaDetail } from "@/components/idea-lab/IdeaCardDetail";
import { IdeaGrid, RubricRow, ScoreLine, type IdeaRow } from "@/components/idea-lab/IdeaGrid";
import { ApplicationDetail, type AppDetail, type AppEvent } from "@/components/pipeline/ApplicationDetail";
import { StageLadder } from "@/components/find/StageLadder";
import { TodayView, type TodayViewProps } from "@/components/dashboard/TodayView";
import { Gate } from "@/components/Gate";
import { ClaimsQueue } from "@/components/curate/ClaimsQueue";
import { MembersTable, type MemberRow } from "@/components/admin/MembersTable";
import { computeJourney, nextBestAction, weekMessage } from "@/lib/journey/recommender";
import { pipelineGroups } from "@/lib/journey/progress";
import type { FormField } from "@/lib/pipeline/formMapper";
import type { Readiness } from "@/lib/pipeline/rules";
import type { StageLadderStep } from "@/lib/phase2b-client";
import { JOURNEY_STATES } from "./helpers/tour-dom";

// Codex integrated audit, Loop 1, Batch B, on the screen: findings 5, 23, 26, 27, 28, 33, 34, 46, 47, 50, 51 and 52.
// The components are the real ones, rendered in jsdom. Server actions and the network are replaced.

const mocks = vi.hoisted(() => ({
  refresh: vi.fn(),
  updateIdeaField: vi.fn(), refineThroughline: vi.fn(), expandIdea: vi.fn(), lockIdea: vi.fn(), rescoreIdea: vi.fn(), archiveIdea: vi.fn(), unlockIdea: vi.fn(),
  saveAnswer: vi.fn(), saveResearch: vi.fn(), updateDates: vi.fn(), applyReadinessFix: vi.fn(), acceptVariantField: vi.fn(), dismissVariantField: vi.fn(),
  post: vi.fn(), ai: vi.fn(),
}));
vi.mock("next/link", async () => (await import("./helpers/tour-mocks")).createNextLinkMock());
vi.mock("next/navigation", () => ({ useRouter: () => ({ refresh: mocks.refresh, push: vi.fn(), replace: vi.fn() }) }));
vi.mock("@/app/(app)/find/idea-lab/actions", () => ({
  updateIdeaField: mocks.updateIdeaField, refineThroughline: mocks.refineThroughline, expandIdea: mocks.expandIdea, lockIdea: mocks.lockIdea,
  rescoreIdea: mocks.rescoreIdea, archiveIdea: mocks.archiveIdea, unlockIdea: mocks.unlockIdea,
}));
vi.mock("@/app/(app)/find/applications/actions", () => ({
  saveAnswer: mocks.saveAnswer, saveResearch: mocks.saveResearch, updateDates: mocks.updateDates, applyReadinessFix: mocks.applyReadinessFix,
  acceptVariantField: mocks.acceptVariantField, dismissVariantField: mocks.dismissVariantField,
  authorshipNoteFor: vi.fn(), checkReadiness: vi.fn(), draftFollowUp: vi.fn(), logOutcome: vi.fn(), markFeedbackRequested: vi.fn(), markFollowUpSent: vi.fn(),
  moveStatus: vi.fn(), personalize: vi.fn(), prefillFromPack: vi.fn(),
}));
vi.mock("@/app/(app)/admin/actions", () => ({ grantExtension: vi.fn(), setPlan: vi.fn(), setRole: vi.fn() }));
vi.mock("@/app/(app)/today/actions", async () => (await import("./helpers/tour-mocks")).createWeekActionsMock());
vi.mock("@/lib/phase2b-client", async (load) => ({ ...await load<typeof import("@/lib/phase2b-client")>(), postPhase2b: mocks.post, callPhase2bAi: mocks.ai }));

const h = React.createElement;
// A promise the test settles by hand, for "while the save is still on its way".
function deferred<T>() { let resolve!: (value: T) => void; const promise = new Promise<T>((done) => { resolve = done; }); return { promise, resolve }; }
const flush = () => act(async () => { await Promise.resolve(); await Promise.resolve(); });

beforeEach(() => { vi.resetAllMocks(); vi.stubGlobal("React", React); });
afterEach(() => { cleanup(); vi.unstubAllGlobals(); window.history.replaceState(null, "", "/"); });

// ---------------------------------------------------------------------------------------------------
// Findings 5 and 47: Idea Lab
// ---------------------------------------------------------------------------------------------------
describe("finding 5: the Idea Card and the grid show an idea that was edited before it was scored", () => {
  // Exactly what updateIdeaField stores for an unscored idea: not null, and no `scores`.
  const editedUnscored = { field_sources: { throughline: "user" as const } };
  const idea: IdeaDetail = {
    id: "i1", talk_id: "t1", status: "candidate", source: "llm", title_working: "Stop rules", throughline: "Checklists fail without a stop rule",
    belief_challenged: null, antagonist: null, evidence_notes: null, audience_action: null, why_this_speaker: null, talk_type: null, risk_notes: null, score: editedUnscored,
  };

  it("the Idea Card renders, shows no scorecard, and asks for a score before locking", () => {
    render(h(IdeaCardDetail, { idea, expansion: null, canLock: true, scorecardsLeft: 3 }));
    expect(screen.getByRole("heading", { name: "Stop rules" })).toBeTruthy();
    expect(screen.queryByLabelText("Scorecard")).toBeNull();
    expect(screen.getByText("This idea has no score. If you changed its wording, the old score was cleared. Press Score again, then lock it.")).toBeTruthy();
    // The edited field is the member's; the untouched ones are still the AI draft.
    expect(screen.getByLabelText("Your idea in one sentence, Your edit")).toBeTruthy();
    expect(screen.getByLabelText("Who disagrees, From OneBigTalk")).toBeTruthy();
  });

  it("the grid renders such candidates, and comparing two of them does not crash", () => {
    const rows: IdeaRow[] = [
      { id: "i1", talk_id: "t1", status: "candidate", title_working: "Stop rules", throughline: "One", score: editedUnscored, source: "llm", created_at: "2026-12-01", batch_id: null },
      { id: "i2", talk_id: "t1", status: "candidate", title_working: "Quiet rooms", throughline: "Two", score: { scores: [{ criterion: 1, level: 3, reason: "clear" }], gate_passed: true, fixes: [] }, source: "llm", created_at: "2026-12-01", batch_id: null },
    ];
    render(h(IdeaGrid, { ideas: rows }));
    expect(screen.getAllByText("not scored")).toHaveLength(1);
    for (const b of screen.getAllByRole("button", { name: "Compare" })) fireEvent.click(b);
    // Side by side: every criterion of the unscored idea reads "not scored"; the scored one shows its level.
    expect(screen.getAllByText("not scored").length).toBeGreaterThanOrEqual(10);
    expect(screen.getByText("Level 3 of 4")).toBeTruthy();
    // No Lock button is offered for the unscored idea.
    expect(screen.queryAllByRole("button", { name: "Lock" })).toHaveLength(0);
  });

  it("the shared pieces take a partial score on their own", () => {
    const { container } = render(h("div", null, h(RubricRow, { score: editedUnscored }), h(ScoreLine, { score: editedUnscored })));
    expect(container.querySelector("ul")).toBeNull();
    expect(container.textContent).toBe("not scored");
  });

  it("finding 47: Use on a suggested throughline saves it as AI text", async () => {
    mocks.refineThroughline.mockResolvedValue({ ok: true, data: { recommended: "A stop rule beats a longer checklist", alternatives: ["Anyone may stop the operation"], generation: "g1", notice: null } });
    mocks.updateIdeaField.mockResolvedValue({ ok: true });
    render(h(IdeaCardDetail, { idea: { ...idea, score: null }, expansion: null, canLock: true, scorecardsLeft: 3 }));
    fireEvent.click(within(screen.getByLabelText("Your idea in one sentence, From OneBigTalk")).getByRole("button", { name: "Draft again" }));
    const use = await screen.findAllByRole("button", { name: "Use" });
    expect(use).toHaveLength(2);
    fireEvent.click(use[0]);
    await waitFor(() => expect(mocks.updateIdeaField).toHaveBeenCalledExactlyOnceWith("i1", "throughline", "A stop rule beats a longer checklist", "llm"));
  });

  it("finding 47: a typed edit is still saved as the member's words", async () => {
    mocks.updateIdeaField.mockResolvedValue({ ok: true });
    render(h(IdeaCardDetail, { idea: { ...idea, score: null }, expansion: null, canLock: true, scorecardsLeft: 3 }));
    fireEvent.click(within(screen.getByLabelText("Your idea in one sentence, From OneBigTalk")).getByRole("button", { name: "Edit" }));
    fireEvent.change(screen.getByRole("textbox", { name: "Your idea in one sentence" }), { target: { value: "My own line" } });
    fireEvent.click(screen.getByRole("button", { name: "Save as my words" }));
    await waitFor(() => expect(mocks.updateIdeaField).toHaveBeenCalledExactlyOnceWith("i1", "throughline", "My own line"));
  });
});

// ---------------------------------------------------------------------------------------------------
// Findings 23, 26 and 27: Application Detail
// ---------------------------------------------------------------------------------------------------
describe("Application Detail", () => {
  const fields: FormField[] = [{ key: "why_you", label: "Why you", required: true }, { key: "bio", label: "Bio", required: true }];
  const readiness: Readiness = {
    scores: [1, 2, 3, 4, 5, 6, 7, 8].map((criterion) => ({ criterion, level: 3 as const, reason: "ok" })), gate_passed: true, organizer_eyes: "",
    linter: { blocking: false, flags: [{ rule: "Vague claim", quote: "the best person for this", why: "Says nothing an organizer can check.", fix: "nine years measuring this in two hospitals" }] },
    rewrites: [],
  };
  const app: AppDetail = {
    id: "a1", status: "drafting", answers: { why_you: "I am the best person for this.", bio: "Nurse." }, answer_sources: { why_you: "user", bio: "user" }, ai_originals: {},
    research_answers: { theme_in_own_words: "Old theme note.", past_talk_watched: "", why_this_audience: "" },
    readiness, readiness_passed: true, applied_at: null, follow_up_at: null, follow_up_sent_at: null, follow_up_draft: null, decision_date: null, no_enquiries: false,
    outcome: null, outcome_at: null, outcome_reason: null, event_date: null, notes: null, authorship: null, counts_toward_100: false, stale: false, feedback_requested_at: null,
  };
  const ev = (ai_policy: string): AppEvent => ({ id: "e1", name: "TEDxPune", city: "Pune", country_code: "IN", theme: null, form_url: null, application_deadline: null, ai_policy, ai_policy_snippet: null, talk_length_target: null, local_connection_required: null, pitch_video_required: null, expired: false });
  const view = (a: AppDetail, policy = "allowed") => h(ApplicationDetail, { app: a, ev: ev(policy), fields, hasPack: true, tailoredLeft: 3, hasMemberAccess: true });

  it("finding 27: a second note typed while the first note's save is on its way survives the refresh", async () => {
    const save = deferred<{ ok: boolean }>();
    mocks.updateDates.mockReturnValue(save.promise);
    const { rerender } = render(view(app));
    const notes = screen.getByLabelText("Notes") as HTMLTextAreaElement;
    fireEvent.change(notes, { target: { value: "Spoke to the organizer." } });
    fireEvent.blur(notes);
    expect(mocks.updateDates).toHaveBeenCalledExactlyOnceWith("a1", { notes: "Spoke to the organizer." });
    // Back in the field before the save returns.
    fireEvent.change(notes, { target: { value: "Spoke to the organizer. She asked for a video." } });
    // The save lands and the page refreshes with the note that was saved.
    await act(async () => { save.resolve({ ok: true }); });
    rerender(view({ ...app, notes: "Spoke to the organizer." }));
    expect((screen.getByLabelText("Notes") as HTMLTextAreaElement).value).toBe("Spoke to the organizer. She asked for a video.");
    // Leaving the field now saves the newer text.
    fireEvent.blur(screen.getByLabelText("Notes"));
    expect(mocks.updateDates).toHaveBeenLastCalledWith("a1", { notes: "Spoke to the organizer. She asked for a video." });
  });

  it("finding 27: a date changed again during its save is kept, and one changed elsewhere still shows", async () => {
    const save = deferred<{ ok: boolean }>();
    mocks.updateDates.mockReturnValue(save.promise);
    const { rerender } = render(view(app));
    const followUp = screen.getByLabelText("Follow-up on") as HTMLInputElement;
    fireEvent.change(followUp, { target: { value: "2026-12-10" } });
    fireEvent.blur(followUp);
    fireEvent.change(followUp, { target: { value: "2026-12-12" } });
    await act(async () => { save.resolve({ ok: true }); });
    // The refresh brings this tab's own save back, and a decision date that another tab set.
    rerender(view({ ...app, follow_up_at: "2026-12-10", decision_date: "2027-01-15" }));
    expect((screen.getByLabelText("Follow-up on") as HTMLInputElement).value).toBe("2026-12-12");
    expect((screen.getByLabelText("Organizer's decision date (if stated)") as HTMLInputElement).value).toBe("2027-01-15");
  });

  it("finding 27: an answer the server replaced with text this tab never sent is still shown", () => {
    const { rerender } = render(view(app));
    fireEvent.change(screen.getByRole("textbox", { name: "Bio" }), { target: { value: "Nurse, typing" } });
    rerender(view({ ...app, answers: { ...app.answers, bio: "Filled from the Pitch Pack." } }));
    expect((screen.getByRole("textbox", { name: "Bio" }) as HTMLTextAreaElement).value).toBe("Filled from the Pitch Pack.");
  });

  it("finding 23: leaving a research note saves that note alone", () => {
    mocks.saveResearch.mockResolvedValue({ ok: true, data: { complete: false } });
    const { container } = render(view(app));
    const research = Array.from(container.querySelectorAll("textarea")).slice(0, 3);
    fireEvent.change(research[1], { target: { value: "The 2025 talk on river restoration." } });
    fireEvent.blur(research[1]);
    // Not the whole research object: this tab's copy of the theme note may be older than what is stored.
    expect(mocks.saveResearch).toHaveBeenCalledExactlyOnceWith("a1", { past_talk_watched: "The 2025 talk on river restoration." });
  });

  it("finding 23: a note saved in another tab shows here after a refresh, and what is being typed stays", () => {
    const { container, rerender } = render(view(app));
    const research = () => Array.from(container.querySelectorAll("textarea")).slice(0, 3);
    fireEvent.change(research()[2], { target: { value: "Students and founders" } });
    rerender(view({ ...app, research_answers: { ...app.research_answers!, theme_in_own_words: "A better theme note, from the other tab." } }));
    expect(research()[0].value).toBe("A better theme note, from the other tab.");
    expect(research()[2].value).toBe("Students and founders");
  });

  it("finding 26: where the organizer prohibits AI drafting, a readiness flag has no one-click fix", () => {
    render(view(app, "prohibited"));
    expect(screen.getByText(/asks applicants to write every answer themselves/)).toBeTruthy();
    // The flag itself stays (the linter is still on): its advice is shown, to be acted on by hand.
    expect(screen.getByText("Try: nine years measuring this in two hospitals")).toBeTruthy();
    expect(screen.queryByRole("button", { name: "Use this" })).toBeNull();
  });

  it("finding 26: where AI drafting is allowed, the fix goes through its own action, never the typed-edit one", async () => {
    mocks.applyReadinessFix.mockResolvedValue({ ok: true, data: { yourWords: 60 } });
    render(view(app, "allowed"));
    fireEvent.click(screen.getByRole("button", { name: "Use this" }));
    await flush();
    expect(mocks.applyReadinessFix).toHaveBeenCalledExactlyOnceWith("a1", "why_you", "I am nine years measuring this in two hospitals.", "nine years measuring this in two hospitals", "I am the best person for this.");
    expect(mocks.saveAnswer).not.toHaveBeenCalled();
    expect((screen.getByRole("textbox", { name: "Why you" }) as HTMLTextAreaElement).value).toBe("I am nine years measuring this in two hospitals.");
  });
});

// ---------------------------------------------------------------------------------------------------
// Finding 28: Stage Ladder
// ---------------------------------------------------------------------------------------------------
describe("finding 28: Stage Ladder", () => {
  const steps: StageLadderStep[] = [
    { id: "s1", stage_type: "local_talk", title: "Library evening", why_it_helps: "", target_timing: "", status: "planned" },
    { id: "s2", stage_type: "podcast", title: "Guest on a podcast", why_it_helps: "", target_timing: "", status: "suggested" },
  ];
  const ladder = (initial: StageLadderStep[]) => h(StageLadder, { talkId: "t1", lockedIdea: "Stop rules", priorStages: [], initial });
  const statusButton = (title: string, label: string) => within(screen.getByRole("group", { name: `Status for ${title}` })).getByRole("button", { name: label }) as HTMLButtonElement;

  it("a failed add keeps the typed title, so the step does not have to be typed again", async () => {
    mocks.post.mockResolvedValue({ ok: false, code: "SAVE_FAILED", message: "Could not save the ladder." });
    render(ladder([]));
    const title = screen.getByLabelText("Step title") as HTMLInputElement;
    fireEvent.change(title, { target: { value: "Speak at a school assembly" } });
    fireEvent.click(screen.getByRole("button", { name: "Add" }));
    await flush();
    expect(screen.getByRole("alert").textContent).toContain("Could not save the ladder.");
    expect(title.value).toBe("Speak at a school assembly");
    expect(screen.getByText("No steps yet. Press Draft a stepping-stone plan with our system above, or add your own below.")).toBeTruthy();
  });

  it("a saved add clears the title, unless a new one was typed in the meantime", async () => {
    mocks.post.mockResolvedValue({ ok: true, data: {} });
    render(ladder([]));
    const title = screen.getByLabelText("Step title") as HTMLInputElement;
    fireEvent.change(title, { target: { value: "Speak at a school assembly" } });
    fireEvent.click(screen.getByRole("button", { name: "Add" }));
    await flush();
    expect(title.value).toBe("");
    expect(screen.getByRole("heading", { name: "Speak at a school assembly" })).toBeTruthy();

    const slow = deferred<{ ok: boolean; data?: unknown }>();
    mocks.post.mockReturnValue(slow.promise);
    fireEvent.change(title, { target: { value: "Join a panel" } });
    fireEvent.click(screen.getByRole("button", { name: "Add" }));
    fireEvent.change(title, { target: { value: "Run a workshop" } });
    await act(async () => { slow.resolve({ ok: true, data: {} }); });
    expect(title.value).toBe("Run a workshop");
  });

  it("while one change is being saved, no second change can start", async () => {
    const first = deferred<{ ok: boolean; code?: string; message?: string }>();
    mocks.post.mockReturnValue(first.promise);
    vi.spyOn(window, "confirm").mockReturnValue(true);
    render(ladder(steps));
    fireEvent.click(statusButton("Library evening", "Done"));
    await waitFor(() => expect(mocks.post).toHaveBeenCalledTimes(1));
    // Every step control is held until the save returns.
    await waitFor(() => expect(statusButton("Guest on a podcast", "Planned").disabled).toBe(true));
    expect((screen.getByRole("button", { name: "Remove step: Guest on a podcast" }) as HTMLButtonElement).disabled).toBe(true);
    // A click that was already on its way does nothing either.
    fireEvent.click(statusButton("Guest on a podcast", "Planned"));
    fireEvent.click(screen.getByRole("button", { name: "Remove step: Guest on a podcast" }));
    expect(mocks.post).toHaveBeenCalledTimes(1);
    await act(async () => { first.resolve({ ok: true }); });
    await waitFor(() => expect(statusButton("Guest on a podcast", "Planned").disabled).toBe(false));
  });

  it("a failed save goes back to the last ladder the server accepted, not to an older one", async () => {
    const updated_at = "2026-12-25T09:00:00.123456+00:00";
    mocks.post.mockResolvedValueOnce({ ok: true, data: { updated_at } });
    render(ladder(steps));
    fireEvent.click(statusButton("Library evening", "Done"));
    await waitFor(() => expect(statusButton("Library evening", "Done").getAttribute("aria-pressed")).toBe("true"));
    await waitFor(() => expect(statusButton("Guest on a podcast", "Planned").disabled).toBe(false));
    // The next change fails: the first one, which the server holds, stays on screen.
    mocks.post.mockResolvedValueOnce({ ok: false, code: "SAVE_FAILED", message: "Could not save the ladder." });
    fireEvent.click(statusButton("Guest on a podcast", "Planned"));
    await waitFor(() => expect(screen.getByRole("alert").textContent).toContain("Could not save the ladder."));
    expect(statusButton("Guest on a podcast", "Suggested").getAttribute("aria-pressed")).toBe("true");
    expect(statusButton("Library evening", "Done").getAttribute("aria-pressed")).toBe("true");
    expect(mocks.post.mock.calls[1][0].seen).toBe(updated_at);
    expect(mocks.post.mock.calls[1][0].steps.map((s: StageLadderStep) => s.status)).toEqual(["done", "planned"]);
  });
});

// ---------------------------------------------------------------------------------------------------
// Findings 33 and 34: Today
// ---------------------------------------------------------------------------------------------------
describe("Today", () => {
  const input = JOURNEY_STATES.openDeadline;
  const props = (over: Partial<TodayViewProps>): TodayViewProps => ({
    talkId: "t1", action: nextBestAction(input), stages: computeJourney(input), celebrations: [],
    week: { completed: 1, target: 2, paused: false, message: weekMessage(input, false) },
    deadlines: [], deadlinesHidden: false, savedTargetsCount: 0, trackedEvents: input.trackedEvents,
    pipeline: pipelineGroups(input.applications), applicationsCount: input.applications.length, readiness: null, ...over,
  });

  it("finding 33: a failed progress load is said at the top of the page, above the next step", () => {
    const { container } = render(h(TodayView, props({ loadError: true })));
    const alert = container.querySelector("[data-today-load-error]")!;
    expect(alert.getAttribute("role")).toBe("alert");
    expect(alert.textContent).toContain("Some of your progress could not be loaded right now");
    const nextStep = container.querySelector('[data-next-step="card"]')!;
    expect(alert.compareDocumentPosition(nextStep) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
  });

  it("finding 33: nothing is said when everything loaded", () => {
    const { container } = render(h(TodayView, props({})));
    expect(container.querySelector("[data-today-load-error]")).toBeNull();
    expect(container.querySelector('[role="alert"]')).toBeNull();
  });

  it("finding 34: a deadline with no recorded verification date says so", () => {
    const { container } = render(h(TodayView, props({ deadlines: [
      { id: "a1", name: "TEDxNoDate", deadline: "2027-03-01", deadlineTime: null, timezone: null, timezoneStatus: "unknown", verifiedAt: null },
      { id: "a2", name: "TEDxChecked", deadline: "2027-03-02", deadlineTime: null, timezone: null, timezoneStatus: "unknown", verifiedAt: new Date().toISOString() },
    ] })));
    const rows = Array.from(container.querySelectorAll('[data-panel="deadlines"] li')).map((li) => li.textContent ?? "");
    expect(rows[0]).toContain("check date unknown, curator");
    expect(rows[0]).not.toContain("checked today");
    expect(rows[1]).toContain("checked today, curator");
  });
});

// ---------------------------------------------------------------------------------------------------
// Finding 46: the Gate
// ---------------------------------------------------------------------------------------------------
describe("finding 46: dismissing the Gate during checkout", () => {
  // The checkout request is settled by hand; honorAbort makes it fail at once when cancelled, like a real request.
  function network(honorAbort: boolean) {
    const checkout = deferred<Response>();
    const checkoutCalls: AbortSignal[] = [];
    vi.stubGlobal("fetch", vi.fn((url: string, init?: RequestInit) => {
      if (url === "/api/public-counts") return Promise.resolve(new Response(JSON.stringify({ founding_seats_remaining: 5 })));
      // P1-M1: the Gate reads the plan state once and shows no price until it has the answer (a member with no plan).
      if (url === "/api/me/plan-state") return Promise.resolve(new Response(JSON.stringify({ paid: false, paused: false, pausedUntil: null })));
      checkoutCalls.push(init!.signal as AbortSignal);
      if (!honorAbort) return checkout.promise;
      return new Promise<Response>((done, fail) => { checkout.promise.then(done); init!.signal!.addEventListener("abort", () => fail(new DOMException("aborted", "AbortError"))); });
    }));
    return { checkout, checkoutCalls, answer: (body: object) => act(async () => { checkout.resolve(new Response(JSON.stringify(body))); await Promise.resolve(); }) };
  }
  const gate = (onNotNow: () => void) => h(Gate, { what: "Readiness Review", reason: "This is a member tool.", onNotNow });
  // A same-page address: jsdom can follow it, so "was the member sent away" can be read from the location.
  const checkoutUrl = () => `${window.location.origin}/#sent-to-checkout`;

  it("Not now is held while the checkout request runs, and works again when it fails", async () => {
    const net = network(false);
    const onNotNow = vi.fn();
    render(gate(onNotNow));
    fireEvent.click(await screen.findByRole("button", { name: "$17 a month" }));
    const notNow = screen.getByRole("button", { name: "Not now" }) as HTMLButtonElement;
    expect(notNow.disabled).toBe(true);
    fireEvent.click(notNow);
    expect(onNotNow).not.toHaveBeenCalled();
    await net.answer({ message: "Checkout did not start." });
    expect(screen.getByRole("alert").textContent).toContain("Checkout did not start.");
    fireEvent.click(screen.getByRole("button", { name: "Not now" }));
    expect(onNotNow).toHaveBeenCalledOnce();
  });

  it("a Gate that has left the screen cancels its request and never sends the member to checkout", async () => {
    const net = network(false);
    const { unmount } = render(gate(vi.fn()));
    fireEvent.click(await screen.findByRole("button", { name: "$17 a month" }));
    unmount();
    expect(net.checkoutCalls[0].aborted).toBe(true);
    // The answer arrives anyway (the cancel came too late for the server).
    await net.answer({ url: checkoutUrl() });
    expect(window.location.hash).toBe("");
  });

  it("a Gate shown again while the first request is still running cannot start a second checkout", async () => {
    const net = network(false);
    const first = render(gate(vi.fn()));
    fireEvent.click(await screen.findByRole("button", { name: "$17 a month" }));
    first.unmount();
    render(gate(vi.fn()));
    fireEvent.click(await screen.findByRole("button", { name: "$77 for six months" }));
    expect(net.checkoutCalls).toHaveLength(1);
    // Once the first request has ended the buttons work again.
    await net.answer({ url: checkoutUrl() });
    expect(window.location.hash).toBe("");
    fireEvent.click(screen.getByRole("button", { name: "$77 for six months" }));
    expect(net.checkoutCalls).toHaveLength(2);
    await flush();
  });

  it("a request that really is cancelled frees the lock at once", async () => {
    const net = network(true);
    const first = render(gate(vi.fn()));
    fireEvent.click(await screen.findByRole("button", { name: "$17 a month" }));
    first.unmount();
    await flush();
    render(gate(vi.fn()));
    fireEvent.click(await screen.findByRole("button", { name: "$17 a month" }));
    expect(net.checkoutCalls).toHaveLength(2);
    // The Gate that is on screen does go to checkout.
    await net.answer({ url: checkoutUrl() });
    expect(window.location.hash).toBe("#sent-to-checkout");
  });
});

// ---------------------------------------------------------------------------------------------------
// Finding 50: Claims
// ---------------------------------------------------------------------------------------------------
describe("finding 50: a long claimant address wraps inside the claim card", () => {
  it("the header column may shrink and its text may break anywhere", async () => {
    const email = `${"a".repeat(60)}@organizers.example.org`;
    vi.stubGlobal("fetch", vi.fn(async () => new Response(JSON.stringify({ claims: [{ id: "c1", events: { name: "TEDxLongName", city: "Leeds", country_code: "GB", event_date: "2027-03-01" }, status: "pending", claimant_name: "Ada", claimant_role: "Organizer", claimant_email: email, official_domain: "organizers.example.org", domain_matches_event: true, proposed_updates: { notes: "x".repeat(120) } }] }))));
    render(h(ClaimsQueue));
    const line = await screen.findByText((text) => text.includes(email));
    expect(line.className).toContain("[overflow-wrap:anywhere]");
    const column = line.parentElement!;
    expect(column.className).toContain("min-w-0");
    expect(column.className).toContain("max-w-full");
    // The domain badge next to it and the proposed values wrap as well.
    expect(screen.getByText(/appears to match/).className).toContain("[overflow-wrap:anywhere]");
    expect(screen.getByText("x".repeat(120)).className).toContain("[overflow-wrap:anywhere]");
  });
});

// ---------------------------------------------------------------------------------------------------
// Findings 51 and 52: Admin Members
// ---------------------------------------------------------------------------------------------------
describe("Admin Members", () => {
  const row: MemberRow = {
    user_id: "u1", email: "m@example.com", display_name: "Mira", role: "member", access: "active", plan: "spark", billing_period: null, founding_price: false,
    trial_ends_at: "2026-12-24T12:00:00Z", plan_ends_at: null, extension_active: false, region: null, stage: "position", path: "apply",
    ideas_locked: 0, prior_stages: 0, applications_sent: 0, ready_applications: 0, credits_this_month: 0, last_activity_at: null, created_at: "2026-12-21T12:00:00Z",
  };
  const table = (over: Partial<Parameters<typeof MembersTable>[0]>) => h(MembersTable, { rows: [row], query: "", selected: null, timeline: [], allowances: {}, ...over });

  it("finding 51: after a refresh with a later server time, an ended trial is no longer shown as active", () => {
    const { rerender } = render(table({ nowIso: "2026-12-24T11:00:00Z" }));
    expect(screen.getByRole("table").textContent).toContain("trial to 24 Dec 2026");
    rerender(table({ nowIso: "2026-12-24T13:00:00Z" }));
    expect(screen.getByRole("table").textContent).not.toContain("trial to");
    // And back, should the trial be extended.
    rerender(table({ nowIso: "2026-12-24T13:00:00Z", rows: [{ ...row, trial_ends_at: "2026-12-27T12:00:00Z" }] }));
    expect(screen.getByRole("table").textContent).toContain("trial to 27 Dec 2026");
  });

  it("finding 51: without a server time the browser's clock is used", async () => {
    render(table({ rows: [{ ...row, trial_ends_at: new Date(Date.now() + 3600_000).toISOString() }] }));
    await waitFor(() => expect(screen.getByRole("table").textContent).toContain("trial to"));
  });

  it("finding 52: a timeline that could not be loaded is not shown as no activity", () => {
    render(table({ selected: "u1", timeline: null, allowances: { outlines_used: 1, outlines_allowed: 3 }, detailError: "Could not load this member's timeline. Refresh to try again." }));
    expect(screen.getByText("The timeline could not be loaded. Refresh to try again.").closest("[role=alert]")).not.toBeNull();
    expect(screen.queryByText("No activity yet.")).toBeNull();
    expect(screen.getByText("outlines: 1 of 3")).toBeTruthy();
  });

  it("finding 52: allowances that could not be loaded are not shown as no usage", () => {
    render(table({ selected: "u1", timeline: [{ at: "2026-12-22T09:00:00Z", kind: "activity", label: "idea_scored" }], allowances: null, detailError: "Could not load this member's allowances. Refresh to try again." }));
    expect(screen.getByText("Allowances could not be loaded. Refresh to try again.").closest("[role=alert]")).not.toBeNull();
    expect(screen.queryByText("No allowance row yet this month.")).toBeNull();
    expect(screen.getByText("idea scored")).toBeTruthy();
  });

  it("finding 52: a member who really has nothing still reads as nothing", () => {
    render(table({ selected: "u1" }));
    expect(screen.getByText("No activity yet.")).toBeTruthy();
    expect(screen.getByText("No allowance row yet this month.")).toBeTruthy();
    expect(screen.queryByRole("alert")).toBeNull();
  });
});
