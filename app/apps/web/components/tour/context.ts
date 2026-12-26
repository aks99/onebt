"use client";
import { createContext, useContext } from "react";
import type { TourContextValue } from "@/lib/tour/types";

const NOOP_CONTEXT: TourContextValue = {
  open: false,
  requestStart: () => () => {},
  close: () => {},
};

export const TourContext = createContext<TourContextValue>(NOOP_CONTEXT);

export function useTour(): TourContextValue {
  return useContext(TourContext);
}
