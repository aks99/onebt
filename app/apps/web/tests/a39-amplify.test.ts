import { beforeEach, describe, expect, it, vi } from "vitest";
import { generateCopyKit, generateUploadPack, saveCopyKit, saveUploadPack, setPublication, updateBio } from "@/app/(app)/amplify/actions";
import { insertLink, packBlock, packTexts, parseTags, type CopyKit } from "@/lib/amplify/rules";

// A39: A2-M19 (official link and unsaved copy), A2-M20 (copy and bio are saved apart), A2-M23 (upload tags).

const mocks = vi.hoisted(() => ({ from: vi.fn(), rpc: vi.fn(), runAction: vi.fn() }));
vi.mock("next/cache", () => ({ revalidatePath: vi.fn() }));
vi.mock("@/lib/supabase/server", () => ({
  currentUser: async () => ({ id: "member", email: "member@example.com" }),
  supabaseServer: async () => ({ from: mocks.from, rpc: mocks.rpc }),
}));
vi.mock("@/lib/phase2-gate", () => ({ phase2Gate: async () => ({ ok: true }) }));
vi.mock("@/lib/ai/server", async (load) => ({ ...await load<typeof import("@/lib/ai/server")>(), runActionForUser: mocks.runAction }));

const OLD = "https://youtu.be/aaaaaaAAAA1", NEW = "https://www.youtube.com/watch?v=bbbbbbBBBB2";
type Row = { data: unknown; error?: { message: string } | null };
// A table that answers each read in turn; the last answer repeats.
function table(...rows: Row[]) {
  const queue = rows.map((r) => ({ data: r.data ?? null, error: r.error ?? null }));
  const next = () => (queue.length > 1 ? queue.shift()! : queue[0] ?? { data: null, error: null });
  const t: Record<string, any> = {};
  for (const m of ["select", "eq", "limit"]) t[m] = vi.fn(() => t);
  t.maybeSingle = vi.fn(async () => next());
  t.then = (done: (v: Row) => unknown) => Promise.resolve(next()).then(done);
  return t;
}
const published = (url: string) => ({ publication: "published", published_url: url });
function world(opts: { talks: Row[]; plans: Row[] }) {
  const talks = table(...opts.talks), plans = table(...opts.plans);
  mocks.from.mockImplementation((name: string) => (name === "talks" ? talks : name === "launch_plans" ? plans : table({ data: name === "ideas" ? { title_working: "Idea" } : null })));
}
const calls = (name: string) => mocks.rpc.mock.calls.filter(([n]) => n === name).map(([, a]) => a);
beforeEach(() => { vi.resetAllMocks(); });

describe("A2-M19 saveCopyKit", () => {
  const edited: CopyKit = { applied_url: OLD, linkedin_post: `My edit ${OLD}`, email_signature_line: `Sig ${OLD}` };

  it("puts the present official link into the edited copy and saves only the copy part with that link", async () => {
    world({ talks: [{ data: published(NEW) }], plans: [{ data: { copy_kit: { applied_url: OLD } } }] });
    mocks.rpc.mockResolvedValue({ data: "saved", error: null });
    expect(await saveCopyKit("talk", edited)).toEqual({ ok: true });
    const [sent] = calls("save_launch_kit");
    expect(sent).toMatchObject({ p_talk: "talk", p_part: "copy", p_link: NEW, p_seen: null });
    expect(JSON.stringify(sent.p_value)).not.toContain(OLD);
    expect(sent.p_value.applied_url).toBe(NEW);
    expect(sent.p_value.linkedin_post).toContain(NEW);
  });

  it("on link_changed it reads again and repeats, then saves", async () => {
    world({ talks: [{ data: published(OLD) }, { data: published(NEW) }], plans: [{ data: { copy_kit: { applied_url: OLD } } }] });
    mocks.rpc.mockResolvedValueOnce({ data: "link_changed", error: null }).mockResolvedValueOnce({ data: "saved", error: null });
    expect(await saveCopyKit("talk", edited)).toEqual({ ok: true });
    expect(calls("save_launch_kit").map((c) => c.p_link)).toEqual([OLD, NEW]);
  });

  it("gives up after three tries with a plain CONFLICT message", async () => {
    world({ talks: [{ data: published(NEW) }], plans: [{ data: { copy_kit: {} } }] });
    mocks.rpc.mockResolvedValue({ data: "link_changed", error: null });
    const r = await saveCopyKit("talk", edited);
    expect(calls("save_launch_kit")).toHaveLength(3);
    expect(r).toMatchObject({ ok: false, code: "CONFLICT" });
    expect((r as { message: string }).message).toContain("Nothing was overwritten");
  });

  it("copy made with the present link is saved as the member left it, also without the link", async () => {
    world({ talks: [{ data: published(NEW) }], plans: [{ data: { copy_kit: { applied_url: NEW } } }] });
    mocks.rpc.mockResolvedValue({ data: "saved", error: null });
    await saveCopyKit("talk", { applied_url: NEW, personal_email: "A short note, no link on purpose." });
    expect(calls("save_launch_kit")[0].p_value.personal_email).toBe("A short note, no link on purpose.");
  });

  it("without a published link it sends no link", async () => {
    world({ talks: [{ data: { publication: "delivered", published_url: null } }], plans: [{ data: { copy_kit: {} } }] });
    mocks.rpc.mockResolvedValue({ data: "saved", error: null });
    await saveCopyKit("talk", { linkedin_post: "Post." });
    expect(calls("save_launch_kit")[0].p_link).toBeNull();
  });
});

describe("A2-M19 setPublication", () => {
  it("writes the kit through part kit with p_seen, and reads again on changed", async () => {
    const kit1 = { applied_url: OLD, linkedin_post: `Post ${OLD}` }, kit2 = { applied_url: OLD, linkedin_post: `Post ${OLD}`, bio_updates: { website_bio: "Bio" } };
    world({ talks: [{ data: { published_url: OLD } }], plans: [{ data: { plan: [], copy_kit: kit1 } }, { data: { copy_kit: kit2 } }] });
    mocks.rpc.mockImplementation(async (name: string) => ({ data: name === "save_launch_kit" ? (calls("save_launch_kit").length === 1 ? "changed" : "saved") : null, error: null }));
    expect(await setPublication("talk", { state: "published", url: NEW })).toEqual({ ok: true, data: { published: true } });
    const sent = calls("save_launch_kit");
    expect(sent).toHaveLength(2);
    expect(sent[0]).toMatchObject({ p_part: "kit", p_link: NEW, p_seen: kit1 });
    expect(sent[1]).toMatchObject({ p_part: "kit", p_seen: kit2 });
    expect(sent[1].p_value.bio_updates).toEqual({ website_bio: "Bio" });
    expect(sent[1].p_value.applied_url).toBe(NEW);
  });

  it("reports a partial save when the kit keeps changing", async () => {
    world({ talks: [{ data: { published_url: OLD } }], plans: [{ data: { plan: [], copy_kit: { linkedin_post: "Post" } } }] });
    mocks.rpc.mockImplementation(async (name: string) => ({ data: name === "save_launch_kit" ? "changed" : null, error: null }));
    expect(await setPublication("talk", { state: "published", url: NEW })).toMatchObject({ ok: false, code: "PARTIAL_SAVE" });
    expect(calls("save_launch_kit")).toHaveLength(3);
  });
});

describe("A2-M20 copy and bio are saved apart", () => {
  const copy = { personal_email: "Email about my talk at TEDxPune, an independently organized TEDx event.", linkedin_post: "Post." };
  const bio = { linkedin_about: "About.", website_bio: "Bio.", signature_line: "Sig." };

  it("generateCopyKit saves the copy part only, never the bio lines it read before", async () => {
    mocks.runAction.mockResolvedValue({ ok: true, result: { output: { ...copy, bio_updates: { website_bio: "stale" } }, linterRan: true, llmCallId: "c" } });
    world({ talks: [{ data: { publication: "published", published_url: OLD } }, { data: published(NEW) }], plans: [{ data: { copy_kit: { linkedin_post: "Old.", bio_updates: { website_bio: "stale" } } } }] });
    mocks.rpc.mockResolvedValue({ data: "saved", error: null });
    expect(await generateCopyKit("talk")).toMatchObject({ ok: true });
    const [sent] = calls("save_launch_kit");
    expect(sent.p_part).toBe("copy");
    expect(sent.p_value).not.toHaveProperty("bio_updates");
    expect(sent.p_link).toBe(NEW);
    expect(sent.p_value.applied_url).toBe(NEW);
    expect(mocks.rpc).not.toHaveBeenCalledWith("save_launch_text", expect.anything());
  });

  it("updateBio saves only through part bio and does not read-then-write the kit", async () => {
    mocks.runAction.mockResolvedValue({ ok: true, result: { output: bio, linterRan: true, llmCallId: "c" } });
    world({ talks: [{ data: null }], plans: [{ data: { copy_kit: { linkedin_post: "Post." } } }] });
    mocks.rpc.mockResolvedValue({ data: "saved", error: null });
    expect(await updateBio("talk", bio)).toMatchObject({ ok: true });
    const [sent] = calls("save_launch_kit");
    expect(sent).toMatchObject({ p_part: "bio", p_value: bio, p_link: null, p_seen: null });
    expect(mocks.rpc).not.toHaveBeenCalledWith("save_launch_text", expect.anything());
  });

  it("passes the SPARK_BIO_LIMIT answer on unchanged", async () => {
    mocks.runAction.mockResolvedValue({ ok: false, code: "SPARK_BIO_LIMIT", message: "The free plan includes one bio rewrite, and you have used it." });
    world({ talks: [{ data: null }], plans: [{ data: { copy_kit: {} } }] });
    expect(await updateBio("talk", bio)).toMatchObject({ ok: false, code: "SPARK_BIO_LIMIT" });
  });
});

describe("A2-M23 upload tags", () => {
  const banned = ["TED", "speaker"].join(" ");
  const pack = { titles: ["One", "Two", "Three"], description: "A hook. A promise.", bio: "Bio.", tags: ["safety", banned] };

  it("one helper lists every text of a pack, tags included", () => {
    expect(packTexts(pack)).toEqual(["One", "Two", "Three", "A hook. A promise.", "Bio.", "safety", banned]);
  });
  it("saveUploadPack refuses the tag and names it", async () => {
    const r = await saveUploadPack("talk", pack);
    expect(r).toMatchObject({ ok: false, code: "COMPLIANCE" });
    expect((r as { message: string }).message).toContain(`in the tag "${banned}"`);
    expect(mocks.rpc).not.toHaveBeenCalled();
  });
  it("a clean pack is saved", async () => {
    mocks.rpc.mockResolvedValue({ data: null, error: null });
    expect(await saveUploadPack("talk", { ...pack, tags: ["safety"] })).toEqual({ ok: true });
  });
  it("generateUploadPack checks the generated tags too and does not save", async () => {
    mocks.runAction.mockResolvedValue({ ok: true, result: { output: pack, linterRan: true, llmCallId: "c" } });
    world({ talks: [{ data: null }], plans: [{ data: { upload_pack: null } }] });
    const r = await generateUploadPack("talk");
    expect(r).toMatchObject({ ok: false, code: "COMPLIANCE" });
    expect((r as { message: string }).message).toContain(banned);
    expect(mocks.rpc).not.toHaveBeenCalled();
  });
  it("packBlock names the tag, and parseTags reads typed text", () => {
    expect(packBlock(pack)?.tag).toBe(banned);
    expect(packBlock({ ...pack, tags: ["safety"] })).toBeNull();
    expect(parseTags("a, b,, c ,")).toEqual(["a", "b", "c"]);
  });
});

describe("insertLink keeps the old link from coming back", () => {
  it("replaces the old link with the new one in an edited copy", () => {
    expect(insertLink({ applied_url: OLD, linkedin_post: `x ${OLD}` }, NEW).linkedin_post).toBe(`x ${NEW}`);
  });
});
