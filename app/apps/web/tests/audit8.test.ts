import { describe, expect, it } from "vitest";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { normalizePackFields, pitchScriptText, prefill, fieldsForEvent } from "@/lib/pipeline/formMapper";
import { datePlan, dueNow, isDatedWhen, normalizeWhen, whenLabel, type PlanItem } from "@/lib/amplify/rules";
import { MIN_RUN_THROUGH_SECONDS, isRunThrough } from "@/lib/deliver/rules";
import { isRejectedRun, nothingImportable, rejectedFiles } from "@/lib/catalogue/import";
import { outputSchema } from "@onebigtalk/prompts";

const src = (p: string) => readFileSync(join(__dirname, "..", p), "utf8");

describe("Pitch Pack video script (audit 8)", () => {
  it("the prompt returns the script as three timed parts", () => {
    const s = outputSchema("pitch_pack") as any;
    expect(s.properties.pitch_video_script_90s.type).toBe("object");
  });
  it("turns the three parts into one text in spoken order", () => {
    expect(pitchScriptText({ why_you_60_90: "C.", idea_0_30: "A.", why_it_matters_30_60: "B." })).toBe("A.\n\nB.\n\nC.");
    expect(pitchScriptText("already text")).toBe("already text");
    expect(pitchScriptText(null)).toBe("");
    expect(pitchScriptText({ idea_0_30: "A.", why_it_matters_30_60: "", why_you_60_90: 3 })).toBe("A.");
  });
  it("normalizes a saved pack without touching its other fields", () => {
    const f = normalizePackFields({ one_sentence: "x", titles: ["a"], pitch_video_script_90s: { idea_0_30: "A", why_it_matters_30_60: "B", why_you_60_90: "C" } } as any);
    expect(typeof f.pitch_video_script_90s).toBe("string");
    expect(f.one_sentence).toBe("x");
    expect(normalizePackFields(null as any)).toEqual({});
    expect(() => prefill(fieldsForEvent(null), f as any)).not.toThrow();
  });
  it("the page, the save and the reset all read the normalized pack", () => {
    expect(src("app/(app)/find/pitch/page.tsx")).toContain("normalizePackFields(pack.fields)");
    expect(src("app/(app)/find/pitch/actions.ts")).toContain("ai_fields: aiFields");
  });
});

describe("launch plan dates (audit 8)", () => {
  it("keeps calendar days and relative days, and never prints Invalid Date for other words", () => {
    expect(normalizeWhen("2027-03-01")).toBe("2027-03-01");
    expect(normalizeWhen("Around 2027-03-01 (Monday)")).toBe("2027-03-01");
    expect(normalizeWhen("Launch day")).toBe("launch day");
    expect(normalizeWhen("launch day +2")).toBe("launch day + 2");
    expect(normalizeWhen("T-7")).toBe("launch day - 7");
    expect(normalizeWhen("3 days before launch")).toBe("launch day - 3");
    expect(normalizeWhen("the week before the event")).toBe("the week before the event");
    expect(whenLabel("the week before the event")).toBe("the week before the event");
    expect(whenLabel("2027-03-01")).toBe("Mon 1 Mar");
    expect(whenLabel("2027-13-45")).not.toContain("Invalid");
    expect(isDatedWhen("2027-13-45")).toBe(false);
  });
  it("only a calendar day can be due, and relative days still get dated from the launch day", () => {
    const items: PlanItem[] = [{ when: "2026-12-01", text: "a", phase: "pre" }, { when: "soon", text: "b", phase: "pre" }, { when: "launch day + 2", text: "c", phase: "launch" }] as any;
    expect(dueNow(items, "2026-12-23").map((i) => i.text)).toEqual(["a"]);
    expect(datePlan(items, "2027-01-04").find((i) => i.text === "c")!.when).toBe("2027-01-06");
  });
});

describe("a run of a few seconds is not a run-through (audit 8)", () => {
  it("uses a 30-second floor", () => {
    expect(MIN_RUN_THROUGH_SECONDS).toBe(30);
    expect(isRunThrough(3)).toBe(false); expect(isRunThrough(29)).toBe(false); expect(isRunThrough(30)).toBe(true); expect(isRunThrough(Number.NaN)).toBe(false);
  });
  it("readiness on Today reads the last run-through, and the timer marks short runs", () => {
    expect(src("lib/talks.ts")).toContain('.gte("duration_s", MIN_RUN_THROUGH_SECONDS)');
    const t = src("components/deliver/TimerScreen.tsx");
    expect(t).toContain("!isRunThrough(r.duration_s) ? TOO_SHORT_RUN_NOTE");
    expect(t).not.toContain("too short to measure your pace");
  });
});

describe("imports that could import nothing (audit 8)", () => {
  const good = { headers: ["tedx_event_id", "event_name", "start_date", "city", "country_code"], rows: [] };
  const bad = { headers: ["wrong", "header"], rows: [] };
  it("a sync whose tabs are all wrong imports nothing; one wrong tab does not stop the others", () => {
    expect(nothingImportable({ events: bad, organizers: bad, calls: null })).toBe(true);
    expect(nothingImportable({ events: bad, organizers: null, calls: null })).toBe(true);
    expect(nothingImportable({ events: good, organizers: bad, calls: null })).toBe(false);
    expect(nothingImportable({ events: null, organizers: null, calls: null })).toBe(false);
    expect(rejectedFiles({ events: bad, organizers: null, calls: null }, { events: 'the "events" tab', organizers: "o", calls: "c" })[0]).toMatch(/^the "events" tab is missing the column\(s\) tedx_event_id/);
    expect(src("lib/catalogue/sync.ts")).toContain("if (nothingImportable(input))");
  });
  it("an old rejected run is recognised and is never the latest run", () => {
    expect(isRejectedRun({ rows_total: 0, report: { columnProblems: ["events tab: missing tedx_event_id"] } })).toBe(true);
    expect(isRejectedRun({ rows_total: 0, report: { columnProblems: ["events tab: ignored columns foo"] } })).toBe(false);
    expect(isRejectedRun({ rows_total: 4, report: { columnProblems: ["organizers tab: missing organizer_id"] } })).toBe(false);
    expect(isRejectedRun({ rows_total: 0, report: null })).toBe(false);
    expect(src("app/(app)/curate/page.tsx")).toContain("find((r) => !isRejectedRun(r))");
  });
});

describe("clips, quotes and article get their text on the server (audit 8)", () => {
  it("the route builds {{text}} from the member's saved rows", () => {
    const r = src("app/api/ai/[action]/route.ts");
    expect(r).toContain("talkSourceVars(db, action, body.talkId, body.vars)");
    expect(r).toContain("SCRIPT_NOT_LOCKED");
  });
});

describe("saved work comes back (audit 8)", () => {
  it("onboarding shows the saved paste, and the application shows its saved personalization", () => {
    expect(src("app/onboarding/page.tsx")).toContain("initialText={pasted}");
    expect(src("app/(app)/find/applications/[appId]/page.tsx")).toContain("savedVariant={savedVariant}");
  });
});

describe("Today and Journey read the real state (audit 8)", () => {
  it("the final outline is looked up through its outline, not a talk_id column that does not exist", () => {
    const t = src("lib/talks.ts");
    expect(t).toContain('.eq("outlines.talk_id", talk.id)');
    expect(t).not.toMatch(/from\("outline_versions"\)\.select\("id"\)\.eq\("talk_id"/);
  });
  it("never recommends a screen that is not built", async () => {
    const { nextBestAction: recommend } = await import("@/lib/journey/recommender");
    const soon = new Date(Date.now() + 5 * 86400000).toISOString().slice(0, 10);
    const r = recommend({ path: "invited", stage: "perform", ideaCount: 0, ideaLocked: true, dossierChars: 900, trackedEvents: 0, applications: [], priorStages: 0, briefChars: 900, outlineFinal: true, scriptLocked: true, fitToTime: true, beatsMastered: 3, beatsTotal: 3, beatsDue: 0, eventDate: soon, published: false, launchSteps: 0, weekCompleted: 0, weekTarget: 3, weekPaused: false, lastActivityAt: null } as any);
    expect(r.href).toBe("/deliver/timer");
    expect(src("lib/journey/recommender.ts")).not.toContain('href: "/deliver/event-day"');
    expect(src("app/(app)/journey/page.tsx")).not.toContain("/deliver/event-day");
  });
});

describe("re-importing an unverified event (audit 8)", () => {
  it("does not raise the app's own needs_review flag as a pending change", async () => {
    const { diffRecords, EVENT_FIELDS } = await import("@/lib/catalogue/diff");
    const stored = { name: "TEDxSample", city: "Bristol", needs_review: true, confidence: null } as any;
    const incoming = { name: "TEDxSample", city: "Bristol", needs_review: false, confidence: null, curator_verified: false } as any;
    const raw = diffRecords("event", "k1", incoming, stored, EVENT_FIELDS as any, false);
    expect(raw.map((i) => i.field)).toContain("needs_review");            // the plain differ would report it
    expect(src("lib/catalogue/import.ts")).toContain('.filter(ownFlag(e))'); // the import leaves it out for unverified rows
  });
});
