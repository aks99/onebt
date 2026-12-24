import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { describe, expect, it } from "vitest";
import { STANDARD_PLAN } from "@/lib/amplify/rules";
import { safeProps, scrubAnalyticsProperties, scrubCapturedEvent } from "@/lib/analytics/events";
import { stagesDoneText, summarizePath } from "@/lib/journey/progress";
import { computeJourney, nextBestAction, type JourneyInput } from "@/lib/journey/recommender";
import { postOnboardingLanding, TOUR_TODAY_LANDING_SINCE } from "@/lib/onboarding/landing";
import { resolveStep, TOUR_CLOSE_LABEL, TOUR_SKIP_LABEL } from "@/lib/tour/copy";
import { cardMaxBounds, edgeMargin, layoutSpotlight, MARGIN, MARGIN_TIGHT } from "@/lib/tour/geometry";
import { seenHowOf } from "@/lib/tour/storage";
import type { Rect } from "@/lib/tour/types";

// Codex integrated audit, Batch C (Quick Tour findings), the parts that need no browser:
// findings 6, 35, 36, 39, 40, 53, 56 and 57. The screen side is in codex-c-tour-dom, codex-c-analytics-dom
// and codex-c-dashboard-dom.

const read = (rel: string) => readFileSync(resolve(process.cwd(), rel), "utf8");

describe("finding 6: the parked onboarding cutoff keeps every account on /journey", () => {
  it("stays parked on the placeholder", () => {
    expect(TOUR_TODAY_LANDING_SINCE).toBe("SET-IN-STEP-0");
  });

  it("falls back to /journey for the parked placeholder SET-IN-STEP-0, whatever the account's age", () => {
    // Date.parse reads this text as 1 January 2000. The helper must never let it get that far.
    expect(Number.isFinite(Date.parse("SET-IN-STEP-0"))).toBe(true);
    for (const created of ["2023-03-04T10:00:00Z", "2026-12-24T09:00:00.123456Z", "2031-01-01T00:00:00+00:00"]) {
      expect(postOnboardingLanding(created, "SET-IN-STEP-0")).toBe("/journey");
      // The default argument is the parked constant.
      expect(postOnboardingLanding(created)).toBe("/journey");
    }
  });

  it("rejects every cutoff that is not a full UTC instant", () => {
    const created = "2030-06-01T12:00:00Z";
    const bad = [
      "", "   ", "SET-IN-STEP-1", "2027", "2027-01-05", "2027-01-05T00:00", "2027-01-05T00:00:00", "2027-01-05 00:00:00Z",
      "2027-01-05t00:00:00z", "Jan 5 2027", "1/5/2027", "2027-01-05T00:00:00+05:30", "2027-01-05T00:00:00-08:00",
      "2027-13-05T00:00:00Z", "2027-02-30T00:00:00Z", "2027-01-05T24:00:00Z", "2027-01-05T00:60:00Z", "2027-01-05T00:00:60Z",
      "2027-01-05T00:00:00Z junk", "0",
    ];
    for (const since of bad) expect(postOnboardingLanding(created, since), since).toBe("/journey");
  });

  it("sends accounts created at or after a valid UTC cutoff to /today and earlier ones to /journey", () => {
    const since = "2027-01-05T00:00:00Z";
    expect(postOnboardingLanding("2027-01-05T00:00:00Z", since)).toBe("/today");
    expect(postOnboardingLanding("2027-01-05T00:00:00.000001Z", since)).toBe("/today");
    expect(postOnboardingLanding("2027-01-06T08:30:00.123456+00:00", since)).toBe("/today");
    expect(postOnboardingLanding("2027-01-04T23:59:59.999999Z", since)).toBe("/journey");
    expect(postOnboardingLanding("2023-03-04T10:00:00Z", since)).toBe("/journey");
    // An account time written with an offset is still one instant: 01:00 at +02:00 is 23:00 UTC the day before.
    expect(postOnboardingLanding("2027-01-05T01:00:00+02:00", since)).toBe("/journey");
    expect(postOnboardingLanding("2027-01-05T02:00:00+02:00", since)).toBe("/today");
    expect(postOnboardingLanding("2027-01-05T00:00:00Z", "2027-01-05T00:00:00+00:00")).toBe("/today");
  });

  it("falls back to /journey when the account's creation time is missing or malformed", () => {
    const since = "2027-01-05T00:00:00Z";
    for (const created of [null, undefined, "", "not a date", "SET-IN-STEP-0", "2028-01-01", "2028-02-30T00:00:00Z"]) {
      expect(postOnboardingLanding(created, since), String(created)).toBe("/journey");
    }
  });

  it("is still what the acknowledgement action redirects to", () => {
    expect(read("app/onboarding/actions.ts")).toContain("redirect(postOnboardingLanding(user.created_at))");
  });
});

describe("finding 35: addresses the analytics SDK adds are reduced before an event is sent", () => {
  const uuid = "12345678-1234-1234-1234-1234567890ab";
  const origin = "https://app.example.com";

  it("replaces the application id and drops the query and fragment in every address property", () => {
    const event = {
      event: "tour_completed",
      uuid: "01a2a771-2dc1-7650-b75a-37a8fad2e922",
      properties: {
        step: 6, id: "finish", kind: "auto", dest: "applications",
        distinct_id: "01a2a771-2da9-74ac-8186-b905796fad55",
        $session_id: "01a2a771-2dbb-7c50-b5a2-52cb0cc68731",
        $current_url: `${origin}/today?tour=1#top`,
        $pathname: "/today",
        $referrer: `${origin}/find/applications/${uuid}?x=1`,
        $referring_domain: "app.example.com",
        $session_entry_url: `${origin}/find/applications/${uuid}?secret=1#frag`,
        $session_entry_pathname: `/find/applications/${uuid}`,
        $session_entry_referrer: `${origin}/find/applications/${uuid}`,
        $prev_pageview_pathname: `/find/applications/${uuid}`,
        $initial_current_url: `${origin}/login?email=someone%40example.com`,
        some_future_sdk_field: `${origin}/find/applications/${uuid}?k=v`,
        $set: { $current_url: `${origin}/find/applications/${uuid}?a=b` },
        $set_once: { $initial_referrer: `${origin}/find/applications/${uuid}`, $initial_pathname: `/find/applications/${uuid}` },
      },
      $set: { $current_url: `${origin}/find/applications/${uuid}` },
      $set_once: { $initial_current_url: `${origin}/find/applications/${uuid}?z=1` },
    };
    const out = scrubCapturedEvent(event);
    expect(out).toBe(event);
    const text = JSON.stringify(out);
    expect(text).not.toContain(uuid);
    expect(text).not.toContain("secret");
    expect(text).not.toContain("someone");
    expect(text).not.toContain("?");
    expect(text).not.toContain("#");
    expect(event.properties.$session_entry_url).toBe(`${origin}/find/applications/:id`);
    expect(event.properties.$referrer).toBe(`${origin}/find/applications/:id`);
    expect(event.properties.$session_entry_pathname).toBe("/find/applications/:id");
    expect(event.properties.$prev_pageview_pathname).toBe("/find/applications/:id");
    expect(event.properties.$current_url).toBe(`${origin}/today`);
    expect(event.properties.some_future_sdk_field).toBe(`${origin}/find/applications/:id`);
    expect(event.properties.$set_once.$initial_pathname).toBe("/find/applications/:id");
    expect(event.$set.$current_url).toBe(`${origin}/find/applications/:id`);
  });

  it("keeps the SDK's own identifiers and the fixed tour properties as they are", () => {
    const properties: Record<string, unknown> = {
      ...safeProps({ step: 2, id: "pillars", kind: "replay", how: "escaped" }),
      distinct_id: "01a2a771-2da9-74ac-8186-b905796fad55",
      $session_id: "01a2a771-2dbb-7c50-b5a2-52cb0cc68731",
      $device_id: "01a2a771-2da9-74ac-8186-b905796fad55",
      $referrer: "$direct",
      $host: "app.example.com",
      $raw_user_agent: "Mozilla/5.0 (X11; Linux x86_64)",
    };
    const before = JSON.parse(JSON.stringify(properties));
    scrubAnalyticsProperties(properties);
    expect(properties).toEqual(before);
  });

  it("is safe on a dropped event and on values that are not property bags", () => {
    expect(scrubCapturedEvent(null)).toBeNull();
    expect(() => scrubAnalyticsProperties(undefined)).not.toThrow();
    expect(() => scrubAnalyticsProperties("text")).not.toThrow();
    expect(() => scrubAnalyticsProperties(["/find/applications/x"])).not.toThrow();
  });

  it("is the before_send hook of the one place the browser SDK is started", () => {
    expect(read("lib/analytics/client.ts")).toContain("before_send: (event) => scrubCapturedEvent(event)");
    const pageViews = read("components/analytics/PageViews.tsx");
    expect(pageViews).toContain("posthog.init(key, posthogClientOptions())");
    expect(pageViews).not.toContain("before_send");
  });
});

describe("finding 36: the stored record says how the tour was seen", () => {
  it("reads opened and the ways a tour ends, and nothing else", () => {
    expect(seenHowOf('{"v":1,"at":1,"how":"opened","step":0}')).toBe("opened");
    expect(seenHowOf('{"v":1,"at":1,"how":"skipped","step":2}')).toBe("skipped");
    expect(seenHowOf('{"v":1,"at":1,"how":"completed","step":6}')).toBe("completed");
    expect(seenHowOf('{"v":1}')).toBeNull();
    expect(seenHowOf('{"how":"synced"}')).toBeNull();
    expect(seenHowOf("1")).toBeNull();
    expect(seenHowOf("not json")).toBeNull();
    expect(seenHowOf(null)).toBeNull();
  });
});

describe("finding 39: the last card can be left and can go back", () => {
  it("offers Close tour and Back on the finish card, and Skip tour on every card before it", () => {
    const finish = resolveStep(6, { firstName: "Ash", nextStep: "Write your Idea Brief" });
    expect(finish.kind).toBe("finish");
    expect(finish.showSkip).toBe(true);
    expect(finish.skipLabel).toBe(TOUR_CLOSE_LABEL);
    expect(finish.showBack).toBe(true);
    for (let i = 0; i < 6; i++) {
      const r = resolveStep(i, { firstName: "Ash", nextStep: null });
      expect(r.showSkip).toBe(true);
      expect(r.skipLabel).toBe(TOUR_SKIP_LABEL);
    }
    expect(resolveStep(0, { firstName: null, nextStep: null }).showBack).toBe(false);
    expect(TOUR_CLOSE_LABEL).toBe("Close tour");
  });
});

describe("finding 40: a viewport pinched down by zoom", () => {
  it("gives up its margin before the card is squeezed, and keeps the full margin when there is room", () => {
    expect(edgeMargin(667)).toBe(MARGIN);
    expect(edgeMargin(180)).toBe(MARGIN);
    expect(edgeMargin(170)).toBe(11);
    expect(edgeMargin(133)).toBe(MARGIN_TIGHT);
    expect(edgeMargin(75)).toBe(MARGIN_TIGHT);
    // 5x zoom on a 375x667 phone: the card had 43x101 of the 75x133 visible pixels. It now has 67x125.
    expect(cardMaxBounds({ left: 300, top: 400, width: 75, height: 133 })).toEqual({ width: 67, height: 125 });
    // Unchanged at ordinary sizes.
    expect(cardMaxBounds({ left: 0, top: 0, width: 375, height: 667 })).toEqual({ width: 343, height: 635 });
    expect(cardMaxBounds({ left: 0, top: 0, width: 1440, height: 900 })).toEqual({ width: 370, height: 868 });
  });

  it("still keeps the card inside the visible viewport at 5x zoom", () => {
    const vp: Rect = { left: 300, top: 400, width: 75, height: 133 };
    const layout = layoutSpotlight(
      { viewport: vp, insets: { top: 0, bottom: 0 }, target: { left: 310, top: 410, width: 50, height: 44 }, compact: null, card: { width: 370, height: 260 } },
      { prefer: ["bottom", "top", "right", "left"], scroll: true },
    );
    expect(layout.mode).toBe("center");
    expect(layout.card.maxWidth).toBe(67);
    expect(layout.card.maxHeight).toBe(125);
    expect(layout.card.left).toBeGreaterThanOrEqual(vp.left);
    expect(layout.card.top).toBeGreaterThanOrEqual(vp.top);
    expect(layout.card.left + layout.card.maxWidth).toBeLessThanOrEqual(vp.left + vp.width);
    expect(layout.card.top + layout.card.maxHeight).toBeLessThanOrEqual(vp.top + vp.height);
  });

  it("lets the whole card scroll, with the text keeping a minimum height and passing its scroll on", () => {
    const css = read("app/styles/tour.css");
    const card = css.slice(css.indexOf(".obt-tour-card {"), css.indexOf("}", css.indexOf(".obt-tour-card {")));
    expect(card).toContain("overflow: auto;");
    expect(card).toContain("overscroll-behavior: contain;");
    const text = css.slice(css.indexOf(".obt-tour-text {"), css.indexOf("}", css.indexOf(".obt-tour-text {")));
    expect(text).toContain("min-height: 40px;");
    expect(text).toContain("overflow-y: auto;");
    expect(text).not.toContain("overscroll-behavior: contain");
  });
});

describe("finding 53: a target that is off screen is not lit", () => {
  const card = { width: 160, height: 120 };

  it("centres the card when a fixed navigation target is panned out of view sideways", () => {
    // The audit's case: a 187.5px wide visual viewport, the phone's Me tab at left 315.
    const layout = layoutSpotlight(
      { viewport: { left: 0, top: 0, width: 187.5, height: 333.5 }, insets: { top: 0, bottom: 56 }, target: { left: 315, top: 285, width: 56, height: 44 }, compact: null, card },
      { prefer: ["bottom", "left", "top", "right"], scroll: false },
    );
    expect(layout.mode).toBe("center");
    expect(layout.reason).toBe("no-target");
    expect(layout.hole).toBeNull();
    expect(layout.subject).toBeNull();
  });

  it("centres the card when a fixed target is off the top or the bottom of the viewport", () => {
    const vp: Rect = { left: 0, top: 300, width: 375, height: 300 };
    for (const target of [{ left: 300, top: 6, width: 56, height: 44 }, { left: 300, top: 640, width: 56, height: 44 }]) {
      const layout = layoutSpotlight(
        { viewport: vp, insets: { top: 0, bottom: 0 }, target, compact: null, card },
        { prefer: ["bottom", "top"], scroll: false },
      );
      expect(layout.mode).toBe("center");
      expect(layout.hole).toBeNull();
    }
  });

  it("centres the card when only a sliver of a wide page target is left on screen", () => {
    const layout = layoutSpotlight(
      { viewport: { left: 0, top: 0, width: 375, height: 667 }, insets: { top: 56, bottom: 56 }, target: { left: 355, top: 200, width: 343, height: 140 }, compact: null, card },
      { prefer: ["bottom", "top"], scroll: true },
    );
    expect(layout.mode).toBe("center");
    expect(layout.hole).toBeNull();
  });

  it("still lights a fixed target that is on screen, with a hole that has real width", () => {
    const layout = layoutSpotlight(
      { viewport: { left: 0, top: 0, width: 375, height: 667 }, insets: { top: 0, bottom: 56 }, target: { left: 315, top: 617, width: 56, height: 44 }, compact: null, card },
      { prefer: ["bottom", "left", "top", "right"], scroll: false },
    );
    expect(layout.mode).toBe("spotlight");
    expect(layout.hole?.width).toBeGreaterThan(44);
    expect(layout.hole?.height).toBeGreaterThan(44);
  });
});

describe("finding 56: a finished launch plan has no next launch step", () => {
  const published: JourneyInput = {
    path: "published", stage: "amplify", ideaCount: 1, ideaLocked: true, dossierChars: 900, trackedEvents: 0, applications: [],
    priorStages: 0, briefChars: 800, briefSaved: true, outlineFinal: true, scriptLocked: true, fitToTime: true, beatsMastered: 10,
    beatsTotal: 10, published: true, launchSteps: 0, weekCompleted: 0, weekTarget: 3, weekPaused: false, now: new Date("2026-12-24T12:00:00Z"),
  };

  it("does not say Do the next launch step when all 15 standard plan items are done", () => {
    const plan = STANDARD_PLAN.map((item) => ({ ...item, done: true }));
    expect(plan).toHaveLength(15);
    const input = { ...published, launchSteps: plan.filter((i) => i.done).length, launchTotal: plan.length };
    const summary = summarizePath(computeJourney(input));
    expect(stagesDoneText(summary.done, summary.total)).toBe("7 of 7 stages done");
    const action = nextBestAction(input);
    expect(action.title).not.toBe("Do the next launch step");
    expect(action.title).toBe("Look back over your finished launch plan");
    expect(action.reason).toBe("because all 15 steps of your launch plan are done");
    expect(action.href).toBe("/amplify/launch");
    expect(action.alt?.href).toBe("/amplify/launch#bio");
  });

  it("still points at the next step while one is left, and at setting the plan up when none is done", () => {
    expect(nextBestAction({ ...published, launchSteps: 14, launchTotal: 15 }).title).toBe("Do the next launch step");
    expect(nextBestAction({ ...published, launchSteps: 0, launchTotal: 15 }).title).toBe("Set up your launch plan");
    // A caller that does not know the plan's length keeps the earlier behaviour.
    expect(nextBestAction({ ...published, launchSteps: 6 }).title).toBe("Do the next launch step");
    expect(nextBestAction({ ...published, launchSteps: 1, launchTotal: 1 }).reason).toBe("because the one step of your launch plan is done");
  });

  it("is told the plan's length by the journey loader", () => {
    const talks = read("lib/talks.ts");
    expect(talks).toContain("launchSteps: planSteps,");
    expect(talks).toContain("launchTotal: planItems.length,");
  });
});

describe("finding 57: the Today loader says when the saved-target count failed", () => {
  it("passes the count query's error to the view instead of letting 0 stand for it", () => {
    const page = read("app/(app)/today/page.tsx");
    expect(page).toContain("savedTargetsCount={targets.count ?? 0}");
    expect(page).toContain("savedTargetsError={!!targets.error}");
  });
});
