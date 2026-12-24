// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { readFirstTask } from "@/lib/tour/first-task";
import { browserTourStore, clearMemoryTourStoreForTests, tourKey } from "@/lib/tour/storage";
import { trackTour } from "@/lib/tour/analytics";
import { makeDomRect, resetTourDom } from "./helpers/tour-dom";

const captureMock = vi.fn();
vi.mock("posthog-js", () => ({
  default: { capture: (...args: unknown[]) => captureMock(...args) },
}));

beforeEach(() => {
  clearMemoryTourStoreForTests();
  captureMock.mockReset();
});

afterEach(() => {
  delete process.env.NEXT_PUBLIC_POSTHOG_KEY;
  resetTourDom();
});

describe("tour core (jsdom)", () => {
  it("persists seen state across localStorage, sessionStorage, and memory", () => {
    const store = browserTourStore();
    window.localStorage.setItem(tourKey("u-any"), "1");
    expect(store.hasSeen("u-any")).toBe(true);

    window.localStorage.clear();
    window.sessionStorage.setItem(tourKey("u-sess"), "1");
    expect(store.hasSeen("u-sess")).toBe(true);

    store.markSeen("u-mem", { at: 1000, how: "completed", step: 6 });
    expect(store.hasSeen("u-mem")).toBe(true);
    expect(window.localStorage.getItem(tourKey("u-mem"))).toContain('"how":"completed"');
    expect(window.sessionStorage.getItem(tourKey("u-mem"))).toContain('"v":1');
  });

  it("falls through when localStorage getter throws", () => {
    const origDesc = Object.getOwnPropertyDescriptor(window, "localStorage");
    Object.defineProperty(window, "localStorage", {
      configurable: true,
      get() {
        throw new DOMException("blocked");
      },
    });
    try {
      const store = browserTourStore();
      expect(store.hasSeen("u-throw")).toBe(false);
      store.markSeen("u-throw", { at: 2000, how: "skipped", step: 1 });
      expect(store.hasSeen("u-throw")).toBe(true);
      expect(window.sessionStorage.getItem(tourKey("u-throw"))).not.toBeNull();
    } finally {
      if (origDesc) Object.defineProperty(window, "localStorage", origDesc);
    }
  });

  it("keeps seen flag in memory when setItem throws on both storages", () => {
    vi.spyOn(Storage.prototype, "setItem").mockImplementation(() => {
      throw new DOMException("quota");
    });
    const store1 = browserTourStore();
    store1.markSeen("u-quota", { at: 3000, how: "escaped", step: 3 });
    const store2 = browserTourStore();
    expect(store2.hasSeen("u-quota")).toBe(true);
  });

  it("subscribe reacts only to matching localStorage storage events", () => {
    const store = browserTourStore();
    const cb = vi.fn();
    const unsub = store.subscribe("u-sync", cb);

    window.dispatchEvent(new StorageEvent("storage", { key: tourKey("other"), newValue: "1", storageArea: window.localStorage }));
    window.dispatchEvent(new StorageEvent("storage", { key: tourKey("u-sync"), newValue: null, storageArea: window.localStorage }));
    window.dispatchEvent(new StorageEvent("storage", { key: tourKey("u-sync"), newValue: "1", storageArea: window.sessionStorage }));
    expect(cb).not.toHaveBeenCalled();

    window.dispatchEvent(new StorageEvent("storage", { key: tourKey("u-sync"), newValue: "1", storageArea: window.localStorage }));
    expect(cb).toHaveBeenCalledTimes(1);
    unsub();
  });

  it("readFirstTask accepts safe visible links and rejects unsafe, hidden, or missing links", () => {
    expect(readFirstTask(document)).toBeNull();

    const makeAnchor = (href: string, opts?: { hidden?: boolean; rect?: boolean }) => {
      const a = document.createElement("a");
      a.setAttribute("data-tour", "first-task");
      a.setAttribute("href", href);
      if (opts?.hidden) a.style.display = "none";
      const r = opts?.rect === false ? makeDomRect(0, 0, 0, 0) : makeDomRect(10, 10, 80, 44);
      Object.defineProperty(a, "getBoundingClientRect", { configurable: true, value: () => r });
      Object.defineProperty(a, "getClientRects", { configurable: true, value: () => (opts?.rect === false ? [] : [r]) });
      document.body.innerHTML = "";
      document.body.appendChild(a);
      return a;
    };

    const ok1 = makeAnchor("/deliver/drill/read_cover_recite?due=1");
    expect(readFirstTask(document)?.href).toBe("/deliver/drill/read_cover_recite?due=1");
    expect(readFirstTask(document)?.el).toBe(ok1);

    makeAnchor("/amplify/launch#bio");
    expect(readFirstTask(document)?.href).toBe("/amplify/launch#bio");

    makeAnchor("/find/applications/app-123");
    expect(readFirstTask(document)?.href).toBe("/find/applications/app-123");

    makeAnchor("#");
    expect(readFirstTask(document)).toBeNull();

    makeAnchor("https://evil.example/steal");
    expect(readFirstTask(document)).toBeNull();

    makeAnchor("javascript:alert(1)");
    expect(readFirstTask(document)).toBeNull();

    makeAnchor("/write/brief", { hidden: true });
    expect(readFirstTask(document)).toBeNull();

    makeAnchor("/write/brief", { rect: false });
    expect(readFirstTask(document)).toBeNull();
  });

  it("trackTour skips capture when key is unset and sends fixed props when set", () => {
    delete process.env.NEXT_PUBLIC_POSTHOG_KEY;
    trackTour("tour_started", { step: 0, id: "welcome", kind: "auto" });
    expect(captureMock).not.toHaveBeenCalled();

    process.env.NEXT_PUBLIC_POSTHOG_KEY = "phc_test";
    trackTour("tour_completed", { step: 6, id: "finish", kind: "auto", dest: "idea_lab" });
    expect(captureMock).toHaveBeenCalledTimes(1);
    expect(captureMock).toHaveBeenCalledWith("tour_completed", {
      step: 6,
      id: "finish",
      kind: "auto",
      dest: "idea_lab",
    });
  });
});
