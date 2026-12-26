import { describe, expect, it, vi, beforeEach } from "vitest";
import { isDeferredRoute } from "@/lib/routes/deferred";
import { createGateCheckoutLock } from "@/components/Gate";
import { computeJourney, type JourneyInput } from "@/lib/journey/recommender";

const portalMocks = vi.hoisted(() => ({
  currentUser: vi.fn(),
  supabaseAdmin: vi.fn(),
  createPortalSession: vi.fn(),
  reportError: vi.fn(),
}));

vi.mock("@/lib/supabase/server", () => ({
  currentUser: portalMocks.currentUser,
}));
vi.mock("@/lib/supabase/admin", () => ({
  supabaseAdmin: portalMocks.supabaseAdmin,
}));
vi.mock("@/lib/billing/checkout", () => ({
  createPortalSession: portalMocks.createPortalSession,
}));
vi.mock("@/lib/errors/report", () => ({
  reportError: portalMocks.reportError,
}));

import { POST as portalPost } from "@/app/api/billing/portal/route";

describe("#16 deferred route matching", () => {
  it("matches exact two-segment /deliver/* deferred routes", () => {
    for (const leaf of ["prompter", "runs", "plan", "event-day", "nerves", "readiness", "audiences"]) {
      expect(isDeferredRoute(["deliver", leaf])).toBe(true);
    }
  });

  it("rejects unrelated prefixes, single segments, and deeply nested paths", () => {
    expect(isDeferredRoute(["plan"])).toBe(false);
    expect(isDeferredRoute(["find", "plan"])).toBe(false);
    expect(isDeferredRoute(["foo", "bar", "plan"])).toBe(false);
    expect(isDeferredRoute(["deliver", "nested", "prompter"])).toBe(false);
    expect(isDeferredRoute(["amplify", "plan"])).toBe(false);
    expect(isDeferredRoute(["deliver", "unknown"])).toBe(false);
  });
});

describe("#12 Gate checkout double-click lock", () => {
  it("allows only one concurrent checkout attempt until released", () => {
    const lock = createGateCheckoutLock();
    expect(lock.tryAcquire()).toBe(true);
    expect(lock.tryAcquire()).toBe(false);
    lock.release();
    expect(lock.tryAcquire()).toBe(true);
  });
});

describe("#18 /api/billing/portal Stripe error handling", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    portalMocks.currentUser.mockResolvedValue({ id: "user-1" });
    portalMocks.supabaseAdmin.mockReturnValue({
      from: () => ({
        select: () => ({
          eq: () => ({
            order: async () => ({
              data: [{ stripe_customer_id: "cus_123", status: "active" }],
            }),
          }),
        }),
      }),
    });
  });

  it("returns 500 JSON message instead of throwing when Stripe fails", async () => {
    portalMocks.createPortalSession.mockRejectedValueOnce(new Error("stripe down"));
    const req = new Request("https://onebigtalk.com/api/billing/portal", { method: "POST" });
    const res = await portalPost(req);
    expect(res.status).toBe(500);
    const body = await res.json();
    expect(body).toEqual({
      error: "PORTAL_FAILED",
      message: "Could not open billing settings. Please try again.",
    });
    expect(portalMocks.reportError).toHaveBeenCalledOnce();
  });

  it("returns portal URL when Stripe succeeds", async () => {
    portalMocks.createPortalSession.mockResolvedValueOnce("https://billing.stripe.com/session/1");
    const req = new Request("https://onebigtalk.com/api/billing/portal", { method: "POST" });
    const res = await portalPost(req);
    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({ url: "https://billing.stripe.com/session/1" });
  });
});

describe("#56 Journey perform stage completion", () => {
  const base: JourneyInput = {
    path: "invited", stage: "perform", ideaCount: 1, ideaLocked: true, dossierChars: 600,
    trackedEvents: 0, applications: [], priorStages: 0, briefChars: 600, briefSaved: true, outlineFinal: true,
    scriptLocked: true, fitToTime: true, beatsMastered: 5, beatsTotal: 5,
    eventDate: "2026-12-24", published: false, launchSteps: 0,
    weekCompleted: 1, weekTarget: 3, weekPaused: false,
  };

  it("stays in progress on the morning and evening of the event day", () => {
    const morning = computeJourney({ ...base, now: new Date("2026-12-24T00:01:00Z") });
    expect(morning.find((s) => s.stage === "perform")?.state).toBe("in_progress");

    const evening = computeJourney({ ...base, now: new Date("2026-12-24T22:00:00Z") });
    expect(evening.find((s) => s.stage === "perform")?.state).toBe("in_progress");
  });

  it("marks perform done once the event day has passed", () => {
    const nextDay = computeJourney({ ...base, now: new Date("2026-12-25T00:00:01Z") });
    expect(nextDay.find((s) => s.stage === "perform")?.state).toBe("done");
  });
});
