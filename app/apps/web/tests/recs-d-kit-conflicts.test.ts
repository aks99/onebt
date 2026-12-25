import { beforeEach, describe, expect, it, vi } from "vitest";
import { POST } from "@/app/api/phase2/amplify/route";
import { createSaveQueue } from "@/lib/phase2-client";

// Whole-document saves (quote kit, press kit, article pitches, slides checklist) are optimistic: a save changes the row
// only if it is still the one the screen last saw. The database is played by a small in-memory table whose
// updated_at moves on every write, as the touch trigger does, with microseconds like the real one.

const state = vi.hoisted(() => ({ rows: new Map<string, Record<string, unknown>>(), tick: 0 }));
vi.mock("@/lib/supabase/server", () => ({ currentUser: async () => ({ id: "u1" }), supabaseServer: async () => ({ from: (t: string) => table(t) }) }));
vi.mock("@/lib/phase2-gate", () => ({ phase2Gate: async () => ({ ok: true }) }));

const stamp = () => `2026-12-25T10:00:00.${String(++state.tick).padStart(6, "0")}+00:00`;
function table(name: string) {
  const key = `${name}:talk`;
  if (name === "feature_flags") return chain(() => ({ data: { enabled: true }, error: null }));
  if (name === "talks") return chain(() => ({ data: { id: "talk", publication: "published", published_url: "https://youtu.be/aaaaaaAAAA1" }, error: null }));
  let mode: "select" | "insert" | "update" | "upsert" = "select"; let values: Record<string, unknown> = {}; const eqs: Record<string, unknown> = {};
  const t: Record<string, any> = {
    select: () => t, eq: (k: string, v: unknown) => { eqs[k] = v; return t; },
    insert: (v: Record<string, unknown>) => { mode = "insert"; values = v; return t; },
    update: (v: Record<string, unknown>) => { mode = "update"; values = v; return t; },
    upsert: (v: Record<string, unknown>) => { mode = "upsert"; values = v; return t; },
    maybeSingle: async () => {
      const row = state.rows.get(key);
      if (mode === "insert") { if (row) return { data: null, error: { code: "23505", message: "duplicate" } }; const r = { ...values, updated_at: stamp() }; state.rows.set(key, r); return { data: { updated_at: r.updated_at }, error: null }; }
      if (mode === "upsert") { const r = { ...(row ?? {}), ...values, updated_at: stamp() }; state.rows.set(key, r); return { data: { updated_at: r.updated_at }, error: null }; }
      if (mode === "update") { if (!row || (eqs.updated_at !== undefined && row.updated_at !== eqs.updated_at)) return { data: null, error: null }; const r = { ...row, ...values, updated_at: stamp() }; state.rows.set(key, r); return { data: { updated_at: r.updated_at }, error: null }; }
      return { data: row ?? null, error: null };
    },
  };
  return t;
}
function chain(answer: () => unknown) { const t: Record<string, any> = {}; for (const m of ["select", "eq"]) t[m] = () => t; t.maybeSingle = async () => answer(); return t; }

const post = async (resource: string, payload: Record<string, unknown>) => {
  const res = await POST(new Request("https://example.com/api", { method: "POST", body: JSON.stringify({ resource, talkId: "talk", payload }) }));
  return { status: res.status, body: await res.json() };
};
const quotes = (text: string) => ({ quotes: [{ text }], carousel: [] });
beforeEach(() => { state.rows.clear(); state.tick = 0; });

describe("optimistic whole-document saves", () => {
  it("first save racing first save: one inserts, the other gets KIT_CHANGED and nothing of the winner is overwritten", async () => {
    const a = await post("quote_kit", { ...quotes("Tab A"), seen: null });
    const b = await post("quote_kit", { ...quotes("Tab B"), seen: null });
    expect(a.status).toBe(200);
    expect(b).toMatchObject({ status: 409, body: { error: "KIT_CHANGED" } });
    expect((state.rows.get("quote_kits:talk")!.quotes as { text: string }[])[0].text).toBe("Tab A");
  });

  it("two tabs on a saved row: the second save carries a stale stamp and is refused", async () => {
    const first = await post("pitch_article", { article_title: "T", article_body: "v1", podcast_pitches: [], seen: null });
    const seen = first.body.updated_at as string;
    expect((await post("pitch_article", { article_title: "T", article_body: "tab A", podcast_pitches: [], seen })).status).toBe(200);
    const stale = await post("pitch_article", { article_title: "T", article_body: "tab B", podcast_pitches: [], seen });
    expect(stale).toMatchObject({ status: 409, body: { error: "KIT_CHANGED" } });
    expect(state.rows.get("pitch_articles:talk")!.article_body).toBe("tab A");
  });

  it.each([
    ["quote_kit", quotes("x")],
    ["press_kit", { content: { one_sentence_idea: "Idea", bio: "Bio" } }],
    ["pitch_article", { article_title: "T", article_body: "b", podcast_pitches: [] }],
    ["slides_checklist", { items: [], notes: "n" }],
  ])("%s answers with the new updated_at and refuses an old one", async (resource, payload) => {
    const first = await post(resource, { ...payload, seen: null });
    expect(first.status).toBe(200);
    expect(typeof first.body.updated_at).toBe("string");
    const second = await post(resource, { ...payload, seen: first.body.updated_at });
    expect(second.status).toBe(200);
    expect(second.body.updated_at).not.toBe(first.body.updated_at);
    expect((await post(resource, { ...payload, seen: first.body.updated_at })).status).toBe(409);
  });

  it("an old tab that sends no seen still saves by upsert and gets a stamp back", async () => {
    const r = await post("slides_checklist", { items: [], notes: "old tab" });
    expect(r.status).toBe(200);
    expect(r.body.updated_at).toBeTruthy();
    expect((await post("slides_checklist", { items: [], notes: "old tab again" })).status).toBe(200);
  });

  it("the stamp is compared as the exact text, microseconds included", async () => {
    const first = await post("quote_kit", { ...quotes("a"), seen: null });
    const trimmed = (first.body.updated_at as string).replace(/\.(\d{3})\d{3}/, ".$1");
    expect((await post("quote_kit", { ...quotes("b"), seen: trimmed })).status).toBe(409);
  });
});

describe("saves queued in one tab", () => {
  it("two saves in a row each carry the stamp from the one before, so a member never conflicts with their own autosave", async () => {
    const seenBy: unknown[] = [];
    vi.stubGlobal("fetch", vi.fn(async (_u: string, init: { body: string }) => {
      const body = JSON.parse(init.body);
      seenBy.push(body.payload.seen);
      const r = await post(body.resource, body.payload);
      return new Response(JSON.stringify(r.body), { status: r.status });
    }));
    const q = createSaveQueue(null);
    // Both are started at once, as two quick autosaves would be; the second must wait for the first.
    const [one, two] = await Promise.all([q.save("quote_kit", "talk", quotes("first")), q.save("quote_kit", "talk", quotes("second"))]);
    expect(one.ok && two.ok).toBe(true);
    expect(seenBy[0]).toBeNull();
    expect(seenBy[1]).toBe(one.data.updated_at);
    expect((state.rows.get("quote_kits:talk")!.quotes as { text: string }[])[0].text).toBe("second");
    vi.unstubAllGlobals();
  });

  it("out-of-order completion: a slow first reply does not let the second go out with an old stamp", async () => {
    let release!: () => void;
    const order: string[] = [];
    vi.stubGlobal("fetch", vi.fn(async (_u: string, init: { body: string }) => {
      const body = JSON.parse(init.body);
      const label = body.payload.quotes[0].text as string;
      if (label === "slow") await new Promise<void>((r) => { release = r; });
      const r = await post(body.resource, body.payload);
      order.push(label);
      return new Response(JSON.stringify(r.body), { status: r.status });
    }));
    const q = createSaveQueue(null);
    const slow = q.save("quote_kit", "talk", quotes("slow"));
    const fast = q.save("quote_kit", "talk", quotes("fast"));
    await Promise.resolve(); await Promise.resolve();
    release();
    expect((await slow).ok && (await fast).ok).toBe(true);
    expect(order).toEqual(["slow", "fast"]);
    vi.unstubAllGlobals();
  });

  it("an old client with an unknown stamp sends no seen, then follows the stamps it is given", async () => {
    const sent: Record<string, unknown>[] = [];
    vi.stubGlobal("fetch", vi.fn(async (_u: string, init: { body: string }) => {
      const body = JSON.parse(init.body); sent.push(body.payload);
      const r = await post(body.resource, body.payload);
      return new Response(JSON.stringify(r.body), { status: r.status });
    }));
    const q = createSaveQueue(undefined);
    await q.save("slides_checklist", "talk", { items: [], notes: "1" });
    await q.save("slides_checklist", "talk", { items: [], notes: "2" });
    expect("seen" in sent[0]).toBe(false);
    expect(typeof sent[1].seen).toBe("string");
    vi.unstubAllGlobals();
  });

  it("after a conflict the queue keeps the stamp it has, so the member's next save is still refused until they reload", async () => {
    vi.stubGlobal("fetch", vi.fn(async (_u: string, init: { body: string }) => {
      const body = JSON.parse(init.body); const r = await post(body.resource, body.payload);
      return new Response(JSON.stringify(r.body), { status: r.status });
    }));
    await post("quote_kit", { ...quotes("other tab"), seen: null });
    const q = createSaveQueue(null);
    const r = await q.save("quote_kit", "talk", quotes("mine"));
    expect(r).toMatchObject({ ok: false, code: "KIT_CHANGED" });
    expect(r.message).toContain("Copy anything you want to keep, then reload");
    expect((await q.save("quote_kit", "talk", quotes("mine again"))).ok).toBe(false);
    vi.unstubAllGlobals();
  });
});
