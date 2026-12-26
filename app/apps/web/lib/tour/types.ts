import type * as React from "react";
import type { TourDestination } from "@/lib/analytics/events";

export const TOUR_VERSION = 1;
export const TOUR_ROUTE = "/today";
export const TOUR_OPEN_DELAY_MS = 400;
export const TOUR_READY_TIMEOUT_MS = 3000;
export const TOUR_FINISH_MODE: "navigate" | "focus" = "navigate";
export const TOUR_STEP_COUNT = 7;

export type TourTargetId =
  | "next-step"
  | "first-task"
  | "pillars"
  | "journey"
  | "this-week"
  | "this-week-title"
  | "me";

export type TourStepId =
  | "welcome"
  | "next-step"
  | "pillars"
  | "journey"
  | "this-week"
  | "saved"
  | "finish";

export type Side = "bottom" | "top" | "right" | "left";
export type TourStartKind = "auto" | "replay" | "preview";
export type TourCloseReason = "completed" | "skipped" | "escaped" | "route" | "synced";

export interface TourStep {
  id: TourStepId;
  kind: "welcome" | "spotlight" | "finish";
  target: TourTargetId | null;
  compactTarget: TourTargetId | null;
  scroll: boolean; // true for page content, false for fixed chrome
  prefer: Side[];
  title: string; // may hold {firstName}
  lines: string[]; // may hold {product}
  primary: string;
}

export interface TourCopyVars {
  firstName: string | null;
  nextStep: string | null;
}

export interface ResolvedStep {
  id: TourStepId;
  index: number;
  kind: TourStep["kind"];
  target: TourTargetId | null;
  compactTarget: TourTargetId | null;
  scroll: boolean;
  prefer: Side[];
  label: string;
  title: string;
  lines: string[];
  emphasis: string | null; // next-step title on the finish card
  announce: string; // live-region text; never contains "Step 0"
  primary: string;
  // Every card can be dismissed by touch (finding 39). The control reads "Skip tour" until the last card, where
  // the tour is over and it reads "Close tour": it closes without opening the next step.
  showSkip: boolean;
  skipLabel: string;
  showBack: boolean;
  // Bar contract across all 7 cards (indices 0..6):
  // bars with i < dotsOn are done (data-on), bar with i === dotsNow is current (data-now),
  // remaining bars up to dotsTotal - 1 are hollow.
  dotsOn: number;
  dotsNow: number;
  dotsTotal: number;
}

// "opened" is written the moment the tour opens, so a refresh or a second tab does not open it again before the
// member has dismissed it (finding 36). The way it ended replaces it when the tour closes.
export type TourSeenHow = Exclude<TourCloseReason, "synced"> | "opened";

export interface TourSeenRecord {
  v: number;
  at: number;
  how: TourSeenHow;
  step: number;
}

export interface TourStore {
  hasSeen(userId: string): boolean;
  markSeen(userId: string, record: Omit<TourSeenRecord, "v">): void;
  // onSeen receives how the other tab's record says the tour was seen, or null when the record does not say.
  subscribe(userId: string, onSeen: (how: TourSeenHow | null) => void): () => void;
}

export interface Rect {
  top: number;
  left: number;
  width: number;
  height: number;
}

export interface Size {
  width: number;
  height: number;
}

export interface Insets {
  top: number;
  bottom: number;
}

export interface Measure {
  viewport: Rect;
  insets: Insets;
  target: Rect | null;
  compact: Rect | null;
  card: Size;
}

export interface SpotlightLayout {
  mode: "spotlight" | "compact" | "center";
  reason: "placed" | "constrained" | "compact" | "no-target" | "below-minimum";
  subject: Rect | null; // original rect of what is lit; null when centred
  hole: Rect | null;
  card: {
    placement: Side | "center";
    top: number;
    left: number;
    maxWidth: number;
    maxHeight: number;
  };
}

export interface TourState {
  open: boolean;
  index: number;
  kind: TourStartKind | null;
}

export type TourAction =
  | { type: "start"; kind: TourStartKind; index?: number }
  | { type: "next" }
  | { type: "back" }
  | { type: "close" };

export interface KeyInput {
  key: string;
  altKey: boolean;
  ctrlKey: boolean;
  metaKey: boolean;
  shiftKey: boolean;
  repeat: boolean;
  onControl: boolean; // focus is on a button inside the card
  cardScrollable: boolean;
}

export type KeyResult =
  | { do: "next" | "back" | "primary" | "native" | "block" }
  | { do: "close"; reason: "escaped" }
  | { do: "trap"; direction: "forward" | "backward" }
  | { do: "scroll"; by: "line-up" | "line-down" | "page-up" | "page-down" | "start" | "end" };

export type TourEventName =
  | "tour_started"
  | "tour_step_viewed"
  | "tour_skipped"
  | "tour_completed";

export interface TourEventProps {
  step: number;
  id: TourStepId;
  kind: TourStartKind;
  how?: "skipped" | "escaped" | "route";
  dest?: TourDestination;
}

export interface TourDeps {
  store: TourStore;
  track(event: TourEventName, props: TourEventProps): void;
  navigate(href: string): void;
  pathname(): string; // live window.location.pathname
  measure(step: ResolvedStep, card: HTMLElement | null): Measure;
  readFirstTask(doc: Document): { el: HTMLAnchorElement; href: string } | null;
}

export interface TourStartRequest {
  kind: TourStartKind;
  index?: number;
}

export interface TourContextValue {
  open: boolean;
  requestStart(req: TourStartRequest): () => void; // returns cancel; calling cancel twice is safe
  close(reason: TourCloseReason): void; // no-op when closed
}

export interface TourProviderProps {
  user: { id: string; firstName: string | null };
  mode?: "live" | "preview";
  route?: string; // defaults to TOUR_ROUTE
  deps?: Partial<TourDeps>;
  children: React.ReactNode;
}

export interface TourTriggerProps {
  onboardingComplete: boolean; // 2B: no account-age input exists
}

export interface TourOverlayProps {
  step: ResolvedStep;
  layout: SpotlightLayout;
  moving: boolean;
  instant: boolean;
  onGlideEnd(): void;
  children: React.ReactNode;
}

export interface TourCardProps {
  step: ResolvedStep;
  maxWidth: number;
  maxHeight: number;
  onPrimary(): void;
  onBack(): void;
  onSkip(): void;
  primaryRef: React.Ref<HTMLButtonElement>;
  scrollerRef: React.Ref<HTMLDivElement>;
  liveText: string;
}
