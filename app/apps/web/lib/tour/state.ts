import { TOUR_STEP_COUNT, type KeyInput, type KeyResult, type TourAction, type TourState } from "@/lib/tour/types";

// Pure state machine and keyboard mapping for the Quick Tour.

export const INITIAL_TOUR_STATE: TourState = {
  open: false,
  index: 0,
  kind: null,
};

// Review #13: clamp any requested start index (including preview ?step=N) to integer 0..6.
export function clampStepIndex(raw: number | undefined): number {
  if (typeof raw !== "number" || !Number.isFinite(raw)) return 0;
  return Math.max(0, Math.min(TOUR_STEP_COUNT - 1, Math.trunc(raw)));
}

export function tourReducer(state: TourState, action: TourAction): TourState {
  switch (action.type) {
    case "start":
      if (state.open) return state;
      return {
        open: true,
        index: clampStepIndex(action.index),
        kind: action.kind,
      };
    case "next":
      if (!state.open) return state;
      return {
        ...state,
        index: clampStepIndex(state.index + 1),
      };
    case "back":
      if (!state.open) return state;
      return {
        ...state,
        index: clampStepIndex(state.index - 1),
      };
    case "close":
      if (!state.open) return state;
      return INITIAL_TOUR_STATE;
  }
}

export function keyToAction(input: KeyInput, state: TourState): KeyResult {
  if (!state.open) return { do: "native" };
  if (input.altKey || input.ctrlKey || input.metaKey) return { do: "native" };

  switch (input.key) {
    case "Escape":
      return { do: "close", reason: "escaped" };
    case "ArrowRight":
      return state.index < TOUR_STEP_COUNT - 1 ? { do: "next" } : { do: "block" };
    case "ArrowLeft":
      return state.index > 0 ? { do: "back" } : { do: "block" };
    case "Tab":
      return { do: "trap", direction: input.shiftKey ? "backward" : "forward" };
    case "Enter":
      if (input.repeat) return { do: "block" };
      return input.onControl ? { do: "native" } : { do: "primary" };
    case " ":
      if (input.repeat) return { do: "block" };
      return input.onControl ? { do: "native" } : { do: "block" };
    case "ArrowUp":
      return input.cardScrollable ? { do: "scroll", by: "line-up" } : { do: "block" };
    case "ArrowDown":
      return input.cardScrollable ? { do: "scroll", by: "line-down" } : { do: "block" };
    case "PageUp":
      return input.cardScrollable ? { do: "scroll", by: "page-up" } : { do: "block" };
    case "PageDown":
      return input.cardScrollable ? { do: "scroll", by: "page-down" } : { do: "block" };
    case "Home":
      return input.cardScrollable ? { do: "scroll", by: "start" } : { do: "block" };
    case "End":
      return input.cardScrollable ? { do: "scroll", by: "end" } : { do: "block" };
    default:
      return { do: "native" };
  }
}
