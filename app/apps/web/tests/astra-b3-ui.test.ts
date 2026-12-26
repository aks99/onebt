import { createElement, Fragment } from "react";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { ApplicationDetail, type AppDetail, type AppEvent } from "@/components/pipeline/ApplicationDetail";
import { PitchStudio, type PackRow } from "@/components/pipeline/PitchStudio";
import { DEFAULT_FORM_FIELDS } from "@/lib/pipeline/formMapper";
import type { Readiness } from "@/lib/pipeline/rules";

// ASTRA audit, Batch 3, what the member sees: the free Pitch Pack button (ASTRA-14), the prefill wording where an
// organizer prohibits AI (ASTRA-17), live authorship (ASTRA-18) and a readiness panel that never shows a pass the
// database has withdrawn (ASTRA-19).

// react-dom has no type declarations in this workspace, and this one function is all that is used.
const reactDomServer = "react-dom/server";
const { renderToStaticMarkup } = (await import(/* @vite-ignore */ reactDomServer)) as { renderToStaticMarkup(node: unknown): string };

vi.mock("next/navigation", () => ({ useRouter: () => ({ refresh: () => undefined, push: () => undefined, replace: () => undefined }) }));
vi.mock("next/link", () => ({ default: ({ href, children, className }: { href: string; children: unknown; className?: string }) => createElement("a", { href, className }, children as never) }));
vi.mock("@/app/(app)/find/applications/actions", () => ({}));
vi.mock("@/app/(app)/find/pitch/actions", () => ({}));

beforeEach(() => { vi.stubGlobal("React", { createElement, Fragment }); });   // the test transform compiles JSX to React.createElement

const scores = (levels: number[]) => levels.map((level, i) => ({ criterion: i + 1, level: level as 1 | 2 | 3 | 4, reason: "Quoted words earned this level." }));
const passing: Readiness = { scores: scores([3, 3, 3, 3, 3, 3, 3, 3]), gate_passed: true, linter: { flags: [], blocking: false }, rewrites: [{ field: "bio", text: "A rewritten bio." }], organizer_eyes: "A clear idea." };
const ownBio = "I run night shifts in Pune and wrote the stop rule our theatre uses.";
const app = (patch: Partial<AppDetail> = {}): AppDetail => ({
  id: "a1", status: "drafting", answers: { bio: ownBio }, answer_sources: { bio: "user" }, ai_originals: {}, research_answers: null, readiness: null, readiness_passed: false,
  applied_at: null, follow_up_at: null, follow_up_sent_at: null, follow_up_draft: null, decision_date: null, no_enquiries: false, outcome: null, outcome_at: null, outcome_reason: null,
  event_date: null, notes: null, authorship: null, counts_toward_100: false, stale: false, feedback_requested_at: null, ...patch,
});
const ev = (patch: Partial<AppEvent> = {}): AppEvent => ({ id: "e1", name: "TEDxPune", city: "Pune", country_code: "IN", theme: null, form_url: null, application_deadline: null, ai_policy: "allowed", ai_policy_snippet: null, talk_length_target: null, local_connection_required: null, pitch_video_required: null, expired: false, ...patch });
const detail = (a: AppDetail, e: AppEvent = ev()) => renderToStaticMarkup(createElement(ApplicationDetail, { app: a, ev: e, fields: DEFAULT_FORM_FIELDS, hasPack: true, tailoredLeft: 3, hasMemberAccess: true }));
// The readiness card, from its heading to the next card.
const readinessCard = (html: string) => html.slice(html.indexOf(">Readiness</h2>"), html.indexOf(">Dates</h2>"));

describe("ASTRA-19 the readiness panel", () => {
  it("shows no pass when the stored pass is gone, even with a retained rubric that would pass", () => {
    const card = readinessCard(detail(app({ status: "applied", readiness: passing, readiness_passed: false })));
    expect(card).not.toContain(">passes<");
    expect(card).toContain(">check again<");
    expect(card).toContain("These scores are from an earlier version of your answers. Run the Readiness Review again.");
  });
  it("treats no stored result as not checked", () => {
    const html = detail(app({ readiness: null, readiness_passed: false }));
    const card = readinessCard(html);
    expect(card).not.toContain(">passes<"); expect(card).not.toContain(">not ready yet<");
    expect(card).toContain("Eight criteria from the application rubric.");
    expect(html).toContain("Run the Readiness Review first. You can still tick the box; it will not count toward your 100.");
    expect(html).not.toContain(">Move to Ready<");
  });
  it("shows the pass, and the way to Ready, only with the stored pass", () => {
    const html = detail(app({ readiness: passing, readiness_passed: true }));
    expect(readinessCard(html)).toContain(">passes<");
    expect(html).toContain(">Move to Ready<");
    expect(html).not.toContain("it will not count toward your 100");
    expect(readinessCard(detail(app({ readiness: { ...passing, scores: scores([2, 3, 3, 3, 3, 3, 3, 3]) }, readiness_passed: false })))).toContain(">not ready yet<");
  });
});

describe("ASTRA-17 where the organizer prohibits AI drafting", () => {
  it("the prefill button says it copies only what the member wrote, and no AI suggestion is offered", () => {
    const html = detail(app({ readiness: passing, readiness_passed: true }), ev({ ai_policy: "prohibited", ai_policy_snippet: "No AI-written applications" }));
    expect(html).toContain("Fill empty fields from the parts of my Pitch Pack I wrote");
    expect(html).not.toContain("Fill empty fields from my Pitch Pack");
    expect(html).not.toContain("Draft answers for this event with our system");
    expect(html).not.toContain("Suggested rewrites");
    expect(html).toContain("Drafting tools are off inside this application.");
  });
  it("elsewhere the usual prefill and personalization are offered", () => {
    const html = detail(app());
    expect(html).toContain("Fill empty fields from my Pitch Pack");
    expect(html).toContain("Draft answers for this event with our system");
    expect(html).toContain("Uses 1 of your 3 remaining tailored applications this month. Nothing is changed until you accept a field.");
  });
});

describe("ASTRA-18 the authorship shown on the page is worked out from the answers", () => {
  it("ignores a stored value and shows the member's own writing as theirs", () => {
    expect(detail(app({ authorship: { your_words_pct: 0 } }))).toContain("Your words: 100%");
    const kept = "Checklists fail when juniors cannot stop the room";
    expect(detail(app({ answers: { one_sentence: kept }, answer_sources: { one_sentence: "llm" }, ai_originals: { one_sentence: kept }, authorship: { your_words_pct: 100 } }))).toContain("Your words: 0%");
    expect(detail(app({ answers: {}, answer_sources: {} }))).not.toContain("Your words:");
  });
});

describe("ASTRA-14 the free plan's one Pitch Pack", () => {
  const pack: PackRow = { id: "p1", version: 1, stale: false, created_at: "2026-11-01T12:00:00Z", pitch_kit: null, field_sources: {}, ai_fields: {}, fields: { one_sentence: "Checklists fail without a stop rule" } };
  const button = (html: string, label: string) => html.match(new RegExp(`<button[^>]*>(?:<[^>]*>)*${label}`))?.[0] ?? "";
  const studio = (packsLeft: number | null, p: PackRow | null = pack) => renderToStaticMarkup(createElement(PitchStudio, { pack: p, hasLockedIdea: true, hasSample: true, packsLeft }));
  it("Draft again is disabled for a free member who has used it, and the pack stays on the page", () => {
    const html = studio(0);
    expect(button(html, "Draft again")).toContain(' disabled=""');
    expect(html).toContain("Free plan: one draft. Members draft again as often as they like.");
    expect(html).toContain("Checklists fail without a stop rule");
  });
  it("a member, and a free member with the one pack still to use, can generate", () => {
    expect(button(studio(null), "Draft again")).toMatch(/^<button(?![^>]* disabled="")[^>]*>/);
    expect(button(studio(1, null), "Draft my Pitch Pack with our system")).toMatch(/^<button(?![^>]* disabled="")[^>]*>/);
  });
});
