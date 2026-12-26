import React from "react";
import { vi } from "vitest";

// Zero-dependency mock factories safe to call inside hoisted async vi.mock() callbacks.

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
