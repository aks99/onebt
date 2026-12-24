"use client";
import React, { useCallback, useEffect, useLayoutEffect, useMemo, useReducer, useRef, useState } from "react";
import { createPortal } from "react-dom";
import { usePathname, useRouter } from "next/navigation";
import { tourDestFromHref } from "@/lib/analytics/events";
import { trackTour } from "@/lib/tour/analytics";
import { resolveStep } from "@/lib/tour/copy";
import { readFirstTask } from "@/lib/tour/first-task";
import { cardMaxBounds, layoutSpotlight, scrollDeltaFor } from "@/lib/tour/geometry";
import { clampStepIndex, INITIAL_TOUR_STATE, tourReducer } from "@/lib/tour/state";
import { browserTourStore, memoryTourStore } from "@/lib/tour/storage";
import {
  TOUR_FINISH_MODE,
  TOUR_OPEN_DELAY_MS,
  TOUR_READY_TIMEOUT_MS,
  TOUR_ROUTE,
  TOUR_STEP_COUNT,
  type Rect,
  type SpotlightLayout,
  type TourCloseReason,
  type TourDeps,
  type TourProviderProps,
  type TourStartRequest,
  type TourStore,
} from "@/lib/tour/types";
import { TourContext } from "./context";
import { TourCard } from "./TourCard";
import { TourErrorBoundary } from "./TourErrorBoundary";
import { TourOverlay } from "./TourOverlay";
import { useFocusTrap } from "./useFocusTrap";
import { useScrollLock } from "./useScrollLock";
import { isElementVisible, measureTourDom, queryVisibleTargetRect, useSpotlightSync } from "./useSpotlight";

const GLIDE_FALLBACK_MS = 400;
const LIVE_ANNOUNCE_DELAY_MS = 150;
const DEST_PATH_WAIT_MS = 5000;
const DEST_HEADING_WAIT_MS = 2000;

interface PendingToken {
  cancelled: boolean;
  userId: string;
  kind: TourStartRequest["kind"];
  cleanup: () => void;
}

function sameRect(a: Rect | null, b: Rect | null): boolean {
  if (!a && !b) return true;
  if (!a || !b) return false;
  return (
    Math.abs(a.top - b.top) < 0.5 &&
    Math.abs(a.left - b.left) < 0.5 &&
    Math.abs(a.width - b.width) < 0.5 &&
    Math.abs(a.height - b.height) < 0.5
  );
}

function prefersReducedMotion(): boolean {
  if (typeof window === "undefined" || typeof window.matchMedia !== "function") return false;
  return window.matchMedia("(prefers-reduced-motion: reduce)").matches;
}

function initialLayout(): SpotlightLayout {
  const width = typeof window !== "undefined" ? Math.min(370, Math.max(0, window.innerWidth - 32)) : 370;
  const height = typeof window !== "undefined" ? Math.max(0, window.innerHeight - 32) : 480;
  const bounds = cardMaxBounds({ top: 0, left: 0, width: width + 32, height: height + 32 });
  return {
    mode: "center",
    reason: "no-target",
    subject: null,
    hole: null,
    card: {
      placement: "center",
      top: Math.max(16, Math.round(height / 2 - 90)),
      left: Math.max(16, Math.round((width + 32 - Math.min(370, bounds.width)) / 2)),
      maxWidth: bounds.width,
      maxHeight: bounds.height,
    },
  };
}

function readNextStepTitle(doc: Document): string | null {
  const el = doc.querySelector<HTMLElement>('[data-tour="next-step-title"]');
  const text = el?.textContent?.trim() ?? "";
  return text || null;
}

function focusFallback(doc: Document, opener: HTMLElement | null): void {
  if (opener && opener !== doc.body && opener.isConnected && isElementVisible(opener)) {
    opener.focus({ preventScroll: true });
    return;
  }
  const startLink = doc.querySelector<HTMLElement>('a[data-tour="first-task"]');
  if (startLink && startLink.isConnected && isElementVisible(startLink)) {
    startLink.focus({ preventScroll: true });
    return;
  }
  const main = doc.querySelector<HTMLElement>("main#main");
  if (main) {
    main.setAttribute("tabindex", "-1");
    main.focus({ preventScroll: true });
  }
}

function focusFirstTaskOrMain(doc: Document): void {
  const startLink = doc.querySelector<HTMLElement>('a[data-tour="first-task"]');
  if (startLink && startLink.isConnected && isElementVisible(startLink)) {
    startLink.focus({ preventScroll: true });
    return;
  }
  const main = doc.querySelector<HTMLElement>("main#main");
  if (main) {
    main.setAttribute("tabindex", "-1");
    main.focus({ preventScroll: true });
  }
}

function makeNoopStore(): TourStore {
  return memoryTourStore();
}

export function TourProvider({
  user,
  mode = "live",
  route = TOUR_ROUTE,
  deps,
  children,
}: TourProviderProps) {
  const router = useRouter();
  const pathname = usePathname() ?? "";
  const [state, dispatch] = useReducer(tourReducer, INITIAL_TOUR_STATE);
  const [mounted, setMounted] = useState(false);
  const [nextStepTitle, setNextStepTitle] = useState<string | null>(null);
  const [layout, setLayout] = useState<SpotlightLayout>(() => initialLayout());
  const [moving, setMoving] = useState(false);
  const [instant, setInstant] = useState(false);
  const [liveText, setLiveText] = useState("");

  const mountedRef = useRef(true);
  const stateRef = useRef(state);
  stateRef.current = state;
  const pathnameRef = useRef(pathname);
  pathnameRef.current = pathname;
  const userIdRef = useRef(user.id);
  userIdRef.current = user.id;
  const routeRef = useRef(route);
  routeRef.current = route;
  const modeRef = useRef(mode);
  modeRef.current = mode;

  const closingRef = useRef(false);
  // True from the moment the tour opens until it is torn down. The focus trap reads it, so the trap lets go at
  // once when the tour closes instead of one render later (finding 38).
  const liveRef = useRef(false);
  const pendingTokensRef = useRef<Set<PendingToken>>(new Set());
  const openerRef = useRef<HTMLElement | null>(null);
  const inertMapRef = useRef<Map<HTMLElement, boolean>>(new Map());
  const lastHoleRef = useRef<Rect | null>(null);
  const prevStepIndexRef = useRef<number | null>(null);
  const glideTokenRef = useRef(0);
  const glideTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const liveTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const lastViewedStepKeyRef = useRef<string | null>(null);
  const destFocusRef = useRef<{
    fromPath: string;
    pathTimer: ReturnType<typeof setTimeout> | null;
    headingTimer: ReturnType<typeof setTimeout> | null;
    rafId: number | null;
  } | null>(null);

  const primaryRef = useRef<HTMLButtonElement | null>(null);
  const scrollerRef = useRef<HTMLDivElement | null>(null);
  const cardRef = useRef<HTMLDivElement | null>(null);

  const defaultStoreRef = useRef<TourStore | null>(null);
  if (!defaultStoreRef.current) {
    defaultStoreRef.current = mode === "preview" ? makeNoopStore() : browserTourStore();
  }

  const resolvedDeps = useMemo<TourDeps>(() => {
    const isPreview = mode === "preview";
    return {
      store: deps?.store ?? defaultStoreRef.current ?? makeNoopStore(),
      track: deps?.track ?? (isPreview ? () => {} : trackTour),
      navigate: deps?.navigate ?? (isPreview ? () => {} : (href: string) => router.push(href)),
      pathname: deps?.pathname ?? (() => (typeof window !== "undefined" ? window.location.pathname : "")),
      measure: deps?.measure ?? measureTourDom,
      readFirstTask: deps?.readFirstTask ?? readFirstTask,
    };
  }, [deps, mode, router]);

  const depsRef = useRef(resolvedDeps);
  depsRef.current = resolvedDeps;

  const scrollLock = useScrollLock(state.open, scrollerRef);
  const scrollLockRef = useRef(scrollLock);
  scrollLockRef.current = scrollLock;

  const step = useMemo(
    () => resolveStep(state.index, { firstName: user.firstName, nextStep: nextStepTitle }),
    [state.index, user.firstName, nextStepTitle],
  );
  const stepRef = useRef(step);
  stepRef.current = step;

  useEffect(() => {
    setMounted(true);
    mountedRef.current = true;
    return () => {
      mountedRef.current = false;
    };
  }, []);

  // Cancel all timers helper
  const clearGlideTimer = useCallback(() => {
    if (glideTimerRef.current !== null) {
      clearTimeout(glideTimerRef.current);
      glideTimerRef.current = null;
    }
  }, []);

  const clearLiveTimer = useCallback(() => {
    if (liveTimerRef.current !== null) {
      clearTimeout(liveTimerRef.current);
      liveTimerRef.current = null;
    }
  }, []);

  const clearDestFocus = useCallback(() => {
    const pending = destFocusRef.current;
    if (!pending) return;
    if (pending.pathTimer !== null) clearTimeout(pending.pathTimer);
    if (pending.headingTimer !== null) clearTimeout(pending.headingTimer);
    if (pending.rafId !== null && typeof window !== "undefined") {
      window.cancelAnimationFrame(pending.rafId);
    }
    destFocusRef.current = null;
  }, []);

  const cancelAllPending = useCallback((onlyAuto = false) => {
    for (const token of Array.from(pendingTokensRef.current)) {
      if (onlyAuto && token.kind !== "auto") continue;
      token.cancelled = true;
      token.cleanup();
      pendingTokensRef.current.delete(token);
    }
  }, []);

  // Review #17: save and restore each sibling's prior `inert` state instead of clobbering it.
  const applyInert = useCallback(() => {
    if (typeof document === "undefined") return;
    const targets: HTMLElement[] = [];
    const shell = document.querySelector<HTMLElement>("body > [data-app-shell]");
    const footer = document.querySelector<HTMLElement>("body > footer");
    if (shell) targets.push(shell);
    if (footer) targets.push(footer);
    for (const el of targets) {
      if (!inertMapRef.current.has(el)) {
        inertMapRef.current.set(el, Boolean(el.inert));
      }
      el.inert = true;
    }
  }, []);

  const restoreInert = useCallback(() => {
    for (const [el, prevInert] of inertMapRef.current.entries()) {
      el.inert = prevInert;
    }
    inertMapRef.current.clear();
  }, []);

  const teardownDom = useCallback(() => {
    liveRef.current = false;
    clearGlideTimer();
    clearLiveTimer();
    restoreInert();
    if (typeof document !== "undefined") {
      document.body.classList.remove("touring");
    }
    setMoving(false);
    setLiveText("");
    lastHoleRef.current = null;
    prevStepIndexRef.current = null;
    lastViewedStepKeyRef.current = null;
  }, [clearGlideTimer, clearLiveTimer, restoreInert]);

  const emitTrack = useCallback(
    (
      event: Parameters<TourDeps["track"]>[0],
      props: Parameters<TourDeps["track"]>[1],
    ) => {
      if (modeRef.current === "preview" || props.kind === "preview") return;
      depsRef.current.track(event, props);
    },
    [],
  );

  const close = useCallback(
    (reason: TourCloseReason) => {
      const cur = stateRef.current;
      // liveRef is already false when this tour was closed earlier in the same tick, before the next render.
      if (!cur.open || closingRef.current || !liveRef.current) return;
      closingRef.current = true;

      const curStep = stepRef.current;
      const curKind = cur.kind ?? "auto";
      const curUserId = userIdRef.current;
      const opener = openerRef.current;
      const shouldRestoreScroll = reason === "skipped" || reason === "escaped" || reason === "synced";
      const restoreY = scrollLockRef.current.getInitialScrollY();

      let firstTask: { el: HTMLAnchorElement; href: string } | null = null;
      if (reason === "completed" && typeof document !== "undefined") {
        firstTask = depsRef.current.readFirstTask(document);
      }

      // teardownDom releases the focus trap and the inert shell first. Focus is handed back below, while the
      // dialog is still in the document: a trap still holding at that point pulled focus back into the dialog,
      // and removing the dialog then dropped it on the page body (finding 38).
      teardownDom();
      dispatch({ type: "close" });

      if (reason !== "synced" && curKind !== "preview" && modeRef.current !== "preview") {
        depsRef.current.store.markSeen(curUserId, {
          at: Date.now(),
          how: reason,
          step: curStep.index,
        });
        if (reason === "completed") {
          emitTrack("tour_completed", {
            step: curStep.index,
            id: curStep.id,
            kind: curKind,
            dest: tourDestFromHref(firstTask?.href ?? null),
          });
        } else {
          emitTrack("tour_skipped", {
            step: curStep.index,
            id: curStep.id,
            kind: curKind,
            how: reason,
          });
        }
      }

      if (reason === "completed") {
        if (firstTask && TOUR_FINISH_MODE === "navigate") {
          clearDestFocus();
          const fromPath = pathnameRef.current;
          const pathTimer = setTimeout(() => {
            clearDestFocus();
          }, DEST_PATH_WAIT_MS);
          destFocusRef.current = { fromPath, pathTimer, headingTimer: null, rafId: null };
          depsRef.current.navigate(firstTask.href);
        } else if (typeof document !== "undefined") {
          focusFirstTaskOrMain(document);
        }
      } else if (shouldRestoreScroll && typeof window !== "undefined" && typeof document !== "undefined") {
        if (typeof window.scrollTo === "function") {
          window.scrollTo({ top: restoreY, behavior: "instant" as ScrollBehavior });
        }
        focusFallback(document, opener);
      }

      openerRef.current = null;
      closingRef.current = false;
    },
    [clearDestFocus, emitTrack, teardownDom],
  );

  // Measure and lay out spotlight for current step
  const computeLayout = useCallback(
    (allowScroll: boolean, isInstant: boolean) => {
      if (!stateRef.current.open || typeof document === "undefined") return;
      const curStep = stepRef.current;
      const cardEl =
        cardRef.current ??
        scrollerRef.current?.closest<HTMLDivElement>(".obt-tour-card") ??
        null;

      let measured = depsRef.current.measure(curStep, cardEl);

      // High #6: explicit scroll-guard handshake before laying out scrollable targets
      if (allowScroll && curStep.scroll && measured.target) {
        const delta = scrollDeltaFor(
          measured.target,
          measured.viewport,
          measured.insets,
          measured.card,
          curStep.prefer,
        );
        if (delta !== 0) {
          scrollLockRef.current.runProgrammaticScroll(delta);
          measured = depsRef.current.measure(curStep, cardEl);
        }
      }

      const nextLayout = layoutSpotlight(measured, {
        prefer: curStep.prefer,
        scroll: curStep.scroll,
      });

      const prevHole = lastHoleRef.current;
      const holeChanged = !sameRect(prevHole, nextLayout.hole);
      const stepChanged = prevStepIndexRef.current !== curStep.index;

      // High #4: never enter data-moving when instant, reduced motion, centred card, or unchanged hole.
      const shouldGlide =
        stepChanged &&
        !isInstant &&
        !prefersReducedMotion() &&
        prevHole !== null &&
        nextLayout.hole !== null &&
        holeChanged;

      setInstant(isInstant || prefersReducedMotion());
      setLayout(nextLayout);
      lastHoleRef.current = nextLayout.hole;
      prevStepIndexRef.current = curStep.index;

      if (shouldGlide) {
        clearGlideTimer();
        glideTokenRef.current += 1;
        const activeToken = glideTokenRef.current;
        setMoving(true);
        glideTimerRef.current = setTimeout(() => {
          if (glideTokenRef.current === activeToken) {
            setMoving(false);
          }
        }, GLIDE_FALLBACK_MS);
      } else if (stepChanged || isInstant || prefersReducedMotion() || !nextLayout.hole) {
        clearGlideTimer();
        glideTokenRef.current += 1;
        setMoving(false);
      }
    },
    [clearGlideTimer],
  );

  const handleGlideEnd = useCallback(() => {
    clearGlideTimer();
    setMoving(false);
  }, [clearGlideTimer]);

  const handlePrimary = useCallback(() => {
    const cur = stateRef.current;
    if (!cur.open) return;
    if (cur.index >= TOUR_STEP_COUNT - 1) {
      close("completed");
    } else {
      dispatch({ type: "next" });
    }
  }, [close]);

  const handleBack = useCallback(() => {
    if (!stateRef.current.open) return;
    dispatch({ type: "back" });
  }, []);

  const handleSkip = useCallback(() => {
    close("skipped");
  }, [close]);

  const handleOverlayError = useCallback(() => {
    cancelAllPending(false);
    teardownDom();
    dispatch({ type: "close" });
    openerRef.current = null;
    closingRef.current = false;
  }, [cancelAllPending, teardownDom]);

  // Keep cardRef synced from scrollerRef whenever overlay renders
  useLayoutEffect(() => {
    if (state.open) {
      cardRef.current = scrollerRef.current?.closest<HTMLDivElement>(".obt-tour-card") ?? null;
    } else {
      cardRef.current = null;
    }
  }, [state.open, state.index]);

  // Apply inert + focus primary + compute layout + track step view on open/step change
  useLayoutEffect(() => {
    if (!state.open || typeof document === "undefined") return;
    applyInert();
    // A new card starts at its first line. The card element is reused from step to step, so without this a card
    // scrolled to its controls (finding 40) would open the next step at the same offset.
    if (scrollerRef.current) scrollerRef.current.scrollTop = 0;
    if (cardRef.current) {
      cardRef.current.scrollTop = 0;
      cardRef.current.scrollLeft = 0;
    }
    computeLayout(true, false);
    primaryRef.current?.focus({ preventScroll: true });
  }, [state.open, state.index, applyInert, computeLayout]);

  // Track tour_step_viewed and schedule live-region announcement (cancelled on step change/unmount)
  useEffect(() => {
    if (!state.open) return;
    const curKind = state.kind ?? "auto";
    const viewKey = `${curKind}:${state.index}`;
    if (lastViewedStepKeyRef.current !== viewKey) {
      lastViewedStepKeyRef.current = viewKey;
      emitTrack("tour_step_viewed", { step: step.index, id: step.id, kind: curKind });
    }

    clearLiveTimer();
    const text = step.announce;
    liveTimerRef.current = setTimeout(() => {
      if (mountedRef.current && stateRef.current.open) {
        setLiveText(text);
      }
    }, LIVE_ANNOUNCE_DELAY_MS);

    return () => {
      clearLiveTimer();
    };
  }, [state.open, state.index, state.kind, step.id, step.announce, emitTrack, clearLiveTimer]);

  // Sync layout on resize / scroll / visualViewport / target resize with instant=true
  useSpotlightSync({
    active: state.open,
    step,
    cardRef,
    onRemeasure: () => computeLayout(false, true),
  });

  // Focus trap and keyboard mapping
  useFocusTrap({
    active: state.open,
    liveRef,
    state,
    cardRef,
    scrollerRef,
    primaryRef,
    onNext: () => {
      if (stateRef.current.index < TOUR_STEP_COUNT - 1) dispatch({ type: "next" });
    },
    onBack: () => {
      if (stateRef.current.index > 0) dispatch({ type: "back" });
    },
    onPrimary: handlePrimary,
    onEscape: () => close("escaped"),
  });

  // Cross-tab seen sync
  useEffect(() => {
    if (mode === "preview") return;
    return resolvedDeps.store.subscribe(user.id, (how) => {
      // The tour was shown in another tab: an automatic start still waiting here is dropped (finding 36).
      cancelAllPending(true);
      // "opened" says the other tab is showing it, not that the member is done with it. A tour already open here
      // stays open; it closes when either tab is dismissed, which replaces the record.
      if (how === "opened") return;
      if (stateRef.current.open && stateRef.current.kind === "auto") {
        close("synced");
      }
    });
  }, [mode, resolvedDeps.store, user.id, cancelAllPending, close]);

  // Route departure closes open tour with "route", cancels pending starts, and triggers destination focus if pending
  useEffect(() => {
    const expected = routeRef.current;
    if (pathname !== expected) {
      cancelAllPending(false);
      if (stateRef.current.open) {
        close("route");
      }
    }

    // Medium #16: defer destination heading focus by one rAF after pathname change so Next.js doesn't steal focus
    const pendingDest = destFocusRef.current;
    if (pendingDest && pathname !== pendingDest.fromPath && typeof document !== "undefined") {
      if (pendingDest.pathTimer !== null) {
        clearTimeout(pendingDest.pathTimer);
        pendingDest.pathTimer = null;
      }
      const startTime = Date.now();
      const attemptFocus = () => {
        if (!mountedRef.current || destFocusRef.current !== pendingDest) return;
        const heading = document.querySelector<HTMLElement>("main#main h1");
        if (heading) {
          heading.setAttribute("tabindex", "-1");
          heading.focus({ preventScroll: true });
          clearDestFocus();
          return;
        }
        if (Date.now() - startTime >= DEST_HEADING_WAIT_MS) {
          const main = document.querySelector<HTMLElement>("main#main");
          if (main) {
            main.setAttribute("tabindex", "-1");
            main.focus({ preventScroll: true });
          }
          clearDestFocus();
          return;
        }
        pendingDest.headingTimer = setTimeout(attemptFocus, 50);
      };

      pendingDest.rafId = window.requestAnimationFrame(() => {
        pendingDest.rafId = null;
        attemptFocus();
      });
    }
  }, [pathname, cancelAllPending, close, clearDestFocus]);

  // Changed user.id cancels pending starts and closes silently without writing or tracking
  const prevUserIdRef = useRef(user.id);
  useEffect(() => {
    if (prevUserIdRef.current !== user.id) {
      prevUserIdRef.current = user.id;
      cancelAllPending(false);
      if (stateRef.current.open) {
        teardownDom();
        dispatch({ type: "close" });
        openerRef.current = null;
      }
    }
  }, [user.id, cancelAllPending, teardownDom]);

  // Unmount cleanup: tear down DOM and cancel timers/requests only; never write or track.
  // The seen record was written when the tour opened, so a tour cut short by a refresh does not open again (finding 36).
  useEffect(() => {
    return () => {
      cancelAllPending(false);
      clearDestFocus();
      teardownDom();
    };
  }, [cancelAllPending, clearDestFocus, teardownDom]);

  // requestStart(): returns cancel() safe to call twice
  const requestStart = useCallback(
    (req: TourStartRequest): (() => void) => {
      const requestedKind: TourStartRequest["kind"] =
        modeRef.current === "preview" ? "preview" : req.kind;
      const clampedIndex = clampStepIndex(req.index);
      const tokenUserId = userIdRef.current;

      let visListener: (() => void) | null = null;
      let delayVisListener: (() => void) | null = null;
      let rafId: number | null = null;
      let delayTimer: ReturnType<typeof setTimeout> | null = null;

      const token: PendingToken = {
        cancelled: false,
        userId: tokenUserId,
        kind: requestedKind,
        cleanup: () => {
          if (visListener && typeof document !== "undefined") {
            document.removeEventListener("visibilitychange", visListener);
            visListener = null;
          }
          if (delayVisListener && typeof document !== "undefined") {
            document.removeEventListener("visibilitychange", delayVisListener);
            delayVisListener = null;
          }
          if (rafId !== null && typeof window !== "undefined") {
            window.cancelAnimationFrame(rafId);
            rafId = null;
          }
          if (delayTimer !== null) {
            clearTimeout(delayTimer);
            delayTimer = null;
          }
        },
      };

      const cancel = () => {
        if (token.cancelled) return;
        token.cancelled = true;
        token.cleanup();
        pendingTokensRef.current.delete(token);
      };

      if (typeof document === "undefined" || typeof window === "undefined") {
        return cancel;
      }

      pendingTokensRef.current.add(token);

      // The tab was hidden before the tour could open. It never opens in a hidden tab (High #5), and the request
      // is kept, not dropped: it starts over when the tab is shown again (finding 37). Dropping it lost an explicit
      // replay for good, because the replay parameter has already been taken off the address by then.
      const waitForVisible = () => {
        if (token.cancelled) return;
        token.cleanup();
        visListener = () => {
          if (document.visibilityState !== "visible") return;
          if (visListener) {
            document.removeEventListener("visibilitychange", visListener);
            visListener = null;
          }
          pollTarget();
        };
        document.addEventListener("visibilitychange", visListener);
      };

      const fireIfReady = () => {
        if (token.cancelled || !mountedRef.current) return;
        if (userIdRef.current !== token.userId) return cancel();
        // High #5: re-check live visibility and ref-backed pathname at fire time
        if (document.visibilityState !== "visible") return waitForVisible();
        const expected = routeRef.current;
        if (depsRef.current.pathname() !== expected || pathnameRef.current !== expected) return cancel();
        if (stateRef.current.open) return cancel();
        if (requestedKind === "auto" && depsRef.current.store.hasSeen(token.userId)) return cancel();

        if (requestedKind !== "preview") {
          const targetRect = queryVisibleTargetRect(document, "next-step");
          if (!targetRect) return cancel();
        }

        token.cleanup();
        pendingTokensRef.current.delete(token);

        const activeEl = document.activeElement;
        const shell = document.querySelector<HTMLElement>("[data-app-shell]");
        openerRef.current =
          activeEl instanceof HTMLElement &&
          activeEl !== document.body &&
          (!shell || shell.contains(activeEl))
            ? activeEl
            : null;

        setNextStepTitle(readNextStepTitle(document));
        lastHoleRef.current = null;
        prevStepIndexRef.current = null;
        lastViewedStepKeyRef.current = null;
        scrollLockRef.current.recordCurrentScroll();

        const startStep = resolveStep(clampedIndex, {
          firstName: user.firstName,
          nextStep: readNextStepTitle(document),
        });
        liveRef.current = true;
        dispatch({ type: "start", kind: requestedKind, index: clampedIndex });
        // Seen from the moment it opens, not only once it is dismissed (finding 36): a refresh, or a second tab,
        // while the tour is still open must not open it a second time. How it ends replaces this record on close.
        if (requestedKind !== "preview") {
          depsRef.current.store.markSeen(token.userId, {
            at: Date.now(),
            how: "opened",
            step: clampedIndex,
          });
        }
        emitTrack("tour_started", {
          step: clampedIndex,
          id: startStep.id,
          kind: requestedKind,
        });
      };

      const startDelay = () => {
        if (token.cancelled || !mountedRef.current) return;
        if (requestedKind === "preview") {
          fireIfReady();
          return;
        }
        // High #5: never open in a tab that became hidden during the 400ms delay. Wait for it to be shown again.
        delayVisListener = () => {
          if (document.visibilityState !== "visible") {
            waitForVisible();
          }
        };
        document.addEventListener("visibilitychange", delayVisListener);
        delayTimer = setTimeout(() => {
          if (delayVisListener) {
            document.removeEventListener("visibilitychange", delayVisListener);
            delayVisListener = null;
          }
          delayTimer = null;
          fireIfReady();
        }, TOUR_OPEN_DELAY_MS);
      };

      const pollTarget = () => {
        const startMs = Date.now();
        const tick = () => {
          rafId = null;
          if (token.cancelled || !mountedRef.current) return;
          if (document.visibilityState !== "visible") return waitForVisible();
          const hasTarget =
            requestedKind === "preview" || Boolean(queryVisibleTargetRect(document, "next-step"));
          if (hasTarget) {
            startDelay();
            return;
          }
          if (Date.now() - startMs >= TOUR_READY_TIMEOUT_MS) {
            cancel();
            return;
          }
          rafId = window.requestAnimationFrame(tick);
        };
        rafId = window.requestAnimationFrame(tick);
      };

      if (document.visibilityState === "visible") {
        pollTarget();
      } else {
        waitForVisible();
      }

      return cancel;
    },
    [emitTrack, user.firstName],
  );

  const contextValue = useMemo(
    () => ({ open: state.open, requestStart, close }),
    [state.open, requestStart, close],
  );

  return (
    <TourContext.Provider value={contextValue}>
      {children}
      {mounted &&
        state.open &&
        typeof document !== "undefined" &&
        createPortal(
          <TourErrorBoundary onError={handleOverlayError}>
            <TourOverlay
              step={step}
              layout={layout}
              moving={moving}
              instant={instant}
              onGlideEnd={handleGlideEnd}
            >
              <TourCard
                step={step}
                top={layout.card.top}
                left={layout.card.left}
                maxWidth={layout.card.maxWidth}
                maxHeight={layout.card.maxHeight}
                onPrimary={handlePrimary}
                onBack={handleBack}
                onSkip={handleSkip}
                primaryRef={primaryRef}
                scrollerRef={scrollerRef}
                liveText={liveText}
              />
            </TourOverlay>
          </TourErrorBoundary>,
          document.body,
        )}
    </TourContext.Provider>
  );
}
