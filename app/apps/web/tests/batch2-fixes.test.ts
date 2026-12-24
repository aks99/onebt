import { afterEach, describe, expect, it, vi } from "vitest";
import { safeHttpUrl } from "@/lib/security/safeUrl";
import { currentPeriodStart } from "@/lib/allowances";
import { validateStage } from "@/lib/find/priorStages";
import { validateInterviewPrep, validateOneSheet, validateOrganizerResearch, validateStageLadder } from "@/lib/phase2b/validators";
import { callPhase2bAi } from "@/lib/phase2b-client";
import { postAi } from "@/lib/phase2-client";

afterEach(() => vi.unstubAllGlobals());

describe("#66 safeHttpUrl", () => {
  it("allows http and https URLs and trims whitespace", () => {
    expect(safeHttpUrl("  https://example.org/apply  ")).toBe("https://example.org/apply");
    expect(safeHttpUrl("http://example.org")).toBe("http://example.org/");
  });

  it("rejects dangerous or malformed URLs", () => {
    expect(safeHttpUrl("javascript:alert(1)")).toBeNull();
    expect(safeHttpUrl("data:text/html,<h1>x</h1>")).toBeNull();
    expect(safeHttpUrl("vbscript:msgbox(1)")).toBeNull();
    expect(safeHttpUrl("not a url")).toBeNull();
    expect(safeHttpUrl("")).toBeNull();
    expect(safeHttpUrl(null)).toBeNull();
  });
});

describe("#32 currentPeriodStart", () => {
  it("returns the first day of the UTC billing month", () => {
    expect(currentPeriodStart(new Date("2026-01-31T23:59:59Z"))).toBe("2026-01-01");
    expect(currentPeriodStart(new Date("2026-12-01T00:00:00Z"))).toBe("2026-12-01");
  });
});

describe("#68 validateStage numeric guards", () => {
  const base = { month: null, year: null, city: "", countryCode: null, organization: "Local Library", audienceSize: null, topic: "Better public meetings", resultLine: "", link: "" };

  it("rejects NaN and non-integer year or audienceSize", () => {
    expect(validateStage({ ...base, year: Number.NaN }).year).toBeTruthy();
    expect(validateStage({ ...base, year: 2025.5 }).year).toBeTruthy();
    expect(validateStage({ ...base, audienceSize: Number.NaN }).audienceSize).toBeTruthy();
    expect(validateStage({ ...base, audienceSize: 12.5 }).audienceSize).toBeTruthy();
    expect(validateStage({ ...base, month: Number.NaN }).month).toBeTruthy();
  });

  it("accepts valid integer values", () => {
    expect(validateStage({ ...base, month: 6, year: 2026, audienceSize: 120 })).toEqual({});
  });
});

describe("#69 Phase 2B validators", () => {
  it("trims email and URL before validating in validateOneSheet", () => {
    const res = validateOneSheet({ contact_email: "  speaker@example.org  ", contact_website: "  https://example.org  " });
    expect(res?.contact_email).toBe("speaker@example.org");
    expect(res?.contact_website).toBe("https://example.org");
  });

  it("trims source_url and requires event_name in validateOrganizerResearch", () => {
    expect(validateOrganizerResearch({ event_name: "   " })).toBeNull();
    expect(validateOrganizerResearch({ event_name: "TEDxTest", source_url: "  https://example.org/info  " })?.source_url).toBe("https://example.org/info");
  });

  it("enforces status allowlist in validateStageLadder while defaulting missing status", () => {
    expect(validateStageLadder({ steps: [{ stage_type: "podcast" }] })?.[0].status).toBe("suggested");
    expect(validateStageLadder({ steps: [{ stage_type: "podcast", status: "done" }] })?.[0].status).toBe("done");
    expect(validateStageLadder({ steps: [{ stage_type: "podcast", status: "bogus" }] })).toBeNull();
  });

  it("allows null application_id in validateInterviewPrep", () => {
    expect(validateInterviewPrep({ question: "Why you?", application_id: null })).toEqual({
      question: "Why you?",
      answer: "",
      feedback: {},
    });
    expect(validateInterviewPrep({ question: "Why you?", application_id: "not-a-uuid" })).toBeNull();
  });
});

describe("#35 AI helpers propagate linterRan and flags", () => {
  const sampleFlags = [{ rule: "R1", quote: "my course", why: "Reads as selling.", fix: "my work" }];

  it("callPhase2bAi keeps linterRan and flags when returned", async () => {
    vi.stubGlobal("fetch", vi.fn(async () => ({ ok: true, status: 200, json: async () => ({ output: { steps: [] }, linterRan: false, flags: sampleFlags }) })));
    const r = await callPhase2bAi("stage_ladder", "t1", {});
    expect(r).toEqual({ ok: true, data: { steps: [] }, linterRan: false, flags: sampleFlags });
  });

  it("postAi keeps linterRan and flags when returned", async () => {
    vi.stubGlobal("fetch", vi.fn(async () => ({ ok: true, status: 200, json: async () => ({ output: { clips: [] }, linterRan: true, flags: sampleFlags }) })));
    const r = await postAi("clip_plan", "t1", {});
    expect(r).toEqual({ ok: true, output: { clips: [] }, linterRan: true, flags: sampleFlags });
  });
});
