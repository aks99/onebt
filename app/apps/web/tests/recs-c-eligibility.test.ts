import { describe, expect, it } from "vitest";
import { callIsOpenNow, callTakesApplications } from "@/lib/catalogue/openNow";
import { scoreEvent, type MatchEvent } from "@/lib/catalogue/matching";

// Astra Phase 2, Priority 3: one eligibility calculation. The truth table below is the rule written out the way the
// database writes it (call_is_accepting, migration 0039): not expired, status open or rolling, deadline not passed, event
// not over. The member Finder's open count, the card's "Tell me when it opens" and the Finder's Apply list must all
// follow from it. (The public preview's view is checked in the report: it still reads status = 'open' only.)

const NOW = new Date("2026-06-15T10:00:00Z");
const TODAY = "2026-06-15";
const STATUSES = ["open", "rolling", "announced", "closed", "nomination", "invitation_only", "stale", "unknown"];
const DATES: [string, string | null][] = [["none", null], ["yesterday", "2026-06-14"], ["today", "2026-06-15"], ["tomorrow", "2026-06-16"]];

// call_is_accepting, as SQL states it.
const accepting = (e: { expired: boolean; status: string; deadline: string | null; eventDate: string | null }) =>
  !e.expired && ["open", "rolling"].includes(e.status) && (e.deadline === null || e.deadline >= TODAY) && (e.eventDate === null || e.eventDate >= TODAY);

const grid = STATUSES.flatMap((status) => DATES.flatMap(([dn, deadline]) => DATES.flatMap(([en, eventDate]) => [false, true].map((expired) => ({ status, deadline, eventDate, expired, label: `${status}, deadline ${dn}, event ${en}${expired ? ", expired" : ""}` })))));
const ev = (g: (typeof grid)[number]): MatchEvent => ({ id: "e", name: "TEDxPune", city: "Pune", region: null, country_code: "IN", lat: null, lng: null, event_type: "standard", event_date: g.eventDate, theme: null, theme_history: [], tags: [], application_status: g.status, application_deadline: g.deadline, status_label: null, local_connection_required: null, pitch_video_required: null, talk_length_target: null, last_verified_at: TODAY, expired: g.expired, curator_verified: true });
const idea = { title: null, throughline: null, belief: null };
const profile = { city: null, region: null, country_code: null, travel_radius_km: null };

describe("is a call open now", () => {
  it(`agrees with call_is_accepting on all ${grid.length} combinations`, () => {
    for (const g of grid) expect(callIsOpenNow({ expired: g.expired, application_status: g.status, application_deadline: g.deadline, event_date: g.eventDate }, TODAY), g.label).toBe(accepting(g));
  });
  it("treats a missing event date and a missing deadline as no limit, and today as still open", () => {
    expect(callIsOpenNow({ application_status: "open" }, TODAY)).toBe(true);
    expect(callIsOpenNow({ application_status: "rolling", application_deadline: TODAY, event_date: TODAY }, TODAY)).toBe(true);
    expect(callIsOpenNow({ application_status: "announced" }, TODAY)).toBe(false);
  });
});

describe("the Finder's Apply list follows from the same rule", () => {
  it("an event that is open now is always in Apply, so the open count never counts something the list hides", () => {
    for (const g of grid) if (accepting(g)) expect(scoreEvent(idea, profile, ev(g), NOW).bucket, g.label).toBe("apply");
  });
  it("an event whose date has passed, that is expired, or whose deadline has passed is never in Apply", () => {
    for (const g of grid) {
      const over = g.expired || (g.eventDate !== null && g.eventDate < TODAY) || (g.deadline !== null && g.deadline < TODAY);
      if (over) expect(scoreEvent(idea, profile, ev(g), NOW).bucket, g.label).toBe("watch");
    }
  });
  it("closed, invitation-only, nomination and stale calls are never in Apply", () => {
    for (const g of grid) if (["closed", "invitation_only", "nomination", "stale"].includes(g.status)) expect(scoreEvent(idea, profile, ev(g), NOW).bucket, g.label).toBe("watch");
  });
  it("an announced or unknown call is in Apply but is not open now, which is why the card then offers a watch", () => {
    for (const g of grid) if (["announced", "unknown"].includes(g.status) && !g.expired && (g.eventDate === null || g.eventDate >= TODAY) && (g.deadline === null || g.deadline >= TODAY)) {
      expect(scoreEvent(idea, profile, ev(g), NOW).bucket, g.label).toBe("apply");
      expect(accepting(g), g.label).toBe(false);
    }
  });
});

describe("Start application is offered by one rule", () => {
  it("refused for an event that is over, closed, invitation-only or by nomination; offered otherwise, even after the deadline", () => {
    for (const g of grid) {
      const refused = g.expired || ["closed", "invitation_only", "nomination"].includes(g.status);
      expect(callTakesApplications({ expired: g.expired, application_status: g.status }), g.label).toBe(!refused);
    }
  });
  it("what is open now can always be started", () => {
    for (const g of grid) if (accepting(g)) expect(callTakesApplications({ expired: g.expired, application_status: g.status }), g.label).toBe(true);
  });
});
