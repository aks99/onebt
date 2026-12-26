import { describe, expect, it } from "vitest";
import { existsSync, readFileSync } from "node:fs";
import { resolve } from "node:path";
import { rejectedFiles } from "@/lib/catalogue/import";
import { MIN_PACE_RUN_SECONDS, measuredWpm, runPace, runPaceNote } from "@/lib/deliver/rules";
import { readableDate, readableDateTime, readableValue, runLabel } from "@/lib/dates";
import { aiActionLabel, auditActionLabel, auditDetails, auditLookups, auditResource, gateLabel, planLabel, shortId } from "@/lib/admin/labels";
import registry from "../../../packages/prompts/registry.json";

const src = (p: string) => readFileSync(resolve(__dirname, "..", p), "utf8");

describe("favicon (bug 1)", () => {
  it("ships an icon, an Apple icon and a favicon.ico through the app-router file conventions", () => {
    for (const f of ["app/icon.svg", "app/apple-icon.png", "app/favicon.ico"]) expect(existsSync(resolve(__dirname, "..", f)), f).toBe(true);
    const svg = src("app/icon.svg");
    for (const token of ["#0B0A0B", "#D42A1C", "#F6F1EA"]) expect(svg).toContain(token);
    const ico = readFileSync(resolve(__dirname, "..", "app/favicon.ico"));
    expect([ico.readUInt16LE(0), ico.readUInt16LE(2)]).toEqual([0, 1]);   // ICO header
    expect(ico.readUInt16LE(4)).toBeGreaterThanOrEqual(2);                // several sizes
  });
});

describe("rejected CSV uploads (bug 2)", () => {
  const good = { headers: ["tedx_event_id", "name", "event_date", "city", "country"], rows: [] };
  it("names each file whose header row lacks a required column", () => {
    expect(rejectedFiles({ events: good, organizers: null, calls: null })).toEqual([]);
    const r = rejectedFiles({ events: { headers: ["wrong", "header"], rows: [{ wrong: "x", header: "y" }] }, organizers: null, calls: null });
    expect(r).toHaveLength(1);
    expect(r[0]).toMatch(/^events\.csv is missing the column\(s\) .*tedx_event_id/);
    expect(rejectedFiles({ events: good, organizers: { headers: ["nope"], rows: [] }, calls: { headers: [], rows: [] } }).map((x) => x.split(" ")[0])).toEqual(["organizers.csv", "application_calls.csv"]);
  });
  it("the upload action checks the headers before runImport can record a run", () => {
    const a = src("app/(app)/curate/actions.ts");
    const upload = a.slice(a.indexOf("export async function uploadCsv"), a.indexOf("export async function decide"));
    expect(upload.indexOf("rejectedFiles(")).toBeGreaterThan(0);
    expect(upload.indexOf("rejectedFiles(")).toBeLessThan(upload.indexOf("runImport("));
    expect(upload).toContain("no import run was recorded");
  });
});

describe("timer pace for very short runs (bug 3)", () => {
  it("gives no pace for a run too short to measure", () => {
    expect(runPace(129, 3)).toBeNull();                       // was 2,580 wpm
    expect(runPace(1500, MIN_PACE_RUN_SECONDS - 1)).toBeNull();
    expect(runPace(1500, 120)).toBeNull();                    // stopped early: 750 wpm is not a pace
    expect(runPace(1500, 600)).toBe(150);
    expect(runPace(null, 600)).toBeNull();
    expect(runPace(0, 600)).toBeNull();
  });
  it("says so in words instead of printing a number", () => {
    expect(runPaceNote(129, 3)).toBe("too short to measure pace");
    expect(runPaceNote(1500, 120)).toBe("too short to measure pace");
    expect(runPaceNote(1500, 600)).toBe("150 wpm");
    expect(runPaceNote(1500, 6000)).toBe("pace not measured");
    expect(runPaceNote(null, 3)).toBe("");
  });
  it("leaves short runs out of the measured pace", () => {
    const full = { word_count: 1500, duration_s: 600 };
    expect(measuredWpm([full, full, { word_count: 1500, duration_s: 3 }])).toBeNull();
    expect(measuredWpm([full, full, full, { word_count: 1500, duration_s: 3 }])).toBe(150);
  });
  it("the timer screen prints the pace through the rule, not the raw number", () => {
    const t = src("components/deliver/TimerScreen.tsx");
    expect(t).toContain("runPaceNote(r.word_count, r.duration_s)");
    expect(t).not.toContain("${r.wpm} wpm");
  });
});

describe("failed outline generation (bug 4)", () => {
  it("makes the outline row only after the model call succeeded", () => {
    const a = src("app/(app)/write/actions.ts");
    const gen = a.slice(a.indexOf("export async function generateOutline"), a.indexOf("export async function saveOutline"));
    const call = gen.indexOf('runActionForUser<OutlineDoc>("outline"'); const failed = gen.indexOf("if (!r.ok) return r;"); const make = gen.indexOf('sb.from("outlines").upsert(');
    expect(call).toBeGreaterThan(0);
    expect(failed).toBeGreaterThan(call);
    expect(make).toBeGreaterThan(failed);
    // The row is added only when the talk has none: an outline another tab saved in the meantime is left as it is.
    expect(gen).toContain('{ onConflict: "talk_id", ignoreDuplicates: true }');
    expect(gen).not.toContain("setStructure(");
    // The row this call made is removed only while it has no version (it may be shared with another request).
    expect(gen).toContain('if (createdHere) await sb.rpc("delete_outline_if_empty", { p_outline: outlineId });');
    expect(gen).not.toContain('sb.from("outlines").delete()');
  });
});

describe("readable dates on the staff screens (bug 5)", () => {
  it("formats days and timestamps the way member screens do", () => {
    expect(readableDate("2026-12-23")).toBe("23 Dec 2026");
    expect(readableDate("2026-12-23T23:30:00-05:00")).toBe("24 Dec 2026");   // UTC, the same on server and browser
    expect(readableDateTime("2026-12-23T10:47:42.280449+00:00")).toBe("23 Dec 2026, 10:47 UTC");
    expect(readableDate(null)).toBe("");
    expect(readableDate("soon")).toBe("soon");
  });
  it("turns stored date values readable and leaves other text alone", () => {
    expect(readableValue("2027-02-01")).toBe("1 Feb 2027");
    expect(readableValue("open")).toBe("open");
    expect(readableValue("TEDxExample 2027")).toBe("TEDxExample 2027");
    expect(readableValue(0.9)).toBe("0.9");
    expect(readableValue(null)).toBe("");
  });
  it("drops the default run label that only repeats the date", () => {
    expect(runLabel("upload 2026-12-23")).toBe("");
    expect(runLabel("sheet 2026-12-23")).toBe("");
    expect(runLabel("crawler run 14")).toBe("crawler run 14");
  });
  it("the Curator Console no longer formats dates as numbers", () => {
    for (const f of ["app/(app)/curate/page.tsx", "components/curate/CuratorControls.tsx", "components/curate/ClaimsQueue.tsx"]) {
      expect(src(f), f).not.toMatch(/toLocale(Date)?String\("en-GB"\)/);
    }
    expect(src("components/curate/CuratorControls.tsx")).not.toContain('r.event_date ?? "');
  });
});

describe("audit log wording (bug 6)", () => {
  const U = "b39253f4-c8d8-4fca-ba33-72fc399d093b", E = "a640ad6a-4509-4288-8d26-989cc0f16a15", I = "caed4502-f3d3-4bff-a6cd-a51ab139ef0e";
  const names = { users: { [U]: "ash@example.com" }, events: { [E]: "TEDxExample" }, owners: { [I]: "ash@example.com" } };
  it("labels actions in plain words", () => {
    expect(auditActionLabel("set_plan")).toBe("Changed plan");
    expect(auditActionLabel("event.verify")).toBe("Verified an event");
    expect(auditActionLabel("review_fulfilled")).toBe("Marked a review as delivered");
    expect(auditActionLabel("something_new.later")).toBe("Something new later");
  });
  it("names the member or event and keeps the id available", () => {
    expect(auditResource({ resource_type: "membership", resource_id: U }, names)).toEqual({ text: "Membership · ash@example.com", id: U });
    expect(auditResource({ resource_type: "event", resource_id: E }, names)).toEqual({ text: "Event · TEDxExample", id: E });
    expect(auditResource({ resource_type: "idea", resource_id: I }, names)).toEqual({ text: "Idea of ash@example.com", id: I });
    expect(auditResource({ resource_type: "prompt_version", resource_id: "idea_scorecard.v2" }, names).text).toBe("Prompt version · Idea scorecard v2");
    expect(auditResource({ resource_type: "feature_flag", resource_id: "title_workshop" }, names)).toEqual({ text: "Feature flag · title workshop", id: null });
    expect(auditResource({ resource_type: "user", resource_id: "00000000-0000-0000-0000-000000000009" }, names).text).toBe("Member · id 00000000");
    expect(shortId(U)).toBe("b39253f4");
  });
  it("prints details as labelled values with names, dates and plan names", () => {
    expect(auditDetails({ plan: "spark", period: "six_month", founding: false, ends_at: null, note: "" }, names)).toEqual([{ label: "plan", value: "Free" }, { label: "billing period", value: "six month" }, { label: "founding price", value: "no" }]);
    expect(auditDetails({ reviewer_id: U }, names)).toEqual([{ label: "delivered by", value: "ash@example.com" }]);
    expect(auditDetails({ status: "open", deadline: "2027-02-01", note: "" }, names)).toEqual([{ label: "call status", value: "open" }, { label: "deadline", value: "1 Feb 2027" }]);
    expect(auditDetails({ enabled: true }, names)).toEqual([{ label: "state", value: "on" }]);
    expect(auditDetails({ duplicate: E }, names)).toEqual([{ label: "merged duplicate", value: "TEDxExample" }]);
    expect(auditDetails({ override_reason: null }, names)).toEqual([]);
  });
  it("collects the ids to look up by kind", () => {
    const l = auditLookups([{ action: "set_plan", resource_type: "membership", resource_id: U, details: {} }, { action: "event.merge", resource_type: "event", resource_id: E, details: { duplicate: "11111111-1111-1111-1111-111111111111" } }, { action: "idea.lock", resource_type: "idea", resource_id: I, details: null }, { action: "set_flag", resource_type: "feature_flag", resource_id: "prompter", details: { enabled: true } }]);
    expect(l.users).toEqual([U]);
    expect(l.events).toEqual([E, "11111111-1111-1111-1111-111111111111"]);
    expect(l.ideas).toEqual([I]);
  });
  it("the audit page no longer prints raw JSON or raw ids", () => {
    const p = src("app/(app)/admin/audit/page.tsx");
    expect(p).not.toContain("JSON.stringify");
    expect(p).toContain("auditActionLabel(r.action)");
  });
});

describe("one name for the Deliver tab (bug 7)", () => {
  it("phones and desktop both say Deliver", () => {
    const s = src("components/AppShell.tsx");
    expect(s).toContain('label: "DELIVER", short: "Deliver"');
    expect(s).not.toContain('short: "Practice"');
  });
});

describe("admin wording extras", () => {
  it("the free plan is never called spark on screen", () => {
    expect(planLabel("spark")).toBe("Free");
    expect(planLabel(null)).toBe("Free");
    expect(planLabel("founding")).toBe("Founding Member");
    expect(planLabel("regular")).toBe("Member");
    for (const f of ["components/admin/MembersTable.tsx", "app/(app)/admin/page.tsx", "app/(app)/admin/billing/page.tsx", "app/(app)/admin/reports/page.tsx"]) {
      const s = src(f);
      expect(s, f).toContain("planLabel(");
      expect(s, f).not.toMatch(/[>`]spark |\{r\.plan \?\? "spark"\}/);
    }
  });
  it("every AI action in the registry has a readable name", () => {
    for (const key of Object.keys((registry as any).actions)) {
      const label = aiActionLabel(key);
      expect(label, key).not.toContain("_");
      expect(label[0], key).toBe(label[0].toUpperCase());
    }
    expect(aiActionLabel("brief_completeness")).toBe("Idea Brief completeness check");
    expect(aiActionLabel("not_in_the_list")).toBe("Not in the list");
    expect(gateLabel("brief_minimum")).toBe("Idea Brief saved (500 characters)");
    expect(src("components/admin/AiSettings.tsx")).toContain("aiActionLabel(a.key)");
  });
});
