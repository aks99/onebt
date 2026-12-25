import { existsSync, readdirSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { computeJourney, nextBestAction, type JourneyInput } from "@/lib/journey/recommender";
import { buildChecklist } from "@/lib/journey/checklist";
import { upNext } from "@/lib/journey/progress";
import { isDeliveredOrLater } from "@/lib/amplify/rules";

// Every place Today sends a member must be a screen that exists, and one that fits the state the member is in.

const APP = join(__dirname, "..", "app", "(app)");
// Does /a/b/c resolve to a page under app/(app)? Folders in brackets match any one segment.
function routeExists(path: string): boolean {
  const segs = path.split("/").filter(Boolean);
  const walk = (dir: string, rest: string[]): boolean => {
    if (rest.length === 0) return existsSync(join(dir, "page.tsx"));
    const names = readdirSync(dir, { withFileTypes: true }).filter((d) => d.isDirectory()).map((d) => d.name);
    const next = names.filter((n) => n === rest[0] || /^\[[^\]]+\]$/.test(n));
    // Route groups, such as (app), add no segment.
    const groups = names.filter((n) => /^\(.+\)$/.test(n));
    return next.some((n) => walk(join(dir, n), rest.slice(1))) || groups.some((g) => walk(join(dir, g), rest));
  };
  return walk(join(APP), segs) || walk(join(APP, ".."), segs);
}
const pathOf = (href: string) => href.split("#")[0].split("?")[0];

const NOW = new Date("2026-11-01T12:00:00Z");
const base: JourneyInput = {
  path: "apply", stage: "apply", ideaCount: 3, ideaLocked: true, dossierChars: 900, trackedEvents: 2, savedEventsActionable: 2,
  applications: [], priorStages: 1, briefChars: 0, briefSaved: false, outlineFinal: false, scriptLocked: false, fitToTime: null,
  beatsMastered: 0, beatsTotal: 0, published: false, launchSteps: 0, weekCompleted: 1, weekTarget: 3, weekPaused: false, now: NOW,
};
const app = (status: string, extra: Record<string, unknown> = {}) => ({ id: "a1", status, eventName: "TEDxWilson Park", ...extra });
const written = { briefChars: 800, briefSaved: true, outlineFinal: true, scriptLocked: true, applications: [app("accepted")] };

// [label, state, expected: the path must start with one of these]
const CASES: [string, Partial<JourneyInput>, string[]][] = [
  ["new member with nothing", { ideaCount: 0, ideaLocked: false, dossierChars: 0, trackedEvents: 0 }, ["/find"]],
  ["ideas but none locked", { ideaLocked: false }, ["/find/idea-lab"]],
  ["idea locked, no saved events", { trackedEvents: 0, savedEventsActionable: 0 }, ["/find/events"]],
  ["saved event, no application", {}, ["/find"]],
  ["application in progress", { applications: [app("drafting")] }, ["/find/applications"]],
  ["application due in three days", { applications: [app("drafting", { deadline: "2026-11-04" })] }, ["/find/applications"]],
  ["every application sent, none saved events left", { trackedEvents: 0, savedEventsActionable: 0, applications: [app("applied")] }, ["/find"]],
  ["target removed, application completed", { trackedEvents: 0, savedEventsActionable: 0, applications: [app("declined")] }, ["/find"]],
  ["follow-up due", { applications: [app("follow_up_due", { appliedAt: "2026-09-01", followUpAt: "2026-10-20", hasPublicForm: true })] }, ["/find/applications"]],
  ["paused week, idea locked", { weekPaused: true, trackedEvents: 0, savedEventsActionable: 0 }, ["/find"]],
  ["accepted, no brief", { applications: [app("accepted")] }, ["/write/brief"]],
  ["accepted, brief not saved", { applications: [app("accepted")], briefChars: 700 }, ["/write/brief"]],
  ["brief saved, outline open", { applications: [app("accepted")], briefChars: 700, briefSaved: true }, ["/write/outline"]],
  ["outline final, script open", { applications: [app("accepted")], briefChars: 700, briefSaved: true, outlineFinal: true }, ["/write/script"]],
  ["script locked, never timed", { ...written }, ["/deliver"]],
  ["beats due today", { ...written, beatsTotal: 8, beatsMastered: 3, beatsDue: 2 }, ["/deliver/drill", "/deliver/memorize"]],
  ["beats partly learned", { ...written, beatsTotal: 8, beatsMastered: 3 }, ["/deliver/memorize"]],
  ["fits the slot, no beat map", { ...written, fitToTime: true }, ["/deliver/memorize"]],
  ["run went over the slot", { ...written, fitToTime: false, beatsTotal: 8, beatsMastered: 8 }, ["/deliver/timer"]],
  ["everything mastered, event soon", { ...written, fitToTime: true, beatsTotal: 8, beatsMastered: 8, eventDate: "2026-11-08" }, ["/deliver/timer"]],
  ["event passed, not logged", { ...written, fitToTime: true, beatsTotal: 8, beatsMastered: 8, eventDate: "2026-10-20" }, ["/amplify/launch"]],
  ["invited path, no brief", { path: "invited", trackedEvents: 0 }, ["/write/brief"]],
  ["delivered", { ...written, delivered: true }, ["/amplify/launch"]],
  ["delivered with a future date still on the talk", { ...written, delivered: true, eventDate: "2026-12-01", beatsTotal: 8, beatsMastered: 2 }, ["/amplify/launch"]],
  ["published, no launch plan", { ...written, published: true, delivered: true }, ["/amplify/launch"]],
  ["published, plan under way", { ...written, published: true, delivered: true, launchSteps: 3, launchTotal: 15 }, ["/amplify/launch"]],
  ["published, plan finished", { ...written, published: true, delivered: true, launchSteps: 15, launchTotal: 15 }, ["/amplify/launch"]],
  ["arrived with a published talk", { path: "published", published: true, delivered: true, ideaLocked: false, ideaCount: 0 }, ["/amplify/launch"]],
];

describe("recommended links lead to a real, fitting screen", () => {
  for (const [label, patch, prefixes] of CASES) {
    const input: JourneyInput = { ...base, ...patch };
    it(label, () => {
      const a = nextBestAction(input);
      for (const href of [a.href, a.alt?.href].filter((h): h is string => !!h)) {
        expect(routeExists(pathOf(href)), `${href} is not a page under app/`).toBe(true);
      }
      expect(prefixes.some((p) => a.href.startsWith(p)), `${a.href} does not fit "${label}"`).toBe(true);
      // The cards below it (Up next) lead somewhere real too.
      for (const card of upNext(computeJourney(input))) expect(routeExists(pathOf(card.href)), `${card.href} is not a page`).toBe(true);
    });
  }
});

describe("a talk that has been given counts as step 6 everywhere", () => {
  const stateOf = (i: JourneyInput) => computeJourney(i).find((s) => s.stage === "perform")!.state;
  const tick = (i: JourneyInput) => buildChecklist(i, computeJourney(i)).find((s) => s.stage === "perform")!.items[0].done;

  it("delivered or later states are given, not delivered yet is not", () => {
    for (const k of ["delivered", "awaiting_upload", "in_review", "published", "not_approved", "limited"]) expect(isDeliveredOrLater(k), k).toBe(true);
    expect(isDeliveredOrLater("not_delivered")).toBe(false);
    expect(isDeliveredOrLater(null)).toBe(false);
  });
  it("journey, checklist and the next action agree, with no event date or a future one", () => {
    for (const eventDate of [null, "2027-03-01"]) {
      const given: JourneyInput = { ...base, ...written, delivered: true, eventDate };
      expect(stateOf(given)).toBe("done");
      expect(tick(given)).toBe(true);
      expect(nextBestAction(given).href).toBe("/amplify/launch");
      const notYet: JourneyInput = { ...base, ...written, delivered: false, eventDate };
      expect(stateOf(notYet)).not.toBe("done");
      expect(tick(notYet)).toBe(false);
    }
  });
  it("a published talk never shows step 6 or an earlier rehearsal step as unfinished", () => {
    const input: JourneyInput = { ...base, ...written, published: true, delivered: true, launchSteps: 1 };
    const stages = computeJourney(input);
    expect(stages.find((s) => s.stage === "perform")!.state).toBe("done");
    expect(stages.find((s) => s.stage === "rehearse")!.state).toBe("done");
    expect(stages.find((s) => s.stage === "amplify")!.state).toBe("in_progress");
    expect(tick(input)).toBe(true);
  });
});
