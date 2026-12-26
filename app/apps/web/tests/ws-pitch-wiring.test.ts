// @vitest-environment jsdom
import React from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { act, cleanup, fireEvent, render, screen } from "@testing-library/react";

// The Pitch Pack and the bio updater with the speaker workspace: whose words a saved box holds, the versions kept on
// every save, the positioning block in two prompts, and the screen's new parts. The database is a small in-memory stand-in.

type Row = Record<string, any>;
const world = vi.hoisted(() => ({
  tables: {} as Record<string, Row[]>,
  failOn: {} as Record<string, string>,
  seq: 0,
  gate: null as Promise<void> | null,
  ai: vi.fn(),
  polish: vi.fn(),
  refresh: () => {},
}));

function client() {
  const builder = (name: string) => {
    const rows = (world.tables[name] ??= []);
    let op = "select"; let payload: any; let one = false; let max = Infinity; const filters: ((r: Row) => boolean)[] = []; const sorts: [string, boolean][] = [];
    const q: any = {
      select: () => q,
      eq: (c: string, v: unknown) => { filters.push((r) => r[c] === v); return q; },
      neq: (c: string, v: unknown) => { filters.push((r) => r[c] !== v); return q; },
      in: (c: string, v: unknown[]) => { filters.push((r) => v.includes(r[c])); return q; },
      not: (c: string, _o: string, v: unknown) => { filters.push((r) => (r[c] ?? null) !== v); return q; },
      order: (c: string, o?: { ascending?: boolean }) => { sorts.push([c, o?.ascending !== false]); return q; },
      limit: (n: number) => { max = n; return q; },
      maybeSingle: () => { one = true; return q; },
      insert: (p: any) => { op = "insert"; payload = p; return q; },
      update: (p: any) => { op = "update"; payload = p; return q; },
      then: (a: any, b: any) => (async () => {
        // The first save of a pack waits here when a test holds it, to see what happens while it is in flight.
        if (op === "update" && name === "pitch_packs" && world.gate) { const g = world.gate; world.gate = null; await g; }
        return run();
      })().then(a, b),
    };
    const run = () => {
      const failure = world.failOn[`${name}.${op}`];
      if (failure) return { data: null, error: { message: failure } };
      const hit = () => rows.filter((r) => filters.every((f) => f(r)));
      let out: Row[];
      if (op === "insert") { const r = { id: `${name}-${++world.seq}`, created_at: `2026-12-25T10:00:${String(world.seq).padStart(2, "0")}Z`, ...payload }; rows.push(r); out = [r]; }
      else if (op === "update") { out = hit(); out.forEach((r) => Object.assign(r, payload)); }
      else {
        out = hit();
        for (const [c, asc] of [...sorts].reverse()) out = [...out].sort((a, b) => (a[c] < b[c] ? -1 : a[c] > b[c] ? 1 : 0) * (asc ? 1 : -1));
        out = out.slice(0, max);
      }
      const copy = op === "select" ? JSON.parse(JSON.stringify(out)) : out;   // a read is a copy, as over the network
      return { data: one ? copy[0] ?? null : copy, error: null, count: out.length };
    };
    return q;
  };
  return {
    from: builder,
    rpc: async (name: string) => (name === "has_member_access" || name === "has_paid_member_access" ? { data: true, error: null } : name === "next_pitch_pack_version" ? { data: 2, error: null } : { data: null, error: null }),
  };
}

vi.mock("next/cache", () => ({ revalidatePath: vi.fn() }));
vi.mock("next/link", async () => (await import("./helpers/tour-mocks")).createNextLinkMock());
vi.mock("next/navigation", () => ({ useRouter: () => ({ refresh: () => world.refresh(), push: vi.fn(), replace: vi.fn() }), redirect: vi.fn() }));
vi.mock("@/lib/errors/report", () => ({ reportError: vi.fn() }));
vi.mock("@/lib/supabase/server", () => ({ currentUser: async () => ({ id: "u1" }), supabaseServer: async () => client() }));
vi.mock("@/lib/talks", () => ({ currentTalk: async () => ({ id: "t1" }) }));
vi.mock("@/lib/ai/server", () => ({
  attemptToken: () => "attempt", complianceNotice: () => null, generationId: () => "gen", replacingAttempt: () => "attempt", profileText: (p: unknown) => (p ? "PROFILE" : ""),
  runActionForUser: (...a: unknown[]) => world.ai(...a),
}));
vi.mock("@/lib/workspace/generate", () => ({ runMemberGeneration: vi.fn() }));
vi.mock("@/app/(app)/find/idea-lab/actions", () => ({ updateIdeaField: vi.fn(async () => ({ ok: true })) }));
vi.mock("@/app/(app)/find/promise/actions", () => ({ saveSentence: vi.fn(async () => ({ ok: true })), suggestSentence: vi.fn() }));
vi.mock("@/lib/workspace/field-actions", async (orig) => ({ ...(await orig<typeof import("@/lib/workspace/field-actions")>()), polishField: (...a: unknown[]) => world.polish(...a) }));

import { generatePack, resetPackField, updatePackField } from "@/app/(app)/find/pitch/actions";
import { updateBio } from "@/app/(app)/amplify/actions";
import { restoreVersion } from "@/lib/workspace/field-actions";
import { recordFieldVersion } from "@/lib/workspace/fields";
import { TEMPLATES } from "@/lib/workspace/sentences";
import { withPositioning } from "@/lib/workspace/positioningBlock";
import { inputChars } from "@/lib/ai/runAiAction";
import PitchPage from "@/app/(app)/find/pitch/page";
import { POSITIONING_HEADING } from "@/lib/workspace/positioning";
import { fieldsForEvent, prefill } from "@/lib/pipeline/formMapper";
import { PitchStudio, type PackRow } from "@/components/pipeline/PitchStudio";

const h = React.createElement;
const sb = () => client() as any;
const versions = (key = "pitch.bio_150") => (world.tables.field_versions ?? []).filter((v) => v.field_key === key).sort((a, b) => (a.created_at < b.created_at ? -1 : 1));
const pack = () => world.tables.pitch_packs[0];
const flush = () => act(async () => { for (let i = 0; i < 40; i++) await Promise.resolve(); });
const OLD = "A bio the system wrote for the speaker, long enough to polish.";
const MINE = "A bio the speaker wrote on their own, long enough to polish.";
const SENTENCE = "I help nurses speak up so that patients are safer.";

function seedPack(over: Row = {}) {
  world.tables.pitch_packs = [{ id: "p1", user_id: "u1", talk_id: "t1", version: 1, fields: { bio_150: OLD }, ai_fields: { bio_150: OLD }, field_sources: { bio_150: "llm" }, updated_at: "u0", stale: false, pitch_kit: null, ...over }];
}
function seedGeneration() {
  world.tables.ideas = [{ id: "i1", talk_id: "t1", status: "locked", title_working: "T", throughline: "One idea" }];
  world.tables.profiles = [{ user_id: "u1", display_name: "Maya" }];
  world.ai.mockImplementation(async () => ({ ok: true, result: { output: { one_sentence: "Fresh claim.", bio_150: "A fresh system bio." }, flags: [] } }));
}
const profileSent = () => (world.ai.mock.calls.at(-1)![1] as { vars: { profile: string } }).vars.profile;
const sentenceRow = (over: Row = {}) => ({ talk_id: "t1", key: "promise", sentence: SENTENCE, complete: true, ...over });

beforeEach(() => {
  vi.stubGlobal("React", React);
  world.tables = { talks: [{ id: "t1", user_id: "u1" }], feature_flags: [{ key: "workspace_v2", enabled: true }] };
  world.failOn = {}; world.seq = 0; world.gate = null; world.ai.mockReset(); world.polish.mockReset(); world.refresh = () => {};
});
afterEach(() => { cleanup(); vi.unstubAllGlobals(); });

describe("the positioning block in the pitch pack prompt", () => {
  it("is the same prompt without sentences, with the switch off, and when the new tables cannot be read", async () => {
    seedGeneration();
    expect((await generatePack("warmer")).ok).toBe(true);
    const plain = profileSent();
    expect(plain).toBe("PROFILE\nSteer from the speaker: warmer");

    world.tables.talk_sentences = [sentenceRow()];
    world.tables.feature_flags = [{ key: "workspace_v2", enabled: false }];
    await generatePack("warmer");
    expect(profileSent()).toBe(plain);

    world.tables.feature_flags = [{ key: "workspace_v2", enabled: true }];
    world.failOn["talk_sentences.select"] = "relation does not exist";
    world.failOn["story_bank.select"] = "column story_type does not exist";
    expect((await generatePack("warmer")).ok).toBe(true);
    expect(profileSent()).toBe(plain);
  });
  it("carries the saved sentences and core stories after the steer line", async () => {
    seedGeneration();
    world.tables.talk_sentences = [sentenceRow(), sentenceRow({ key: "hook", sentence: "Half done [blank]", complete: false })];
    world.tables.story_bank = [{ talk_id: "t1", title: "The night shift", takeaway: "Speak early", story_type: "origin", created_at: "1" }, { talk_id: "t1", title: "Loose note", takeaway: "x", story_type: null, created_at: "2" }];
    await generatePack("warmer");
    const p = profileSent();
    expect(p.startsWith("PROFILE\nSteer from the speaker: warmer\n" + POSITIONING_HEADING)).toBe(true);
    expect(p).toContain(`Speaker Promise: ${SENTENCE}`);
    expect(p).toContain("- The night shift: Speak early");
    expect(p).not.toContain("Half done");
    expect(p).not.toContain("Loose note");
  });
  it("is the same for the bio updater", async () => {
    world.tables.ideas = [{ id: "i1", talk_id: "t1", status: "locked", title_working: "T" }];
    world.tables.profiles = [{ user_id: "u1", display_name: "Maya" }];
    world.ai.mockImplementation(async () => ({ ok: true, result: { output: { linkedin_about: "About me.", website_bio: "My bio.", signature_line: "Line." }, flags: [] } }));
    const current = { linkedin_about: "", website_bio: "", signature_line: "" };
    await updateBio("t1", current);
    const plain = profileSent();
    expect(plain).toBe("PROFILE");
    world.tables.talk_sentences = [sentenceRow()];
    world.tables.feature_flags = [{ key: "workspace_v2", enabled: false }];
    await updateBio("t1", current);
    expect(profileSent()).toBe(plain);
    world.tables.feature_flags = [{ key: "workspace_v2", enabled: true }];
    await updateBio("t1", current);
    expect(profileSent()).toBe(`PROFILE\n${POSITIONING_HEADING}\nSpeaker Promise: ${SENTENCE}`);
    world.failOn["talk_sentences.select"] = "relation does not exist";
    await updateBio("t1", current);
    expect(profileSent()).toBe(plain);
  });
  it("never makes a bio rewrite too large: only the lines that fit are added, and none when there is no room", () => {
    const block = [POSITIONING_HEADING, `Speaker Promise: ${"p".repeat(300)}`, `In everyday words: ${"w".repeat(300)}`, "Stories the speaker has saved:", "- One: two"].join("\n");
    const vars = (n: number) => ({ current_texts: "x".repeat(n), profile: "PROFILE" });
    const roomy = withPositioning("bio_updater", vars(100), block);
    expect(roomy.profile).toBe(`PROFILE\n${block}`);
    const tight = withPositioning("bio_updater", vars(7500), block);
    expect(tight.profile).toContain("Speaker Promise:");
    expect(tight.profile).not.toContain("In everyday words");
    expect(inputChars(tight)).toBeLessThanOrEqual(8000);
    expect(withPositioning("bio_updater", vars(7900), block).profile).toBe("PROFILE");
    // A heading is never left with nothing under it.
    const headingOnly = withPositioning("bio_updater", vars(8000 - 7 - inputChars(block) + 5), block).profile;
    expect(headingOnly.endsWith(":")).toBe(false);
  });
});

describe("whose words a saved box holds", () => {
  it("keeps a three-argument save as the member's own, and refuses a source it does not know", async () => {
    seedPack();
    expect(await updatePackField("p1", "bio_150", MINE)).toEqual({ ok: true });
    expect(pack().field_sources.bio_150).toBe("user");
    for (const bad of ["bogus", "", "user", "llm", "__proto__", "toString", 5, null, {}]) {
      expect(await updatePackField("p1", "bio_150", "Something else entirely.", bad as never)).toMatchObject({ ok: false, code: "BAD_INPUT" });
    }
    expect(pack().fields.bio_150).toBe(MINE);
  });
  it("labels our system's text and a polish as not the member's, and records each with its source", async () => {
    seedPack({ field_sources: { bio_150: "user" } });
    await updatePackField("p1", "bio_150", "Text our system wrote for it.", "system");
    expect(pack().field_sources.bio_150).toBe("llm");
    await updatePackField("p1", "bio_150", "Text from an accepted polish.", "polish");
    expect(pack().field_sources.bio_150).toBe("llm");
    expect(versions().map((v) => [v.value, v.source])).toEqual([
      [OLD, "member"], ["Text our system wrote for it.", "system"], ["Text from an accepted polish.", "polish"],
    ]);
  });
  it("records the text a first edit replaces, with its own source", async () => {
    seedPack();
    await updatePackField("p1", "bio_150", MINE);
    expect(versions().map((v) => [v.value, v.source])).toEqual([[OLD, "system"], [MINE, "member"]]);
    await updatePackField("p1", "bio_150", "A third wording, written by hand.");
    expect(versions().map((v) => v.source)).toEqual(["system", "member", "member"]);
  });
  it("does not record the other boxes or a title list", async () => {
    seedPack({ fields: { titles: ["A"] }, field_sources: {} });
    await updatePackField("p1", "titles", ["One", "Two"]);
    await updatePackField("p1", "links", "https://example.com");
    expect(world.tables.field_versions ?? []).toEqual([]);
  });
  it("saves even when the version cannot be recorded", async () => {
    seedPack();
    world.failOn["field_versions.insert"] = "boom";
    expect(await updatePackField("p1", "bio_150", MINE)).toEqual({ ok: true });
    expect(pack().fields.bio_150).toBe(MINE);
    world.failOn = { "field_versions.select": "boom" };
    expect(await updatePackField("p1", "bio_150", "Another wording of it.")).toEqual({ ok: true });
    expect(pack().fields.bio_150).toBe("Another wording of it.");
  });
  it("puts the first draft back as our system's, keeping what it replaces", async () => {
    seedPack({ fields: { bio_150: MINE }, field_sources: { bio_150: "user" } });
    expect(await resetPackField("p1", "bio_150")).toEqual({ ok: true });
    expect(pack().field_sources.bio_150).toBe("llm");
    expect(versions().map((v) => [v.value, v.source])).toEqual([[MINE, "member"], [OLD, "system"]]);
  });
  it("records a new pack as system versions and keeps the member's text it replaces", async () => {
    seedGeneration();
    seedPack({ fields: { bio_150: MINE, one_sentence: "Their claim." }, ai_fields: { bio_150: OLD }, field_sources: { bio_150: "user", one_sentence: "llm" } });
    expect((await generatePack()).ok).toBe(true);
    expect(versions().map((v) => [v.value, v.source])).toEqual([[MINE, "member"], ["A fresh system bio.", "system"]]);
    expect(versions("pitch.one_sentence").map((v) => [v.value, v.source])).toEqual([["Fresh claim.", "system"]]);
  });
  it("still saves the new pack when versions cannot be recorded", async () => {
    seedGeneration();
    world.failOn["field_versions.insert"] = "boom";
    expect((await generatePack()).ok).toBe(true);
    expect(world.tables.pitch_packs).toHaveLength(1);
  });
});

describe("putting a version back", () => {
  const seedVersions = async () => {
    seedPack({ fields: { bio_150: "Current words." }, field_sources: { bio_150: "user" } });
    await recordFieldVersion(sb(), { userId: "u1", talkId: "t1", fieldKey: "pitch.bio_150", value: "A restored system version, wholly reworded.", source: "system" });
    await recordFieldVersion(sb(), { userId: "u1", talkId: "t1", fieldKey: "pitch.bio_150", value: "A restored member version, typed by hand.", source: "member" });
    await recordFieldVersion(sb(), { userId: "u1", talkId: "t1", fieldKey: "pitch.bio_150", value: "Current words.", source: "member" });
  };
  const idOf = (value: string) => versions().find((v) => v.value === value)!.id as string;

  it("saves a system version as our system's, adds one version, and is not the member's words for an organizer who prohibits drafting tools", async () => {
    await seedVersions();
    const before = versions().length;
    const r = await restoreVersion("t1", "pitch.bio_150", idOf("A restored system version, wholly reworded."));
    expect(r).toEqual({ ok: true, data: { value: "A restored system version, wholly reworded.", source: "system" } });
    expect(pack().field_sources.bio_150).toBe("llm");
    expect(versions()).toHaveLength(before + 1);
    expect(versions().at(-1)).toMatchObject({ value: "A restored system version, wholly reworded.", source: "system" });
    // The prefill treats it as drafted by our system; the action then leaves it out where drafting tools are prohibited.
    const fields = fieldsForEvent(null);
    const sources = prefill(fields, pack().fields, pack().field_sources, { bio_150: "An unrelated first draft with nothing in common." }).sources;
    expect(sources.bio).toBe("llm");
    expect(sources.bio).not.toBe("user");
  });
  it("keeps a member version as the member's own", async () => {
    await seedVersions();
    pack().field_sources.bio_150 = "llm";
    pack().fields.bio_150 = "Something else.";
    const r = await restoreVersion("t1", "pitch.bio_150", idOf("A restored member version, typed by hand."));
    expect(r).toMatchObject({ ok: true, data: { source: "member" } });
    expect(pack().field_sources.bio_150).toBe("user");
    const sources = prefill(fieldsForEvent(null), pack().fields, pack().field_sources, { bio_150: "An unrelated first draft with nothing in common." }).sources;
    expect(sources.bio).toBe("user");
  });
});

// ---- the screen ----

const packRow = (): PackRow => JSON.parse(JSON.stringify(world.tables.pitch_packs[0]));
function Harness({ workspace }: { workspace?: { talkId: string; bio: null; promiseReady: boolean } }) {
  const [, setTick] = React.useState(0);
  world.refresh = () => setTick((t) => t + 1);
  return h(PitchStudio, { pack: packRow(), hasLockedIdea: true, hasSample: true, packsLeft: null, ...(workspace ? { workspace } : {}) });
}
const WS = { talkId: "t1", bio: null, promiseReady: true };
const box = (name: string) => screen.getByLabelText(name) as HTMLTextAreaElement;

describe("the Pitch Pack screen", () => {
  it("is as it was without the workspace prop", () => {
    seedPack();
    render(h(Harness));
    expect(screen.queryByText(/Speaker Promise/)).toBeNull();
    expect(screen.queryByRole("button", { name: /Fix grammar/ })).toBeNull();
    expect(screen.queryByRole("button", { name: /Previous versions/ })).toBeNull();
  });
  it("says the pack reads the Speaker Promise, or asks for one, and offers the bio builder and the tools", () => {
    seedPack();
    const { unmount } = render(h(Harness, { workspace: WS }));
    expect(screen.getByRole("link", { name: "This pack reads your Speaker Promise" }).getAttribute("href")).toBe("/find/promise");
    expect(screen.getByRole("button", { name: "Fix grammar, Bio (150 words)" })).toBeTruthy();
    expect(document.querySelectorAll('[data-field-tools^="pitch."]')).toHaveLength(8);
    expect(document.querySelector('[data-field-tools="pitch.titles"], [data-field-tools="pitch.links"]')).toBeNull();
    expect(screen.getByRole("region", { name: TEMPLATES.bio.label })).toBeTruthy();
    unmount();
    render(h(Harness, { workspace: { ...WS, promiseReady: false } }));
    expect(screen.getByRole("link", { name: "Add your Speaker Promise to sharpen the next draft" }).getAttribute("href")).toBe("/find/promise");
  });
  it("shows the first-draft button for the member's text, and for any saved text that is not the first draft", () => {
    seedPack({ fields: { bio_150: OLD, one_sentence: "Mine." }, ai_fields: { bio_150: OLD, one_sentence: "Theirs." }, field_sources: { bio_150: "llm", one_sentence: "user", why_now: "llm" } });
    const { unmount } = render(h(Harness));
    const names = screen.getAllByRole("button", { name: /^From OneBigTalk: put back the first draft of/ }).map((b) => b.textContent);
    expect(names).toEqual(["From OneBigTalk: put back the first draft of One-sentence idea"]);
    unmount();
    seedPack({ fields: { bio_150: "A polished wording." }, field_sources: { bio_150: "llm" } });
    render(h(Harness));
    expect(screen.getByRole("button", { name: "From OneBigTalk: put back the first draft of Bio (150 words)" })).toBeTruthy();
  });

  async function polishInto(next: string) {
    world.polish.mockResolvedValue({ ok: true, data: { suggestion: next, changed: true, notes: [], generation: "g1", notice: null } });
    fireEvent.click(screen.getByRole("button", { name: "Make it stronger, Bio (150 words)" }));
    await flush();
    fireEvent.click(screen.getByRole("button", { name: "Use this, Bio (150 words)" }));
    await flush();
  }
  it("labels an accepted polish From OneBigTalk, and the next keystroke Your edit", async () => {
    seedPack({ fields: { bio_150: MINE }, field_sources: { bio_150: "user" } });
    render(h(Harness, { workspace: WS }));
    await polishInto("A stronger bio from our system, with new wording.");
    expect(box("Bio (150 words)").value).toBe("A stronger bio from our system, with new wording.");
    expect(pack().fields.bio_150).toBe("A stronger bio from our system, with new wording.");
    expect(pack().field_sources.bio_150).toBe("llm");
    expect(versions().at(-1)).toMatchObject({ source: "polish" });
    expect(screen.getAllByText("From OneBigTalk").length).toBeGreaterThan(0);
    // Leaving the box without typing saves nothing and keeps the label.
    fireEvent.blur(box("Bio (150 words)")); await flush();
    expect(pack().field_sources.bio_150).toBe("llm");
    fireEvent.change(box("Bio (150 words)"), { target: { value: "A stronger bio from our system, with my wording." } });
    fireEvent.blur(box("Bio (150 words)")); await flush();
    expect(pack().field_sources.bio_150).toBe("user");
    expect(screen.getAllByText("Your edit").length).toBeGreaterThan(0);
  });
  it("ends with the applied text saved when a polish is applied while a blur save is in flight", async () => {
    seedPack({ fields: { bio_150: OLD }, field_sources: { bio_150: "llm" } });
    render(h(Harness, { workspace: WS }));
    let release!: () => void;
    world.gate = new Promise<void>((res) => { release = res; });
    fireEvent.change(box("Bio (150 words)"), { target: { value: "Words typed by the speaker just now, left unsaved." } });
    fireEvent.blur(box("Bio (150 words)")); await flush();
    expect(pack().fields.bio_150).toBe(OLD);          // the blur save is held in flight
    await polishInto("The applied polish, which must be the saved text.");
    release(); await flush(); await flush();
    expect(pack().fields.bio_150).toBe("The applied polish, which must be the saved text.");
    expect(pack().field_sources.bio_150).toBe("llm");
    expect(box("Bio (150 words)").value).toBe("The applied polish, which must be the saved text.");
  });
  it("tries a polish again with the same source when its save failed, and never as the member's own", async () => {
    seedPack({ fields: { bio_150: MINE }, field_sources: { bio_150: "user" } });
    render(h(Harness, { workspace: WS }));
    world.failOn["pitch_packs.update"] = "offline";
    await polishInto("A stronger bio from our system, with new wording.");
    expect(pack().fields.bio_150).toBe(MINE);
    expect(box("Bio (150 words)").value).toBe("A stronger bio from our system, with new wording.");
    world.failOn = {};
    fireEvent.blur(box("Bio (150 words)")); await flush();
    expect(pack().fields.bio_150).toBe("A stronger bio from our system, with new wording.");
    expect(pack().field_sources.bio_150).toBe("llm");
  });
});

describe("the Pitch Pack page", () => {
  it("offers no bio builder when the saved sentences cannot be read, so the saved bio is never overwritten", async () => {
    seedPack({ fields: { bio_150: MINE }, field_sources: { bio_150: "user" } });
    world.tables.talk_sentences = [sentenceRow({ key: "bio", sentence: "Maya is a nurse.", parts: {}, mode: "freeform", source: "member" })];
    const shown = async () => ((await PitchPage()) as React.ReactElement<{ workspace?: { bio: { sentence: string } | null } }>).props.workspace;
    expect((await shown())?.bio?.sentence).toBe("Maya is a nurse.");
    world.failOn["talk_sentences.select"] = "down";
    expect(await shown()).toBeUndefined();
  });
});
