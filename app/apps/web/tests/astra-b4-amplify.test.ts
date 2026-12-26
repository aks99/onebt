import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { generateCopyKit, generatePlan, generateUploadPack, savePlanText, setItemDoneById, setPublication, updateBio } from "@/app/(app)/amplify/actions";
import { POST as amplifyPost } from "@/app/api/phase2/amplify/route";
import { formatDateRange, parseDateRange } from "@/lib/amplify/dateRange";
import { STANDARD_PLAN, datePlan, hasKitCopy, insertLink, type CopyKit, type PlanItem } from "@/lib/amplify/rules";

// Batch 4, stream 4C (Amplify): ASTRA-11 (launch generations), 33, 34, 35, 40.

const mocks = vi.hoisted(() => ({ from: vi.fn(), rpc: vi.fn(), runAction: vi.fn() }));
vi.mock("next/cache", () => ({ revalidatePath: vi.fn() }));
vi.mock("@/lib/supabase/server", () => ({
  currentUser: async () => ({ id: "member", email: "member@example.com" }),
  supabaseServer: async () => ({ from: mocks.from, rpc: mocks.rpc }),
}));
vi.mock("@/lib/phase2-gate", () => ({ phase2Gate: async () => ({ ok: true }) }));
vi.mock("@/lib/ai/server", async (load) => ({ ...await load<typeof import("@/lib/ai/server")>(), runActionForUser: mocks.runAction }));

type Result = { data: unknown; error: { message: string } | null };
function table(...results: Partial<Result>[]) {
  const queue = results.map((r) => ({ data: r.data ?? null, error: r.error ?? null }));
  const next = () => (queue.length > 1 ? queue.shift()! : queue[0] ?? { data: null, error: null });
  const t: Record<string, any> = {};
  for (const method of ["select", "eq", "order", "limit", "update", "insert", "upsert", "delete"]) t[method] = vi.fn(() => t);
  t.single = vi.fn(async () => next());
  t.maybeSingle = vi.fn(async () => next());
  t.then = (done: (value: Result) => unknown) => Promise.resolve(next()).then(done);
  return t;
}
const read = (file: string) => readFileSync(resolve(process.cwd(), file), "utf8");
const A = "https://youtu.be/aaaaaaAAAA1", B = "https://www.youtube.com/watch?v=bbbbbbBBBB2";

beforeEach(() => {
  vi.resetAllMocks();
  mocks.rpc.mockResolvedValue({ data: null, error: null });
});

describe("ASTRA-40 the expected upload window keeps its dates", () => {
  it("reads PostgreSQL's canonical range, whose end is excluded, as the inclusive dates the member entered", () => {
    expect(parseDateRange("[2027-01-01,2027-01-11)")).toEqual({ start: "2027-01-01", end: "2027-01-10" });
    expect(parseDateRange("[2027-01-01,2027-01-10]")).toEqual({ start: "2027-01-01", end: "2027-01-10" });
    expect(parseDateRange("(2026-12-31,2027-01-10]")).toEqual({ start: "2027-01-01", end: "2027-01-10" });
    // One day, across a month and a year boundary.
    expect(parseDateRange("[2026-12-31,2027-01-01)")).toEqual({ start: "2026-12-31", end: "2026-12-31" });
    expect(parseDateRange("[2027-02-28,2027-03-01)")).toEqual({ start: "2027-02-28", end: "2027-02-28" });
    expect(parseDateRange('["2027-01-01","2027-01-11")')).toEqual({ start: "2027-01-01", end: "2027-01-10" });
    expect(parseDateRange("[2027-01-01,)")).toEqual({ start: "2027-01-01", end: null });
  });
  it("gives nothing for an empty or unreadable range", () => {
    for (const raw of [null, undefined, "", "empty", "2027-01-01", "[soon,later)", "[2027-13-01,2027-13-05)", "[2027-01-10,2027-01-10)"]) expect(parseDateRange(raw)).toBeNull();
  });
  it("saving what was loaded, as often as you like, never moves the window", () => {
    // What PostgreSQL does with daterange(start, end, '[]'): it stores the day after the end, excluded.
    const stored = (text: string) => { const m = text.match(/^\[(.+),(.+)\]$/)!; const d = new Date(`${m[2]}T00:00:00Z`); d.setUTCDate(d.getUTCDate() + 1); return `[${m[1]},${d.toISOString().slice(0, 10)})`; };
    let range = stored(formatDateRange("2027-01-01", "2027-01-10"));
    for (let i = 0; i < 5; i++) {
      const shown = parseDateRange(range)!;
      expect(shown).toEqual({ start: "2027-01-01", end: "2027-01-10" });
      range = stored(formatDateRange(shown.start!, shown.end));
    }
    expect(range).toBe("[2027-01-01,2027-01-11)");
    expect(formatDateRange("2027-01-01")).toBe("[2027-01-01,2027-01-01]");
  });
  it("the Launch page and the plan generator read the window through it", async () => {
    const page = read("app/(app)/amplify/launch/page.tsx");
    expect(page).toContain("parseDateRange(lp?.expected_upload_window");
    expect(page).not.toContain("match(/\\d{4}-\\d{2}-\\d{2}/g)");
    mocks.from.mockImplementation((name: string) => table({ data: name === "launch_plans" ? { expected_upload_window: "[2027-01-01,2027-01-11)" } : name === "talks" ? { id: "talk", publication: "delivered", published_url: null } : null }));
    mocks.runAction.mockResolvedValue({ ok: false, code: "TEST", message: "captured" });
    await generatePlan("talk");
    expect(mocks.runAction.mock.calls[0][1].vars.expected_date).toBe("2027-01-10");
  });
});

describe("ASTRA-34 a corrected link replaces the old one", () => {
  const kit: CopyKit = {
    personal_email: "Watch it here: [link]\nMy earlier essay: https://example.org/essay", linkedin_post: "The idea first.", newsletter_block: "A short block.",
    email_signature_line: "Spoke at TEDxPune 2026, an independently organized TEDx event", ten_second_angles: ["Angle one", "Angle two [link]"], bio_line: "Spoke at TEDxPune.",
  };

  it("link A, then link B: only B is left in every block, and the member's own link is untouched", () => {
    const withA = insertLink(kit, A);
    expect(withA.applied_url).toBe(A);
    expect(withA.personal_email).toBe(`Watch it here: ${A}\nMy earlier essay: https://example.org/essay`);
    expect(withA.linkedin_post).toBe(`The idea first.\n${A}`);
    const withB = insertLink(withA, B);
    const everything = JSON.stringify(withB);
    expect(everything).not.toContain(A);
    expect(withB).toMatchObject({
      applied_url: B, personal_email: `Watch it here: ${B}\nMy earlier essay: https://example.org/essay`, linkedin_post: `The idea first.\n${B}`,
      newsletter_block: `A short block.\n${B}`, email_signature_line: `Spoke at TEDxPune 2026, an independently organized TEDx event ${B}`,
    });
    // Each block carries the link once, and saving the same link again changes nothing.
    for (const block of [withB.personal_email, withB.linkedin_post, withB.newsletter_block, withB.email_signature_line]) expect(block!.split(B)).toHaveLength(2);
    expect(insertLink(withB, B)).toEqual(withB);
  });

  it("a kit saved before the kit remembered its link is corrected from the talk's previous link, and a doubled link is healed", () => {
    const legacy: CopyKit = { personal_email: `Watch: ${A}`, linkedin_post: `Post.\n${A}`, email_signature_line: `Sig ${A}` };
    expect(insertLink(legacy, B, A)).toMatchObject({ personal_email: `Watch: ${B}`, linkedin_post: `Post.\n${B}`, email_signature_line: `Sig ${B}`, applied_url: B });
    // The state the old code left behind: both links, one after the other.
    const doubled: CopyKit = { applied_url: A, linkedin_post: `Post.\n${A}\n${B}`, email_signature_line: `Sig ${A} ${B}` };
    expect(insertLink(doubled, B)).toMatchObject({ linkedin_post: `Post.\n${B}`, email_signature_line: `Sig ${B}` });
  });

  it("a link that only starts like the old one is another link and is left alone", () => {
    const other = `${A}xyz`;
    expect(insertLink({ applied_url: A, personal_email: `Mine: ${other}\n${A}` }, B).personal_email).toBe(`Mine: ${other}\n${B}`);
  });

  it("the applied link is not copy: a kit holding only that, or only bio lines, has no copy", () => {
    expect(hasKitCopy({ applied_url: A })).toBe(false);
    expect(hasKitCopy({ bio_updates: { website_bio: "Bio" } })).toBe(false);
    expect(hasKitCopy({ linkedin_post: "Post" })).toBe(true);
    const screen = read("components/amplify/Launch.tsx");
    expect(screen).not.toContain('Object.keys(p.kit).filter((k) => k !== "bio_updates")');
  });

  function publication(stored: { plan?: PlanItem[]; copy_kit?: CopyKit }, previousUrl: string | null) {
    const talks = table({ data: { published_url: previousUrl } });
    const plans = table({ data: stored });
    mocks.from.mockImplementation((name: string) => (name === "talks" ? talks : plans));
  }
  const calls = (name: string) => mocks.rpc.mock.calls.filter(([rpc]) => rpc === name).map(([, args]) => args);

  it("saving the corrected publication writes copy with only the new link", async () => {
    publication({ plan: [], copy_kit: insertLink(kit, A) }, A);
    mocks.rpc.mockImplementation(async (name: string) => ({ data: name === "save_launch_kit" ? "saved" : null, error: null }));
    expect(await setPublication("talk", { state: "published", url: ` ${B} ` })).toEqual({ ok: true, data: { published: true } });
    expect(calls("set_publication")[0]).toMatchObject({ p_talk: "talk", p_state: "published", p_url: B });
    const saved = calls("save_launch_kit")[0];
    expect(saved).toMatchObject({ p_talk: "talk", p_part: "kit", p_link: B });
    expect(JSON.stringify(saved.p_value)).not.toContain(A);
    expect(saved.p_value.applied_url).toBe(B);
  });

  it("when the copy cannot be saved the member is told, and saving again finishes the job", async () => {
    const relative: PlanItem[] = [{ id: "i1", when: "launch day", text: "Launch", phase: "launch", done: true }, { id: "i2", when: "launch day + 1", text: "Reply", phase: "first_48h" }];
    publication({ plan: relative, copy_kit: insertLink(kit, A) }, A);
    mocks.rpc.mockImplementation(async (name: string) => ({ data: null, error: name === "save_launch_kit" ? { message: "timeout" } : null }));
    expect(await setPublication("talk", { state: "published", url: B })).toEqual({ ok: false, code: "PARTIAL_SAVE", message: "Publication saved, but the launch plan or the launch copy was not updated. Save publication again." });
    // The plan was dated in the first attempt: only each item's day is sent, by id, with the day it had. The plan
    // itself is never written back, so wording and ticks cannot be undone by the dating (migration 34).
    expect(calls("save_launch_plan")).toHaveLength(0);
    const dates = calls("save_launch_plan_dates")[0].p_dates as { id: string; from: string; when: string }[];
    expect(dates.map((d) => [d.id, d.from])).toEqual([["i1", "launch day"], ["i2", "launch day + 1"]]);
    expect(dates.every((d) => /^\d{4}-\d{2}-\d{2}$/.test(d.when))).toBe(true);
    const dated = relative.map((item, n) => ({ ...item, when: dates[n].when }));

    // The retry: the talk already carries B, the stored kit still carries A and says so.
    mocks.rpc.mockReset(); mocks.rpc.mockImplementation(async (name: string) => ({ data: name === "save_launch_kit" ? "saved" : null, error: null }));
    publication({ plan: dated, copy_kit: insertLink(kit, A) }, B);
    expect(await setPublication("talk", { state: "published", url: B })).toEqual({ ok: true, data: { published: true } });
    expect(calls("save_launch_plan_dates")).toHaveLength(0);   // already dated: not dated twice
    expect(JSON.stringify(calls("save_launch_kit")[0].p_value)).not.toContain(A);
  });

  it("a failed plan save or a failed read of the plan is reported the same way", async () => {
    publication({ plan: [{ id: "i1", when: "launch day", text: "Launch", phase: "launch" }], copy_kit: {} }, null);
    mocks.rpc.mockImplementation(async (name: string) => ({ data: null, error: name === "save_launch_plan_dates" ? { message: "timeout" } : null }));
    expect(await setPublication("talk", { state: "published", url: B })).toMatchObject({ ok: false, code: "PARTIAL_SAVE" });
    mocks.rpc.mockResolvedValue({ data: null, error: null });
    mocks.from.mockImplementation((name: string) => table(name === "talks" ? { data: { published_url: null } } : { error: { message: "down" } }));
    expect(await setPublication("talk", { state: "published", url: B })).toMatchObject({ ok: false, code: "PARTIAL_SAVE" });
  });
});

describe("ASTRA-35 wording and ticks are saved separately, by item id", () => {
  it("saving the wording sends only id and text, so a tick made meanwhile cannot be undone", async () => {
    mocks.rpc.mockResolvedValue({ data: 2, error: null });
    const edits = [{ id: "i1", text: "New wording", done: false, when: "2027-01-04", phase: "launch" }, { id: "i2", text: "x".repeat(500) }] as unknown as { id: string; text: string }[];
    expect(await savePlanText("talk", edits)).toEqual({ ok: true, data: { saved: 2 } });
    expect(mocks.rpc).toHaveBeenCalledExactlyOnceWith("save_launch_plan_text", { p_talk: "talk", p_edits: [{ id: "i1", text: "New wording" }, { id: "i2", text: "x".repeat(500) }] });
  });
  it("wording over 500 characters is refused with a message, never cut short and reported as saved", async () => {
    expect(await savePlanText("talk", [{ id: "i2", text: "x".repeat(501) }])).toMatchObject({ ok: false, code: "TOO_LONG" });
    expect(mocks.rpc).not.toHaveBeenCalled();
  });
  it("nothing to save is not a database call, and a plan replaced meanwhile is reported", async () => {
    expect(await savePlanText("talk", [])).toEqual({ ok: true, data: { saved: 0 } });
    expect(mocks.rpc).not.toHaveBeenCalled();
    mocks.rpc.mockResolvedValue({ data: 0, error: null });
    expect(await savePlanText("talk", [{ id: "gone", text: "Edited" }])).toMatchObject({ ok: false, code: "PLAN_CHANGED" });
    mocks.rpc.mockResolvedValue({ data: null, error: { message: "NOT_FOUND" } });
    expect(await savePlanText("talk", [{ id: "i1", text: "Edited" }])).toMatchObject({ ok: false, code: "NOT_FOUND" });
  });
  it("an item is ticked by its id", async () => {
    mocks.rpc.mockResolvedValue({ data: 3, error: null });
    expect(await setItemDoneById("talk", "i2", true)).toEqual({ ok: true, data: { done: 3 } });
    expect(mocks.rpc).toHaveBeenCalledExactlyOnceWith("set_launch_item_done_by_id", { p_talk: "talk", p_item: "i2", p_done: true });
    mocks.rpc.mockResolvedValue({ data: null, error: { message: "NOT_FOUND" } });
    expect(await setItemDoneById("talk", "i9", true)).toMatchObject({ ok: false, code: "NOT_FOUND", message: expect.stringContaining("Reload") });
    mocks.rpc.mockClear();
    expect(await setItemDoneById("talk", "", true)).toMatchObject({ ok: false, code: "PLAN_CHANGED" });
    expect(mocks.rpc).not.toHaveBeenCalled();
  });
  it("dating the plan keeps every item's id and tick", () => {
    const plan = STANDARD_PLAN.map((item, k) => ({ ...item, id: `item-${k}`, done: k === 4 }));
    const dated = datePlan(plan, "2026-12-07");
    expect(dated.map((i) => i.id).sort()).toEqual(plan.map((i) => i.id).sort());
    expect(dated.find((i) => i.id === "item-4")).toMatchObject({ done: true, when: "2026-12-07" });
  });
  it("the Launch screen has no whole-plan save and no tick by position left", () => {
    const screen = read("components/amplify/Launch.tsx"), actions = read("app/(app)/amplify/actions.ts");
    expect(screen).toContain("setItemDoneById(p.talkId, item.id ?? \"\", e.target.checked)");
    expect(screen).toContain("savePlanText(p.talkId, planEdits)");
    expect(screen).toContain("<li key={item.id ?? index}");
    for (const source of [screen, actions]) { expect(source).not.toMatch(/\bsavePlan\(/); expect(source).not.toMatch(/\bsetItemDone\(/); expect(source).not.toContain('"set_launch_item_done"'); }
  });
});

describe("ASTRA-33 the clip plan is edited in place", () => {
  const talk = { id: "talk", publication: "published", published_url: B };
  const clip = { title: "t", start_cue: "s", end_cue: "e", duration_seconds: 40, hook: "h", quotable_line: "q", post_text: "p" };
  const post = (payload: unknown) => amplifyPost(new Request("https://example.com/api", { method: "POST", body: JSON.stringify({ resource: "clip_plan", talkId: "talk", payload }) }));
  function clipTables(...results: Partial<Result>[]) {
    const plans = table(...results);
    mocks.from.mockImplementation((name: string) => name === "clip_plans" ? plans : table({ data: name === "feature_flags" ? { enabled: true } : talk }));
    return plans;
  }

  it("the first save for a talk inserts", async () => {
    const plans = clipTables({ data: null }, { data: { id: "p1", revision: 1, clips: [clip] } });
    const response = await post({ clips: [clip], plan_id: null, revision: null });
    expect(response.status).toBe(200);
    expect(await response.json()).toEqual({ ok: true, id: "p1", revision: 1, clips: [clip] });
    expect(plans.insert).toHaveBeenCalledWith({ user_id: "member", talk_id: "talk", clips: [clip] });
    expect(plans.update).not.toHaveBeenCalled();
  });

  it("every later save updates that plan at the revision the editor holds: no new row, so the 50-row limit is never met", async () => {
    const plans = clipTables({ data: { id: "p1", revision: 4, clips: [clip] } }, { data: { id: "p1", revision: 5, clips: [clip, clip] } });
    const response = await post({ clips: [clip, clip], plan_id: "p1", revision: 4 });
    expect(await response.json()).toEqual({ ok: true, id: "p1", revision: 5, clips: [clip, clip] });
    expect(plans.insert).not.toHaveBeenCalled();
    expect(plans.update).toHaveBeenCalledWith({ clips: [clip, clip] });
    expect(plans.eq).toHaveBeenCalledWith("id", "p1");
    expect(plans.eq).toHaveBeenCalledWith("revision", 4);
  });

  it("clearing and then saving clips again both go through the same row", async () => {
    const cleared = clipTables({ data: { id: "p1", revision: 5, clips: [clip] } }, { data: { id: "p1", revision: 6, clips: [] } });
    expect(await (await post({ clips: [], plan_id: "p1", revision: 5 })).json()).toEqual({ ok: true, id: "p1", revision: 6, clips: [] });
    expect(cleared.update).toHaveBeenCalledWith({ clips: [] });
    const refilled = clipTables({ data: { id: "p1", revision: 6, clips: [] } }, { data: { id: "p1", revision: 7, clips: [clip] } });
    const response = await post({ clips: [clip], plan_id: "p1", revision: 6 });
    expect(response.status).toBe(200);
    expect(refilled.insert).not.toHaveBeenCalled();
    expect(refilled.update).toHaveBeenCalledWith({ clips: [clip] });
  });

  it.each([
    ["an older revision", { plan_id: "p1", revision: 3 }],
    ["another plan", { plan_id: "p0", revision: 4 }],
    ["no plan named", {}],
  ])("a save from an editor holding %s is refused with 409", async (_why, ref) => {
    const plans = clipTables({ data: { id: "p1", revision: 4, clips: [clip] } });
    const response = await post({ clips: [clip, clip], ...ref });
    expect(response.status).toBe(409);
    expect(await response.json()).toEqual({ error: "CLIP_PLAN_CHANGED" });
    expect(plans.update).not.toHaveBeenCalled();
    expect(plans.insert).not.toHaveBeenCalled();
  });

  it("a plan changed between the check and the write is a conflict, and a failed read is an error", async () => {
    clipTables({ data: { id: "p1", revision: 4, clips: [clip] } }, { data: null });
    expect((await post({ clips: [clip], plan_id: "p1", revision: 4 })).status).toBe(409);
    clipTables({ error: { message: "down" } });
    expect(await (await post({ clips: [clip], plan_id: "p1", revision: 4 })).json()).toEqual({ error: "SAVE_FAILED" });
  });

  it("the editor sends the plan and revision it holds with every save", () => {
    expect(read("components/amplify/ClipsQuotes.tsx")).toContain('postAmplify("clip_plan", p.talkId, { clips, plan_id: plan.id, revision: plan.revision })');
  });
});

describe("ASTRA-11 launch generations are retried, not bought twice", () => {
  const pack = { titles: ["One | Amara | TEDxPune", "Two | Amara | TEDxPune", "Three | Amara | TEDxPune"], description: "A hook. A promise.", bio: "Bio.", tags: ["a", "b", "c", "d", "e"] };
  function launchTables(stored: Record<string, unknown> | null) {
    mocks.from.mockImplementation((name: string) => table({ data: name === "launch_plans" ? stored : name === "ideas" ? { title_working: "Idea" } : name === "talks" ? { id: "talk", publication: "delivered", published_url: null } : null }));
  }
  const attempts = () => mocks.runAction.mock.calls.map(([, request]) => request.attempt as string);

  it("the browser sends no attempt, and no id is made up anywhere on the Launch screen", () => {
    const screen = read("components/amplify/Launch.tsx"), actions = read("app/(app)/amplify/actions.ts");
    expect(screen).not.toContain("randomUUID");
    expect(actions).not.toContain("randomUUID");
  });

  it("upload pack: generated but not saved, the retry carries the same attempt; once saved, the next one is new", async () => {
    mocks.runAction.mockResolvedValue({ ok: true, result: { output: pack, linterRan: true, llmCallId: "call-1" } });
    launchTables({ upload_pack: null });
    mocks.rpc.mockResolvedValueOnce({ data: null, error: { message: "timeout" } });
    expect(await generateUploadPack("talk")).toMatchObject({ ok: false, message: expect.stringContaining("charged once") });
    expect(await generateUploadPack("talk")).toMatchObject({ ok: true, data: { titles: pack.titles, notice: null } });
    launchTables({ upload_pack: pack });
    await generateUploadPack("talk");
    const [first, retry, afterSave] = attempts();
    expect(first).toMatch(/^[0-9a-f]{32}$/);
    expect(retry).toBe(first);
    expect(afterSave).not.toBe(first);
  });

  it("copy kit and bio lines: each is keyed to its own stored block, so one does not restart the other", async () => {
    const kit = { personal_email: "Email about my talk at TEDxPune, an independently organized TEDx event.", linkedin_post: "Post." };
    const bio = { linkedin_about: "About.", website_bio: "Bio.", signature_line: "Sig." };
    mocks.runAction.mockImplementation(async (action: string) => ({ ok: true, result: { output: action === "launch_copy" ? kit : bio, linterRan: false, llmCallId: "call" } }));
    launchTables({ copy_kit: { linkedin_post: "Old post." } });
    const first = await generateCopyKit("talk");
    expect(first).toMatchObject({ ok: true, data: { notice: expect.stringContaining("could not run") } });
    // The bio updater saved its lines in between: the kit this generation replaces is unchanged.
    launchTables({ copy_kit: { linkedin_post: "Old post.", bio_updates: bio } });
    await generateCopyKit("talk");
    expect(attempts()[1]).toBe(attempts()[0]);

    mocks.runAction.mockClear();
    launchTables({ copy_kit: { linkedin_post: "Old post." } });
    await updateBio("talk", bio);
    launchTables({ copy_kit: { linkedin_post: "Newer post." } });
    await updateBio("talk", bio);
    launchTables({ copy_kit: { linkedin_post: "Newer post.", bio_updates: bio } });
    await updateBio("talk", bio);
    const [a, b, c] = attempts();
    expect(b).toBe(a);
    expect(c).not.toBe(a);
  });

  it("copy the TEDx rules check turns down is not saved, and the id it returns makes the next click a new attempt", async () => {
    const banned = ["TED", "speaker"].join(" ");
    mocks.runAction.mockResolvedValue({ ok: true, result: { output: { ...pack, bio: `I am a ${banned} now.` }, linterRan: true, llmCallId: "call-1" } });
    launchTables({ upload_pack: null });
    const refused = await generateUploadPack("talk");
    expect(refused).toMatchObject({ ok: false, code: "COMPLIANCE", detail: { refused: expect.stringMatching(/^[0-9a-f]{32}$/) } });
    expect(mocks.rpc).not.toHaveBeenCalledWith("save_launch_text", expect.anything());
    const id = (refused as { detail: { refused: string } }).detail.refused;
    await generateUploadPack("talk", id);
    await generateUploadPack("talk", id);
    const [first, second, third] = attempts();
    expect(second).not.toBe(first);
    expect(third).toBe(second);
  });

  it("when the stored copy cannot be read, nothing is sent to the model", async () => {
    mocks.from.mockImplementation((name: string) => table(name === "launch_plans" ? { error: { message: "down" } } : { data: name === "ideas" ? { title_working: "Idea" } : null }));
    for (const result of [await generateUploadPack("talk"), await generateCopyKit("talk"), await updateBio("talk", { linkedin_about: "a", website_bio: "", signature_line: "" })]) expect(result).toMatchObject({ ok: false, code: "TRY_AGAIN" });
    expect(mocks.runAction).not.toHaveBeenCalled();
  });
});
