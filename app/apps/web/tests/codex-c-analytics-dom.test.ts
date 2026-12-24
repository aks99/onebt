// @vitest-environment jsdom
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import posthog from "posthog-js";
import { posthogClientOptions } from "@/lib/analytics/client";
import { safePath } from "@/lib/analytics/events";
import { trackTour } from "@/lib/tour/analytics";

// Codex integrated audit, Batch C, finding 35. The installed analytics SDK is the real one, started with the
// product's own options. Delivery is intercepted after the product's before_send hook has run, so what is
// asserted here is exactly what would have been queued for sending.

const uuid = "12345678-1234-1234-1234-1234567890ab";
const sent: Array<{ event: string; properties: Record<string, unknown> }> = [];

beforeAll(() => {
  vi.stubGlobal("fetch", vi.fn(async () => new Response("{}")));
  process.env.NEXT_PUBLIC_POSTHOG_KEY = "phc_codex_c_test";
  // The member arrives on an application page, from another application page.
  Object.defineProperty(document, "referrer", { configurable: true, get: () => `http://localhost:3000/find/applications/${uuid}?from=list` });
  window.history.replaceState(null, "", `/find/applications/${uuid}?secret=1#notes`);

  const options = posthogClientOptions();
  const scrub = options.before_send;
  if (typeof scrub !== "function") throw new Error("the product's before_send hook is missing");
  posthog.init("phc_codex_c_test", {
    ...options,
    // The test runner's browser reads as a bot to the SDK, and flags would need the network.
    opt_out_useragent_filter: true,
    advanced_disable_flags: true,
    before_send: (event) => {
      const out = scrub(event);
      if (out) sent.push(JSON.parse(JSON.stringify(out)));
      return null;
    },
  });
});

afterAll(() => {
  delete process.env.NEXT_PUBLIC_POSTHOG_KEY;
  vi.unstubAllGlobals();
});

describe("finding 35: tour analytics never carries a private application id", () => {
  it("scrubs the session entry address and the referrer the SDK adds to a tour event", () => {
    // Same tab: the application page first, then Today, where the tour is finished.
    posthog.capture("$pageview", { path: safePath(window.location.pathname) });
    window.history.pushState(null, "", "/today");
    posthog.capture("$pageview", { path: safePath(window.location.pathname) });
    trackTour("tour_completed", { step: 6, id: "finish", kind: "auto", dest: "applications" });

    expect(sent.map((e) => e.event)).toEqual(["$pageview", "$pageview", "tour_completed"]);
    const tour = sent[2].properties;

    // The SDK really did add these, so the check below is not vacuous.
    expect(tour.$session_entry_url).toBe("http://localhost:3000/find/applications/:id");
    expect(tour.$session_entry_pathname).toBe("/find/applications/:id");
    expect(tour.$referrer).toBe("http://localhost:3000/find/applications/:id");
    expect(tour.$session_entry_referrer).toBe("http://localhost:3000/find/applications/:id");
    expect(tour.$current_url).toBe("http://localhost:3000/today");
    expect(sent[1].properties.$prev_pageview_pathname).toBe("/find/applications/:id");

    // The fixed tour properties and the SDK's own identity are untouched.
    expect(tour).toMatchObject({ step: 6, id: "finish", kind: "auto", dest: "applications" });
    expect(String(tour.distinct_id)).toMatch(/^[0-9a-f-]{36}$/);
    expect(String(tour.$session_id)).toMatch(/^[0-9a-f-]{36}$/);

    // Nothing in any event that would have been sent names the application, its query string or its fragment.
    const everything = JSON.stringify(sent);
    expect(everything).not.toContain(uuid);
    expect(everything).not.toContain("secret=1");
    expect(everything).not.toContain("from=list");
    expect(everything).not.toContain("#notes");
  });
});
