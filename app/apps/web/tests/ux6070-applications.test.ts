// @vitest-environment jsdom
import React from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { cleanup, fireEvent, render, screen, within } from "@testing-library/react";

vi.mock("next/link", async () => (await import("./helpers/tour-mocks")).createNextLinkMock());
vi.mock("next/navigation", () => ({ useRouter: () => ({ refresh: vi.fn(), push: vi.fn() }) }));
vi.mock("@/app/(app)/find/applications/actions", () => ({ moveStatus: vi.fn() }));

import { ApplicationsViews } from "@/components/pipeline/ApplicationsViews";
import type { BoardCard } from "@/components/pipeline/Board";
import { UiModeProvider } from "@/components/ui/GuidedHint";
import { applicationStepText } from "@/lib/pipeline/steps";

// M8: the applications as a plain list first, with the board one press away.

const h = React.createElement;
const card = (over: Partial<BoardCard>): BoardCard => ({ id: "a1", name: "TEDxBoston", city: "Boston", status: "drafting", deadline: null, readinessLevel: 3, appliedAt: null, followUpAt: null, followUpSent: false, outcomeAt: null, counts: false, expired: false, stale: false, ...over } as BoardCard);
const cards = [card({ deadline: "2027-01-06" }), card({ id: "a2", name: "TEDxPune", status: "applied", appliedAt: "2026-12-01" }), card({ id: "a3", name: "TEDxOld", status: "planned", deadline: "2026-12-01" })];
const show = (mode: "guided" | "expert" = "guided") => render(h(UiModeProvider, { mode, children: h(ApplicationsViews, { cards }) }));
const picked = () => screen.getAllByRole("radio").filter((r) => r.getAttribute("aria-checked") === "true").map((r) => r.textContent);

beforeEach(() => { vi.stubGlobal("React", React); vi.useFakeTimers({ toFake: ["Date"], now: new Date("2026-12-25T00:00:00Z") }); });
afterEach(() => { cleanup(); vi.useRealTimers(); window.localStorage.clear(); vi.unstubAllGlobals(); vi.restoreAllMocks(); });

it("each status has one plain sentence", () => {
  const text = Object.fromEntries(["planned", "researching", "drafting", "ready", "applied", "follow_up_due", "interview", "accepted", "declined", "reapply", "withdrawn"].map((s) => [s, applicationStepText(s)]));
  expect(text).toEqual({
    planned: "You are on Step 1 of 3: research the event", researching: "You are on Step 1 of 3: research the event", drafting: "You are on Step 2 of 3: write your answers", ready: "You are on Step 3 of 3: submit on the organizer's form",
    applied: "Sent. Waiting to hear.", follow_up_due: "Sent. Waiting to hear.", interview: "Interview stage.", accepted: "Accepted.", declined: "Declined.", reapply: "Reapply next cycle.", withdrawn: "Withdrawn.",
  });
});

describe("List and Board", () => {
  it("starts on the list in Guided mode and on the board in Expert mode", () => {
    show("guided"); expect(picked()).toEqual(["✓ List"]); expect(screen.getByRole("list", { name: "Your applications" })).toBeTruthy(); cleanup();
    show("expert"); expect(picked()).toEqual(["✓ Board"]); expect(screen.queryByRole("list", { name: "Your applications" })).toBeNull();
  });
  it("remembers the choice, and works when storage is blocked", () => {
    show(); fireEvent.click(screen.getByRole("radio", { name: /Board/ })); expect(window.localStorage.getItem("obt_apps_view")).toBe("board"); cleanup();
    show(); expect(picked()).toEqual(["✓ Board"]);
    fireEvent.keyDown(screen.getByRole("radio", { name: /Board/ }), { key: "ArrowLeft" }); expect(picked()).toEqual(["✓ List"]); cleanup();
    vi.stubGlobal("localStorage", { getItem() { throw new Error("blocked"); }, setItem() { throw new Error("blocked"); }, clear() {} });
    show(); fireEvent.click(screen.getByRole("radio", { name: /Board/ })); expect(picked()).toEqual(["✓ Board"]);
  });
  it("a row says where the application stands and has one way in", () => {
    show();
    const rows = within(screen.getByRole("list", { name: "Your applications" })).getAllByRole("listitem");
    expect(rows).toHaveLength(3);
    expect(rows[0].textContent).toContain("12 days left to apply"); expect(rows[0].textContent).toContain("You are on Step 2 of 3: write your answers");
    expect(rows[1].textContent).toContain("Sent. Waiting to hear."); expect(rows[2].textContent).toContain("Deadline passed");
    expect(rows.map((r) => within(r).getAllByRole("link").map((a) => [a.textContent, a.getAttribute("href")]))).toEqual([[["Continue with TEDxBoston", "/find/applications/a1"]], [["Continue with TEDxPune", "/find/applications/a2"]], [["Continue with TEDxOld", "/find/applications/a3"]]]);
  });
  it("the board's buttons say what they do", () => {
    show("expert");
    const labels = screen.getAllByRole("button").map((b) => b.textContent);
    for (const l of ["Move to Researching", "Move to Ready"]) expect(labels).toContain(l);
    expect(labels.some((l) => l === "Research" || l === "Mark ready")).toBe(false);
    expect(document.body.textContent).toContain("12 days left"); expect(document.body.textContent).toContain("Level 3 of 4");
  });
});
