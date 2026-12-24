import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { describe, expect, it } from "vitest";
import { tourDestFromHref } from "@/lib/analytics/events";
import { browserTourStore, clearMemoryTourStoreForTests, memoryTourStore, tourKey } from "@/lib/tour/storage";

describe("tour core (node)", () => {
  it("keeps key format versioned and isolated per user", () => {
    expect(tourKey("user-a")).toBe("obt-tour-v1-user-a");
    expect(tourKey("user-b")).toBe("obt-tour-v1-user-b");
    expect(tourKey("user-a")).not.toBe(tourKey("user-b"));
  });

  it("works safely with no window and persists in memory tier", () => {
    clearMemoryTourStoreForTests();
    const store = browserTourStore();
    expect(store.hasSeen("u1")).toBe(false);
    expect(store.hasSeen("u2")).toBe(false);
    store.markSeen("u1", { at: 123, how: "skipped", step: 2 });
    expect(store.hasSeen("u1")).toBe(true);
    expect(store.hasSeen("u2")).toBe(false);
    const unsub = store.subscribe("u1", () => {});
    expect(() => unsub()).not.toThrow();
    clearMemoryTourStoreForTests();
  });

  it("memoryTourStore isolates initial seen users", () => {
    const store = memoryTourStore(["u-seen"]);
    expect(store.hasSeen("u-seen")).toBe(true);
    expect(store.hasSeen("u-new")).toBe(false);
    store.markSeen("u-new", { at: 456, how: "completed", step: 6 });
    expect(store.hasSeen("u-new")).toBe(true);
  });

  it("lists all four tour events in lib/analytics/events.ts (Critical #1)", () => {
    const eventsSrc = readFileSync(resolve(process.cwd(), "lib/analytics/events.ts"), "utf8");
    for (const name of ["tour_started", "tour_step_viewed", "tour_skipped", "tour_completed"]) {
      expect(eventsSrc).toContain(`"${name}"`);
    }
  });

  it("maps handoff destinations to a fixed union with no free text or UUIDs", () => {
    expect(tourDestFromHref("/find/idea-lab")).toBe("idea_lab");
    expect(tourDestFromHref("/find/events")).toBe("events");
    expect(tourDestFromHref("/find/targets")).toBe("targets");
    expect(tourDestFromHref("/find/applications/12345678-1234-1234-1234-1234567890ab")).toBe("applications");
    expect(tourDestFromHref("/write/brief")).toBe("brief");
    expect(tourDestFromHref("/write/outline")).toBe("outline");
    expect(tourDestFromHref("/write/script")).toBe("script");
    expect(tourDestFromHref("/deliver/memorize")).toBe("memorize");
    expect(tourDestFromHref("/deliver/drill/read_cover_recite?due=1")).toBe("drill");
    expect(tourDestFromHref("/deliver/timer")).toBe("timer");
    expect(tourDestFromHref("/amplify/launch")).toBe("launch");
    expect(tourDestFromHref("/today")).toBe("today");
    expect(tourDestFromHref(null)).toBe("today");
    expect(tourDestFromHref("/some/random/path")).toBe("other");
  });
});
