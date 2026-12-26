import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { PublicDataUnavailable, supabasePublic } from "@/lib/supabase/public";
import { GET as getPublicCounts, revalidate as countsRevalidate } from "@/app/api/public-counts/route";
import OpenCallsPage, { revalidate as openCallsRevalidate } from "@/app/open-calls/page";

const origUrl = process.env.NEXT_PUBLIC_SUPABASE_URL;
const origAnon = process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY;

function restoreEnv() {
  if (origUrl === undefined) delete process.env.NEXT_PUBLIC_SUPABASE_URL;
  else process.env.NEXT_PUBLIC_SUPABASE_URL = origUrl;
  if (origAnon === undefined) delete process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY;
  else process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY = origAnon;
}

beforeEach(() => {
  vi.stubGlobal("React", { createElement });
});

afterEach(() => {
  restoreEnv();
  vi.unstubAllGlobals();
});

describe("public Supabase client and env-less ISR build safety", () => {
  it("keeps ISR revalidate exports enabled on /open-calls and /api/public-counts", () => {
    expect(openCallsRevalidate).toBe(3600);
    expect(countsRevalidate).toBe(60);
  });

  it("supabasePublic returns null when URL or anon key is missing or blank", () => {
    delete process.env.NEXT_PUBLIC_SUPABASE_URL;
    delete process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY;
    expect(supabasePublic()).toBeNull();

    process.env.NEXT_PUBLIC_SUPABASE_URL = "https://example.supabase.co";
    delete process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY;
    expect(supabasePublic()).toBeNull();

    delete process.env.NEXT_PUBLIC_SUPABASE_URL;
    process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY = "anon-key";
    expect(supabasePublic()).toBeNull();

    process.env.NEXT_PUBLIC_SUPABASE_URL = "   ";
    process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY = "anon-key";
    expect(supabasePublic()).toBeNull();
  });

  it("supabasePublic returns a client when both env vars are present", () => {
    process.env.NEXT_PUBLIC_SUPABASE_URL = "https://example.supabase.co";
    process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY = "anon-key";
    const client = supabasePublic();
    expect(client).not.toBeNull();
    expect(typeof client?.from).toBe("function");
  });

  it("/api/public-counts returns nulls instead of throwing when env vars are missing", async () => {
    delete process.env.NEXT_PUBLIC_SUPABASE_URL;
    delete process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY;
    const res = await getPublicCounts();
    expect(await res.json()).toEqual({ open_calls: null, founding_seats_remaining: null });
  });

  it("/open-calls renders an unavailable alert rather than empty or zero open calls when env vars are missing", async () => {
    delete process.env.NEXT_PUBLIC_SUPABASE_URL;
    delete process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY;
    const el = await OpenCallsPage();
    const html = renderToStaticMarkup(el);
    expect(html).toContain('role="alert"');
    expect(html).toContain("Open calls could not be loaded right now.");
    expect(html).not.toContain("No verified open calls this week.");
    expect(html).not.toContain("all 0 open calls");
  });

  it("/open-calls and /api/public-counts surface real responses and errors when env vars are present", async () => {
    process.env.NEXT_PUBLIC_SUPABASE_URL = "https://example.supabase.co";
    process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY = "anon-key";

    const fetchMock = vi.fn(async (input: string | URL | Request) => {
      const url = typeof input === "string" ? input : input instanceof URL ? input.toString() : input.url;
      if (url.includes("public_counts")) {
        return new Response(JSON.stringify({ open_calls: 7, founding_seats_remaining: 12 }), {
          status: 200,
          headers: { "content-type": "application/json" },
        });
      }
      if (url.includes("public_open_calls")) {
        return new Response(JSON.stringify([{ id: "e1", name: "TEDxTest", city: "London", country_code: "GB", event_date: "2027-03-01", theme: "Signal", last_verified_at: "2026-12-20T00:00:00Z" }]), {
          status: 200,
          headers: { "content-type": "application/json" },
        });
      }
      return new Response("not found", { status: 404 });
    });
    vi.stubGlobal("fetch", fetchMock);

    const countsRes = await getPublicCounts();
    expect(await countsRes.json()).toEqual({ open_calls: 7, founding_seats_remaining: 12 });

    const html = renderToStaticMarkup(await OpenCallsPage());
    expect(html).toContain("all 7 open calls");
    expect(html).toContain("TEDxTest");
    expect(html).not.toContain('role="alert"');

  });

  // Codex audit, finding 20. Both are regenerated on a timer (ISR). A failed database read that came back as an
  // ordinary response was stored in place of the last good one: an error page for an hour, unknown counts for a
  // minute, long after the database was back. A failed regeneration now throws, so Next keeps the last good response.
  describe("a database failure while regenerating", () => {
    const dbDown = () => vi.fn(async () => new Response(JSON.stringify({ message: "db error" }), { status: 500, headers: { "content-type": "application/json" } }));
    const withEnv = () => {
      process.env.NEXT_PUBLIC_SUPABASE_URL = "https://example.supabase.co";
      process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY = "anon-key";
    };
    afterEach(() => { vi.unstubAllEnvs(); });

    it("/api/public-counts throws instead of returning a response that would be cached", async () => {
      withEnv();
      vi.stubGlobal("fetch", dbDown());
      await expect(getPublicCounts()).rejects.toBeInstanceOf(PublicDataUnavailable);
    });

    it("/api/public-counts throws when the counts row is missing, and recovers on the next good read", async () => {
      withEnv();
      vi.stubGlobal("fetch", vi.fn(async () => new Response("[]", { status: 200, headers: { "content-type": "application/json" } })));
      await expect(getPublicCounts()).rejects.toBeInstanceOf(PublicDataUnavailable);
      vi.stubGlobal("fetch", vi.fn(async () => new Response(JSON.stringify({ open_calls: 3, founding_seats_remaining: 9 }), { status: 200, headers: { "content-type": "application/json" } })));
      expect(await (await getPublicCounts()).json()).toEqual({ open_calls: 3, founding_seats_remaining: 9 });
    });

    it("/open-calls throws instead of rendering the error card into the cache", async () => {
      withEnv();
      vi.stubGlobal("fetch", dbDown());
      await expect(OpenCallsPage()).rejects.toBeInstanceOf(PublicDataUnavailable);
    });

    it("/open-calls throws when only the count fails: a page without the total is not stored either", async () => {
      withEnv();
      vi.stubGlobal("fetch", vi.fn(async (input: string | URL | Request) => {
        const url = typeof input === "string" ? input : input instanceof URL ? input.toString() : input.url;
        if (url.includes("public_open_calls")) return new Response("[]", { status: 200, headers: { "content-type": "application/json" } });
        return new Response(JSON.stringify({ message: "db error" }), { status: 500, headers: { "content-type": "application/json" } });
      }));
      await expect(OpenCallsPage()).rejects.toBeInstanceOf(PublicDataUnavailable);
    });

    it("the production build's own prerender still gets a fallback, so a deploy does not fail on a database blip", async () => {
      withEnv();
      vi.stubEnv("NEXT_PHASE", "phase-production-build");
      vi.stubGlobal("fetch", dbDown());
      expect(await (await getPublicCounts()).json()).toEqual({ open_calls: null, founding_seats_remaining: null });
      const html = renderToStaticMarkup(await OpenCallsPage());
      expect(html).toContain('role="alert"');
      expect(html).toContain("Open calls could not be loaded right now.");
    });
  });
});
