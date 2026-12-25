// @vitest-environment jsdom
import React from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { act, cleanup, fireEvent, render, screen, within } from "@testing-library/react";
import { Button, RubricChip } from "@onebigtalk/ui";

vi.mock("next/link", async () => (await import("./helpers/tour-mocks")).createNextLinkMock());

import { AiResultNote } from "@/components/ui/AiResultNote";
import { ErrorNote } from "@/components/ui/ErrorNote";
import { UiModeProvider } from "@/components/ui/GuidedHint";
import { InlineConfirm } from "@/components/ui/InlineConfirm";
import { SaveStatus, type SaveState } from "@/components/ui/SaveStatus";
import { StepFooter } from "@/components/ui/StepFooter";
import { WhatToDo } from "@/components/ui/WhatToDo";
import { aiNote } from "@/lib/ui/copy";

// The pieces every screen of the UX upgrade is built from.

const h = React.createElement;
beforeEach(() => { vi.stubGlobal("React", React); });
afterEach(() => { cleanup(); vi.useRealTimers(); vi.unstubAllGlobals(); vi.restoreAllMocks(); });

describe("StepFooter", () => {
  it("has the way back first and one filled link for the next step", () => {
    render(h(StepFooter, { back: { href: "/find/events", label: "Event Finder" }, next: { href: "/find/pitch", label: "build your Pitch Pack" } }));
    const links = within(screen.getByRole("navigation", { name: "Next step" })).getAllByRole("link");
    expect(links.map((a) => [a.textContent, a.getAttribute("href")])).toEqual([["← Back: Event Finder", "/find/events"], ["Next: build your Pitch Pack", "/find/pitch"]]);
    expect(links.filter((a) => a.className.includes("bg-[var(--primary)]"))).toEqual([links[1]]);
    expect(screen.getByText("Finished here?")).toBeTruthy();
  });
  it("shows a verbatim label as it is, and nothing at all with nowhere to go", () => {
    const { container, rerender } = render(h(StepFooter, { next: { href: "/today", label: "Back to Today", verbatim: true }, lead: "This is the last step." }));
    expect(screen.getByRole("link").textContent).toBe("Back to Today"); expect(screen.getByText("This is the last step.")).toBeTruthy();
    rerender(h(StepFooter, {})); expect(container.innerHTML).toBe("");
  });
});

describe("InlineConfirm", () => {
  it("asks on the page and never opens the browser's dialog", () => {
    const dialog = vi.spyOn(window, "confirm"); const onYes = vi.fn(), onNo = vi.fn();
    render(h(InlineConfirm, { question: "Replace it?", yes: "Yes, replace it", no: "No, keep mine", onYes, onNo }));
    const group = within(screen.getByRole("group", { name: "Confirm" }));
    expect(group.getByRole("status").textContent).toBe("Replace it?");
    fireEvent.click(group.getByRole("button", { name: "No, keep mine" })); expect(onNo).toHaveBeenCalledOnce(); expect(onYes).not.toHaveBeenCalled();
    fireEvent.click(group.getByRole("button", { name: "Yes, replace it" })); expect(onYes).toHaveBeenCalledOnce();
    expect(dialog).not.toHaveBeenCalled();
  });
});

describe("SaveStatus and ErrorNote", () => {
  it.each([["idle", ""], ["saving", "Saving…"], ["saved", "✓ Saved"], ["error", "Not saved. Check your connection and try again."]] as [SaveState, string][])("%s", (state, text) => {
    render(h(SaveStatus, { state }));
    expect(screen.getByRole("status").textContent).toBe(text); expect(screen.getByRole("status").getAttribute("data-save-status")).toBe(state);
  });
  it("an error is announced and does not depend on color", () => {
    render(h(ErrorNote, null, "Could not save it."));
    expect(screen.getByRole("alert").textContent).toBe("!Could not save it."); expect(screen.getByRole("alert").className).toContain("border");
  });
});

describe("WhatToDo", () => {
  const steps = ["Paste a short bio.", "Read the ideas.", "Lock one."];
  it("is a numbered list in Guided mode", () => {
    render(h(UiModeProvider, { mode: "guided", children: h(WhatToDo, { steps }) }));
    expect(screen.getByText("What to do here")).toBeTruthy();
    expect(within(screen.getByRole("list")).getAllByRole("listitem").map((li) => li.textContent)).toEqual(steps);
    expect(screen.getByRole("list").tagName).toBe("OL");
  });
  it("waits behind Show guide in Expert mode", () => {
    render(h(UiModeProvider, { mode: "expert", children: h(WhatToDo, { steps }) }));
    expect(screen.queryByRole("list")).toBeNull();
    fireEvent.click(screen.getByRole("button", { name: "Show guide" })); expect(screen.getAllByRole("listitem")).toHaveLength(3);
  });
});

describe("Button: only the pressed one says it is working", () => {
  function Pair({ loadingLabel }: { loadingLabel?: string }) {
    const [loading, setLoading] = React.useState(false);
    return h("div", null, h(Button, { loading, loadingLabel, onClick: () => setLoading(true) }, "Save brief"), h(Button, { loading, onClick: () => setLoading(true) }, "Check it"), h("a", { href: "#", onClick: () => setLoading(false) }, "done"));
  }
  const labels = () => screen.getAllByRole("button").map((b) => b.textContent);
  it("keeps the other button's label and disables both", () => {
    render(h(Pair)); fireEvent.click(screen.getByText("Save brief"));
    expect(labels()).toEqual(["Save brief…", "Check it"]);
    expect(screen.getAllByRole("button").every((b) => (b as HTMLButtonElement).disabled)).toBe(true);
    fireEvent.click(screen.getByText("done")); expect(labels()).toEqual(["Save brief", "Check it"]);
    fireEvent.click(screen.getByText("Check it")); expect(labels()).toEqual(["Save brief", "Check it…"]);
  });
  it("uses its own progress words when it has them", () => {
    render(h(Pair, { loadingLabel: "Saving" })); fireEvent.click(screen.getByText("Save brief")); expect(labels()).toEqual(["Saving", "Check it"]);
  });
  it("forgets a press that started nothing", () => {
    vi.useFakeTimers();
    const { rerender } = render(h(Button, { loading: false }, "Open")); fireEvent.click(screen.getByRole("button"));
    act(() => { vi.advanceTimersByTime(1600); });
    rerender(h(Button, { loading: true }, "Open")); expect(labels()).toEqual(["Open"]);
  });
  it("still calls the handler and still submits a form", () => {
    const submit = vi.fn((e: Event) => e.preventDefault());
    render(h("form", { onSubmit: submit as never }, h(Button, { type: "submit" }, "Send"))); fireEvent.click(screen.getByRole("button")); expect(submit).toHaveBeenCalledOnce();
  });
});

describe("RubricChip", () => {
  it("says Level N of 4 and prints the standard once when asked to", () => {
    const { container, rerender } = render(h(RubricChip, { criterion: "Clarity", level: 2, standard: "One idea, said once." }));
    expect(container.textContent).toContain("Level 2 of 4"); expect(container.querySelector("[title]")).toBeNull(); expect(container.querySelector(".sr-only")?.textContent).toContain("One idea, said once.");
    rerender(h(RubricChip, { criterion: "Clarity", level: 2, standard: "One idea, said once.", showStandard: true }));
    expect(container.querySelector("[data-rubric-standard]")?.textContent).toBe("One idea, said once."); expect(container.textContent?.split("One idea, said once.")).toHaveLength(2);
  });
});

describe("the notes around AI", () => {
  it("names the time, what it uses and what is kept", () => {
    expect(aiNote()).toBe("Takes about a minute.");
    expect(aiNote({ uses: { left: 3, one: "outline", many: "outlines" }, keeps: "Your current version is kept." })).toBe("Takes about a minute. Uses 1 of your 3 remaining outlines this month. Your current version is kept.");
    expect(aiNote({ uses: { left: 1, one: "outline", many: "outlines" } })).toBe("Takes about a minute. Uses your last outline this month.");
    expect(aiNote({ uses: { left: 0, one: "outline", many: "outlines" } })).toBe("Takes about a minute.");
  });
  it("offers the previous version only when there is one", () => {
    const onKeep = vi.fn(), onGoBack = vi.fn();
    const { rerender } = render(h(AiResultNote, { title: "After it", changed: ["Opening"], onKeep, onGoBack }));
    expect(screen.getByText(/Changed sections: Opening\./)).toBeTruthy(); fireEvent.click(screen.getByRole("button", { name: "Go back to the previous version" })); expect(onGoBack).toHaveBeenCalledOnce();
    rerender(h(AiResultNote, { title: "After it", onKeep })); expect(screen.queryByRole("button", { name: /Go back/ })).toBeNull();
    fireEvent.click(screen.getByRole("button", { name: "Keep this version" })); expect(onKeep).toHaveBeenCalledOnce();
  });
});
