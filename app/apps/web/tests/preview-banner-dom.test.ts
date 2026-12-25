// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import React from "react";
import { cleanup, render } from "@testing-library/react";

// The preview banner's quick switch: one link per role and one to leave, each keeping the page the visitor is on.

const nav = vi.hoisted(() => ({ pathname: "/find/events" as string | null }));
vi.mock("next/navigation", () => ({ usePathname: () => nav.pathname }));

import { PreviewRoleLinks } from "@/components/preview/PreviewRoleLinks";
import { PreviewStaffOnly } from "@/components/preview/PreviewBanner";

beforeEach(() => { vi.stubGlobal("React", React); nav.pathname = "/find/events"; });
afterEach(() => { cleanup(); vi.unstubAllGlobals(); });

const links = (container: HTMLElement) => Array.from(container.querySelectorAll("a")).map((a) => [a.textContent, a.getAttribute("href")]);

describe("preview role switch", () => {
  it("links to every role and to off, on the current pathname", () => {
    const { container } = render(React.createElement(PreviewRoleLinks, { role: "paid" }));
    expect(links(container)).toEqual([
      ["Admin", "/find/events?a=admin"],
      ["Free plan (Spark)", "/find/events?a=trial"],
      ["Paid member", "/find/events?a=paid"],
      ["Exit preview", "/find/events?a=off"],
    ]);
  });

  it("marks the active role and follows the pathname", () => {
    nav.pathname = "/admin/members";
    const { container } = render(React.createElement(PreviewRoleLinks, { role: "admin" }));
    const current = container.querySelectorAll('a[aria-current="true"]');
    expect(current).toHaveLength(1);
    expect(current[0].getAttribute("href")).toBe("/admin/members?a=admin");
    expect(links(container).map(([, href]) => href)).toEqual(["/admin/members?a=admin", "/admin/members?a=trial", "/admin/members?a=paid", "/admin/members?a=off"]);
  });

  it("uses plain links, so a switch is a real request the middleware sees", () => {
    const { container } = render(React.createElement(PreviewRoleLinks, { role: "trial" }));
    expect(container.querySelectorAll("a[href]")).toHaveLength(4);
    nav.pathname = null;
    cleanup();
    const home = render(React.createElement(PreviewRoleLinks, { role: "trial" }));
    expect(links(home.container)[0][1]).toBe("/?a=admin");
  });

  it("a member role on a staff screen is told why, with a way to the admin preview", () => {
    const { container } = render(React.createElement(PreviewStaffOnly, { role: "paid", area: "Admin", needs: "admins" }));
    expect(container.querySelector("[data-preview-denied]")).not.toBeNull();
    expect(container.textContent).toContain("Admin is for admins only");
    expect(container.textContent).toContain("Paid member");
    expect(links(container)).toEqual([["Switch to the admin preview", "?a=admin"], ["Go to Today", "/today"]]);
  });
});
