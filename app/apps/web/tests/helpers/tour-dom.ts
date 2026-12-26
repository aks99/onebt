import React from "react";
import { cleanup, render } from "@testing-library/react";
import { vi } from "vitest";
import { TodayView } from "@/components/dashboard/TodayView";
import { computeJourney, nextBestAction, weekMessage, type JourneyInput } from "@/lib/journey/recommender";
import { pipelineGroups, readinessItems } from "@/lib/journey/progress";
import { clearMemoryTourStoreForTests } from "@/lib/tour/storage";

// Shared DOM test harness and canonical JourneyInput fixtures for tour & dashboard tests.

export function installReactGlobal(): void {
  vi.stubGlobal("React", React);
}

export function resetTourDom(): void {
  cleanup();
  clearMemoryTourStoreForTests();
  try {
    window.localStorage?.clear();
  } catch {
    // ignore blocked storage in specific tests
  }
  try {
    window.sessionStorage?.clear();
  } catch {
    // ignore blocked storage in specific tests
  }
  document.body.classList.remove("touring");
  document.body.innerHTML = "";
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
}

export function createNextLinkMock() {
  return {
    default: ({
      href,
      children,
      ...rest
    }: { href: string; children?: React.ReactNode } & Record<string, unknown>) =>
      React.createElement("a", { href, ...rest }, children),
  };
}

export function createWeekActionsMock() {
  return {
    pauseWeek: vi.fn(async () => ({ ok: true })),
    setWeekTarget: vi.fn(async () => ({ ok: true })),
  };
}

export function createCelebrationClientMock() {
  return {
    postPhase2b: vi.fn(async () => ({ ok: true })),
  };
}

export function setVisibilityState(value: DocumentVisibilityState): void {
  Object.defineProperty(document, "visibilityState", {
    configurable: true,
    get: () => value,
  });
}

export function installMockBrowserEnv(options?: {
  width?: number;
  height?: number;
  offsetLeft?: number;
  offsetTop?: number;
  scale?: number;
  reducedMotion?: boolean;
}) {
  const width = options?.width ?? 1440;
  const height = options?.height ?? 900;
  const offsetLeft = options?.offsetLeft ?? 0;
  const offsetTop = options?.offsetTop ?? 0;
  const scale = options?.scale ?? 1;
  const reducedMotion = options?.reducedMotion ?? false;

  const listeners = new Map<string, Set<EventListener>>();
  const vv = {
    width,
    height,
    offsetLeft,
    offsetTop,
    scale,
    addEventListener(type: string, cb: EventListener) {
      if (!listeners.has(type)) listeners.set(type, new Set());
      listeners.get(type)?.add(cb);
    },
    removeEventListener(type: string, cb: EventListener) {
      listeners.get(type)?.delete(cb);
    },
    dispatch(type: string) {
      for (const cb of listeners.get(type) ?? []) cb(new Event(type));
    },
  };

  Object.defineProperty(window, "innerWidth", { configurable: true, writable: true, value: width });
  Object.defineProperty(window, "innerHeight", { configurable: true, writable: true, value: height });
  Object.defineProperty(window, "visualViewport", { configurable: true, writable: true, value: vv });
  Object.defineProperty(window, "matchMedia", {
    configurable: true,
    writable: true,
    value: (query: string) => ({
      matches: query.includes("prefers-reduced-motion: reduce") ? reducedMotion : false,
      media: query,
      onchange: null,
      addListener: () => {},
      removeListener: () => {},
      addEventListener: () => {},
      removeEventListener: () => {},
      dispatchEvent: () => false,
    }),
  });

  if (typeof window.scrollTo !== "function" || !vi.isMockFunction(window.scrollTo)) {
    Object.defineProperty(window, "scrollTo", {
      configurable: true,
      writable: true,
      value: vi.fn((arg: ScrollToOptions | number, y?: number) => {
        const nextY = typeof arg === "number" ? y ?? 0 : arg.top ?? 0;
        Object.defineProperty(window, "scrollY", { configurable: true, writable: true, value: Math.max(0, nextY) });
      }),
    });
  }
  if (typeof window.scrollBy !== "function" || !vi.isMockFunction(window.scrollBy)) {
    Object.defineProperty(window, "scrollBy", {
      configurable: true,
      writable: true,
      value: vi.fn((arg: ScrollToOptions | number, y?: number) => {
        const dy = typeof arg === "number" ? y ?? 0 : arg.top ?? 0;
        const cur = window.scrollY || 0;
        Object.defineProperty(window, "scrollY", { configurable: true, writable: true, value: Math.max(0, cur + dy) });
      }),
    });
  }
  Object.defineProperty(window, "scrollY", { configurable: true, writable: true, value: 0 });

  if (typeof globalThis.ResizeObserver === "undefined") {
    class MockResizeObserver {
      observe() {}
      unobserve() {}
      disconnect() {}
    }
    vi.stubGlobal("ResizeObserver", MockResizeObserver);
  }

  return vv;
}

export function makeDomRect(top: number, left: number, width: number, height: number): DOMRect {
  return {
    top,
    left,
    width,
    height,
    right: left + width,
    bottom: top + height,
    x: left,
    y: top,
    toJSON() {
      return { top, left, width, height };
    },
  } as DOMRect;
}

export function mockTourRects(
  map: Record<string, { top: number; left: number; width: number; height: number } | null>,
): void {
  const apply = (el: Element, rect: { top: number; left: number; width: number; height: number } | null) => {
    const domRect = rect ? makeDomRect(rect.top, rect.left, rect.width, rect.height) : makeDomRect(0, 0, 0, 0);
    Object.defineProperty(el, "getBoundingClientRect", {
      configurable: true,
      value: () => domRect,
    });
    Object.defineProperty(el, "getClientRects", {
      configurable: true,
      value: () => (rect && rect.width > 0 && rect.height > 0 ? [domRect] : []),
    });
  };

  for (const [key, rect] of Object.entries(map)) {
    const selector =
      key === "top-chrome"
        ? '[data-tour-chrome="top"]'
        : key === "bottom-chrome"
          ? '[data-tour-chrome="bottom"]'
          : `[data-tour="${key}"]`;
    for (const el of Array.from(document.querySelectorAll(selector))) {
      apply(el, rect);
    }
  }
}

export const BASE_NOW = new Date("2026-12-01T12:00:00Z");

export const JOURNEY_STATES: Record<string, JourneyInput> = {
  emptyActive: {
    path: "apply",
    stage: "position",
    ideaCount: 0,
    ideaLocked: false,
    dossierChars: 0,
    trackedEvents: 0,
    applications: [],
    priorStages: 0,
    briefChars: 0,

    briefSaved: false,
    outlineFinal: false,
    scriptLocked: false,
    fitToTime: null,
    beatsMastered: 0,
    beatsTotal: 0,
    published: false,
    launchSteps: 0,
    weekCompleted: 0,
    weekTarget: 3,
    weekPaused: false,
    now: BASE_NOW,
  },
  candidatesUnlocked: {
    path: "apply",
    stage: "position",
    ideaCount: 3,
    ideaLocked: false,
    dossierChars: 600,
    trackedEvents: 0,
    applications: [],
    priorStages: 0,
    briefChars: 0,

    briefSaved: false,
    outlineFinal: false,
    scriptLocked: false,
    fitToTime: null,
    beatsMastered: 0,
    beatsTotal: 0,
    published: false,
    launchSteps: 0,
    weekCompleted: 1,
    weekTarget: 3,
    weekPaused: false,
    now: BASE_NOW,
  },
  invitedShortBrief: {
    path: "invited",
    stage: "write",
    ideaCount: 1,
    ideaLocked: true,
    dossierChars: 500,
    trackedEvents: 0,
    applications: [],
    priorStages: 1,
    briefChars: 120,

    briefSaved: false,
    outlineFinal: false,
    scriptLocked: false,
    fitToTime: null,
    beatsMastered: 0,
    beatsTotal: 0,
    published: false,
    launchSteps: 0,
    weekCompleted: 1,
    weekTarget: 3,
    weekPaused: false,
    now: BASE_NOW,
  },
  applyNoEvents: {
    path: "apply",
    stage: "discover",
    ideaCount: 2,
    ideaLocked: true,
    dossierChars: 500,
    trackedEvents: 0,
    applications: [],
    priorStages: 0,
    briefChars: 0,

    briefSaved: false,
    outlineFinal: false,
    scriptLocked: false,
    fitToTime: null,
    beatsMastered: 0,
    beatsTotal: 0,
    published: false,
    launchSteps: 0,
    weekCompleted: 1,
    weekTarget: 2,
    weekPaused: false,
    now: BASE_NOW,
  },
  published: {
    path: "published",
    stage: "amplify",
    ideaCount: 0,
    ideaLocked: false,
    dossierChars: 0,
    trackedEvents: 0,
    applications: [],
    priorStages: 0,
    briefChars: 0,

    briefSaved: false,
    outlineFinal: false,
    scriptLocked: false,
    fitToTime: null,
    beatsMastered: 0,
    beatsTotal: 0,
    published: true,
    launchSteps: 1,
    weekCompleted: 2,
    weekTarget: 3,
    weekPaused: false,
    now: BASE_NOW,
  },
  allDone: {
    path: "published",
    stage: "amplify",
    ideaCount: 1,
    ideaLocked: true,
    dossierChars: 900,
    trackedEvents: 0,
    applications: [],
    priorStages: 2,
    briefChars: 800,

    briefSaved: true,
    outlineFinal: true,
    scriptLocked: true,
    fitToTime: true,
    beatsMastered: 10,
    beatsTotal: 10,
    published: true,
    launchSteps: 6,
    weekCompleted: 3,
    weekTarget: 3,
    weekPaused: false,
    now: BASE_NOW,
  },
  beatsDue: {
    path: "invited",
    stage: "rehearse",
    ideaCount: 1,
    ideaLocked: true,
    dossierChars: 900,
    trackedEvents: 0,
    applications: [],
    priorStages: 1,
    briefChars: 700,

    briefSaved: true,
    outlineFinal: true,
    scriptLocked: true,
    fitToTime: null,
    beatsMastered: 4,
    beatsTotal: 10,
    beatsDue: 3,
    published: false,
    launchSteps: 0,
    weekCompleted: 2,
    weekTarget: 3,
    weekPaused: false,
    now: BASE_NOW,
  },
  openDeadline: {
    path: "apply",
    stage: "apply",
    ideaCount: 1,
    ideaLocked: true,
    dossierChars: 900,
    trackedEvents: 2,
    applications: [
      { id: "app-42", status: "drafting", eventName: "TEDxWilson Park", deadline: "2026-12-06" },
      { id: "app-99", status: "reapply", eventName: "TEDxLeeds", appliedAt: "2026-10-10" },
    ],
    priorStages: 1,
    briefChars: 0,

    briefSaved: false,
    outlineFinal: false,
    scriptLocked: false,
    fitToTime: null,
    beatsMastered: 0,
    beatsTotal: 0,
    published: false,
    launchSteps: 0,
    weekCompleted: 1,
    weekTarget: 2,
    weekPaused: false,
    now: BASE_NOW,
  },
};

export function mountTodayFixture(
  input: JourneyInput,
  opts?: {
    savedTargetsCount?: number;
    deadlinesHidden?: boolean;
    wrapper?: (node: React.ReactNode) => React.ReactNode;
  },
) {
  const action = nextBestAction(input);
  const stages = computeJourney(input);
  const showReadiness =
    (["write", "rehearse", "perform", "amplify"].includes(input.stage) || input.path !== "apply") &&
    !(input.path === "published" && input.briefChars === 0 && !input.scriptLocked && input.beatsTotal === 0);

  const tree = React.createElement(
    "div",
    { "data-app-shell": "" },
    React.createElement(
      "header",
      { "data-tour-chrome": "top" },
      React.createElement("a", { href: "/me/plan", "data-tour": "me" }, "Me"),
    ),
    React.createElement(
      "nav",
      { "aria-label": "Main" },
      React.createElement("a", { href: "/journey", "data-tour": "journey" }, "Journey"),
      React.createElement("a", { href: "/find/idea-lab", "data-tour": "pillars" }, "FIND"),
      React.createElement("a", { href: "/write/brief", "data-tour": "pillars" }, "WRITE"),
      React.createElement("a", { href: "/deliver/memorize", "data-tour": "pillars" }, "DELIVER"),
      React.createElement("a", { href: "/amplify/launch", "data-tour": "pillars" }, "AMPLIFY"),
    ),
    React.createElement(
      "main",
      { id: "main" },
      React.createElement(TodayView, {
        talkId: "talk-1",
        action,
        stages,
        celebrations: [],
        week: {
          completed: input.weekCompleted,
          target: input.weekTarget,
          paused: input.weekPaused,
          message: weekMessage(input, false),
        },
        deadlines: [],
        deadlinesHidden: opts?.deadlinesHidden ?? false,
        savedTargetsCount: opts?.savedTargetsCount ?? 0,
        trackedEvents: input.trackedEvents,
        pipeline: pipelineGroups(input.applications),
        applicationsCount: input.applications.length,
        readiness: showReadiness ? readinessItems(input) : null,
      }),
    ),
    React.createElement("nav", { "data-tour-chrome": "bottom", "aria-label": "Mobile" }),
  );

  const wrapped = opts?.wrapper ? opts.wrapper(tree) : tree;
  const result = render(wrapped);
  mockTourRects({
    "top-chrome": { top: 0, left: 0, width: 1440, height: 56 },
    "next-step": { top: 100, left: 264, width: 520, height: 180 },
    "first-task": { top: 210, left: 280, width: 96, height: 44 },
    pillars: { top: 140, left: 12, width: 216, height: 188 },
    journey: { top: 96, left: 12, width: 216, height: 44 },
    "this-week": { top: 520, left: 264, width: 520, height: 140 },
    "this-week-title": { top: 536, left: 280, width: 120, height: 20 },
    me: { top: 6, left: 1360, width: 56, height: 44 },
  });
  return { ...result, action, stages };
}
