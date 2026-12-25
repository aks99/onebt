// @vitest-environment jsdom
import React from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { TextSizeControl } from "@/components/me/TextSizeControl";
import { TextSizeProvider } from "@/components/ui/TextSize";

// B1 on the screen: one click changes the page, and the choice is kept in the cookie and in localStorage.

const h = React.createElement;
const root = document.documentElement;
const radio = (name: RegExp) => screen.getByRole("radio", { name });
const checked = () => screen.getAllByRole("radio").filter((r) => r.getAttribute("aria-checked") === "true").map((r) => r.textContent);
const show = (initial?: "standard" | "large" | "xl") => render(h(TextSizeProvider, { initial, children: h(TextSizeControl) }));
let fetchSpy: ReturnType<typeof vi.fn>;

beforeEach(() => { vi.stubGlobal("React", React); fetchSpy = vi.fn(); vi.stubGlobal("fetch", fetchSpy); });
afterEach(() => {
  cleanup(); root.removeAttribute("data-text-size"); window.localStorage.clear();
  document.cookie = "obt_text_size=; Path=/; Max-Age=0"; vi.unstubAllGlobals();
});

describe("Text size on My account", () => {
  it("Large sets the page, the cookie and localStorage at once, and says so, with no request", () => {
    show();
    expect(checked()).toEqual([expect.stringContaining("Standard")]);
    fireEvent.click(radio(/^Large/));
    expect(root.getAttribute("data-text-size")).toBe("large");
    expect(document.cookie).toContain("obt_text_size=large");
    expect(window.localStorage.getItem("obt_text_size")).toBe("large");
    expect(checked()).toEqual([expect.stringContaining("Large")]);
    expect(screen.getByRole("status").textContent).toBe("✓ Saved");
    expect(fetchSpy).not.toHaveBeenCalled();
  });
  it("Standard takes the attribute away again and is remembered as a choice", () => {
    show("xl"); root.setAttribute("data-text-size", "xl");
    fireEvent.click(radio(/^Standard/));
    expect(root.hasAttribute("data-text-size")).toBe(false);
    expect(document.cookie).toContain("obt_text_size=standard");
  });
  it("starts from what the server read in the cookie", () => {
    show("xl");
    expect(checked()).toEqual([expect.stringContaining("Extra large")]);
  });
  it("shows the size the page already has when only localStorage knew it", () => {
    root.setAttribute("data-text-size", "large"); show();
    expect(checked()).toEqual([expect.stringContaining("Large")]);
  });
  it("moves with the arrow keys, and only the picked option is in the tab order", () => {
    show();
    fireEvent.keyDown(radio(/^Standard/), { key: "ArrowRight" });
    expect(root.getAttribute("data-text-size")).toBe("large");
    fireEvent.keyDown(radio(/^✓ Large|^Large/), { key: "End" });
    expect(root.getAttribute("data-text-size")).toBe("xl");
    expect(screen.getAllByRole("radio").map((r) => r.tabIndex)).toEqual([-1, -1, 0]);
  });
});
