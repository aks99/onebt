import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { keepKnownSplit, splitBeats, verifyBeats, type EarlierBeat } from "@/lib/deliver/rules";
import { FieldAutosave } from "@/lib/pipeline/autosave";
import { callIsOpenNow } from "@/components/events/EventCard";
import type { ScriptDoc } from "@/lib/write/rules";

// Fable 5.2 Max audit: checks on the places where two fixes meet.
const read = (p: string) => readFileSync(new URL(`../${p}`, import.meta.url), "utf8");

describe("P2-M4: an unchanged section is split the way it was", () => {
  const section = (id: string, text: string) => ({ id, kind: "idea", title: id, text, target_seconds: 30, target_words: 60, covered_point_ids: [], uncovered: [] });
  const doc = { sections: [section("s1", "One line stays. Two lines stay."), section("s2", "This line is new now.")] } as unknown as ScriptDoc;
  const beat = (order: number, section_id: string, text: string) => ({ order, section_id, text, first_words: text.split(" ")[0], purpose: "idea", target_seconds: 5 });
  const old: EarlierBeat[] = [{ ...beat(1, "s1", "One line stays."), version: 3 }, { ...beat(2, "s1", "Two lines stay."), version: 3 }, { ...beat(3, "s2", "This line was old."), version: 3 }];
  it("takes the earlier split for it and the new one for the rest", () => {
    const got = keepKnownSplit(doc, [beat(1, "s1", "One line stays. Two lines stay."), beat(2, "s2", "This line is new now.")], old);
    expect(got.map((b) => [b.order, b.text])).toEqual([[1, "One line stays."], [2, "Two lines stay."], [3, "This line is new now."]]);
    expect(verifyBeats(doc, got).ok).toBe(true);
  });
  it("prefers the newest version that still matches, and leaves beats that name no section alone", () => {
    const older = [{ ...beat(1, "s1", "One line stays. Two lines stay."), version: 1 }];
    expect(keepKnownSplit(doc, splitBeats(doc), [...older, ...old])[0].text).toBe("One line stays.");
    const loose = [{ ...beat(1, "", "One line stays. Two lines stay. This line is new now.") }];
    expect(keepKnownSplit(doc, loose, old)).toBe(loose);
  });
});

describe("P2-L8: text typed while a save is being refused", () => {
  it("is tried once itself, and a refusal still never loops", async () => {
    const sent: string[] = []; let release: (v: { ok: boolean }) => void = () => {};
    const s = new FieldAutosave({ delayMs: 1, setTimer: () => 1, clearTimer: () => {}, save: (_k, v) => { sent.push(v); return v === "a" ? new Promise((r) => { release = r; }) : Promise.resolve({ ok: false }); } });
    s.change("k", "a", ""); const first = s.flush("k");
    s.change("k", "ab", ""); release({ ok: false }); await first;
    expect(sent).toEqual(["a", "ab"]); expect(s.dirty()).toBe(true); expect(s.failed()).toBe(true);
  });
});

describe("P2-M1: reopening an application that had passed", () => {
  it("does not write the readiness column, which a member may not change; the database clears it", () => {
    const actions = read("app/(app)/find/applications/actions.ts");
    expect(actions.slice(actions.indexOf("export async function reopenApplication"))).not.toContain("readiness_passed:");
    expect(read("../../packages/db/supabase/migrations/0038_fable_phase1_2_fixes.sql")).toContain("reopened boolean := old.status = 'withdrawn'");
  });
});

describe("P2-H1: the watch button and the daily job agree on what open means", () => {
  it("open or rolling, not past the deadline, not cancelled", () => {
    const on = (application_status: string, application_deadline: string | null = null, expired = false) => callIsOpenNow({ application_status, application_deadline, expired }, "2026-12-25");
    expect([on("open"), on("rolling"), on("open", "2026-12-25"), on("open", "2026-12-24"), on("closed"), on("announced"), on("stale"), on("open", null, true)]).toEqual([true, true, true, false, false, false, false, false]);
  });
});
