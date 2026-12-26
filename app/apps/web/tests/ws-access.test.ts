// @vitest-environment jsdom
import { readFileSync, readdirSync } from "node:fs";
import React from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { cleanup, render, screen } from "@testing-library/react";

// The one way into the six member screens: who is sent away, who sees the plans, and what a failed read does.

const w = vi.hoisted(() => ({
  user: { id: "u1" } as { id: string } | null, talk: { id: "t1" } as unknown, talkThrows: false, asked: [] as unknown[],
  rpc: {} as Record<string, { data: unknown; error?: unknown }>, pausedUntil: null as string | null, flagOff: false, flag: { data: { enabled: true }, error: null } as { data: unknown; error: unknown },
}));
vi.mock("next/link", async () => (await import("./helpers/tour-mocks")).createNextLinkMock());
vi.mock("next/navigation", () => ({ redirect: (to: string) => { throw new Error(`REDIRECT ${to}`); } }));
vi.mock("@/lib/feature-flags", () => ({ requireFlag: async (f: string[]) => { w.asked.push(f); if (w.flagOff) throw new Error("REDIRECT /today"); } }));
vi.mock("@/lib/supabase/server", () => ({
  currentUser: async () => w.user,
  supabaseServer: async () => ({
    rpc: async (n: string) => w.rpc[n] ?? { data: null, error: null },
    from: (t: string) => ({ select: () => ({ eq: () => ({ maybeSingle: async () => (t === "feature_flags" ? w.flag : { data: { paused_until: w.pausedUntil }, error: null }) }) }) }),
  }),
}));
vi.mock("@/lib/talks", () => ({
  TalkLoadError: class extends Error {},
  currentTalk: async (_u: string, id?: string) => { if (w.talkThrows) throw new Error("down"); w.asked.push(id ?? "current"); return w.talk; },
}));

import { memberForAction, openWorkspaceScreen } from "@/lib/workspace/access";
import { MembersOnly } from "@/components/workspace/MembersOnly";

const h = React.createElement;
beforeEach(() => { vi.stubGlobal("React", React); Object.assign(w, { user: { id: "u1" }, talk: { id: "t1" }, talkThrows: false, asked: [], rpc: { has_paid_member_access: { data: true } }, pausedUntil: null, flagOff: false, flag: { data: { enabled: true }, error: null } }); });
afterEach(() => { cleanup(); vi.unstubAllGlobals(); });

describe("openWorkspaceScreen", () => {
  it("asks for the workspace switch first and opens for a member", async () => {
    const s = await openWorkspaceScreen("/find/promise");
    expect(w.asked[0]).toEqual(["workspace_v2"]);
    expect(s).toMatchObject({ user: { id: "u1" }, talk: { id: "t1" }, access: true, plan: null });
  });
  it("sends away a signed-out visitor, a member with no talk, and everyone while the switch is off", async () => {
    w.user = null; await expect(openWorkspaceScreen("/find/avatar")).rejects.toThrow("REDIRECT /login?next=/find/avatar");
    w.user = { id: "u1" }; w.talk = null; await expect(openWorkspaceScreen("/find/avatar")).rejects.toThrow("REDIRECT /onboarding");
    w.flagOff = true; await expect(openWorkspaceScreen("/find/avatar")).rejects.toThrow("REDIRECT /today");
  });
  it("a membership that could not be read is an error to retry, never the plans", async () => {
    w.rpc.has_paid_member_access = { data: null, error: { message: "down" } };
    await expect(openWorkspaceScreen("/find/avatar")).rejects.toThrow("could not be checked");
  });
  it("opens for a free member without access, and says when the plan is only paused", async () => {
    w.rpc = { has_paid_member_access: { data: false }, has_paid_plan: { data: false } };
    expect(await openWorkspaceScreen("/find/avatar")).toMatchObject({ access: false, plan: { paid: false, paused: false } });
    w.rpc.has_paid_plan = { data: true }; w.pausedUntil = "2999-01-01T00:00:00Z";
    expect(await openWorkspaceScreen("/find/avatar")).toMatchObject({ access: false, plan: { paid: true, paused: true } });
  });
});

describe("memberForAction", () => {
  it("reads the named talk back for the caller", async () => {
    expect(await memberForAction("t1")).toMatchObject({ ok: true, userId: "u1", talk: { id: "t1" } });
    expect(w.asked).toContain("t1");
  });
  it("refuses a bad id, a signed-out caller, another member's talk, a free member, a paused one and a failed read", async () => {
    expect(await memberForAction({ evil: 1 })).toMatchObject({ code: "BAD_INPUT" });
    w.user = null; expect(await memberForAction("t1")).toMatchObject({ code: "NOT_AUTHENTICATED" });
    w.user = { id: "u1" }; w.talk = null; expect(await memberForAction("t1")).toMatchObject({ code: "NOT_FOUND" });
    w.talk = { id: "t1" }; w.rpc = { has_paid_member_access: { data: false }, has_paid_plan: { data: false } };
    expect(await memberForAction("t1")).toMatchObject({ code: "PLAN_REQUIRED" });
    w.rpc.has_paid_plan = { data: true }; w.pausedUntil = "2999-01-01T00:00:00Z";
    expect(await memberForAction("t1")).toMatchObject({ code: "PLAN_PAUSED" });
    w.rpc.has_paid_member_access = { data: null, error: {} }; expect(await memberForAction("t1")).toMatchObject({ code: "TRY_AGAIN" });
    w.talkThrows = true; expect(await memberForAction("t1")).toMatchObject({ code: "TRY_AGAIN" });
  });
});

// Owner decision 4A: paying members only. has_member_access says yes to a free plan inside its trial, so it must not be the question.
describe("a free plan inside its trial", () => {
  beforeEach(() => { w.rpc = { has_member_access: { data: true }, has_paid_plan: { data: false }, has_paid_member_access: { data: false } }; });
  it("sees the plans on the screen and is refused by the action", async () => {
    expect(await openWorkspaceScreen("/find/promise")).toMatchObject({ access: false, plan: { paid: false, paused: false } });
    expect(await memberForAction("t1")).toMatchObject({ ok: false, code: "PLAN_REQUIRED" });
  });
  it("and a paid plan is let in", async () => {
    w.rpc = { has_member_access: { data: true }, has_paid_plan: { data: true }, has_paid_member_access: { data: true } };
    expect(await openWorkspaceScreen("/find/promise")).toMatchObject({ access: true });
    expect(await memberForAction("t1")).toMatchObject({ ok: true });
  });
});

// Owner decision 2A: the plan has ended, the 100-applications extension is active. The database says yes (0042) while
// has_paid_plan says no, so nothing here may ask for a paid plan on top. A pause left on the row changes nothing.
describe("a member on the access extension, with no paid plan", () => {
  beforeEach(() => { w.rpc = { has_member_access: { data: true }, has_paid_plan: { data: false }, has_paid_member_access: { data: true } }; });
  it.each([null, "2999-01-01T00:00:00Z"])("opens the screen and saves (paused_until %s)", async (until) => {
    w.pausedUntil = until;
    expect(await openWorkspaceScreen("/find/promise")).toMatchObject({ access: true, plan: null });
    expect(await openWorkspaceScreen("/journey/visibility")).toMatchObject({ access: true, plan: null });
    expect(await memberForAction("t1")).toMatchObject({ ok: true, userId: "u1", talk: { id: "t1" } });
  });
  it("once the extension has run out, sees the plans and is refused", async () => {
    w.rpc = { has_member_access: { data: false }, has_paid_plan: { data: false }, has_paid_member_access: { data: false } };
    expect(await openWorkspaceScreen("/find/promise")).toMatchObject({ access: false, plan: { paid: false, paused: false } });
    expect(await memberForAction("t1")).toMatchObject({ ok: false, code: "PLAN_REQUIRED" });
  });
  it("with a paused plan under it, is told about the pause and not shown the plans", async () => {
    // has_member_access says yes to this pair, has_paid_member_access does not.
    w.rpc = { has_member_access: { data: true }, has_paid_plan: { data: true }, has_paid_member_access: { data: false } }; w.pausedUntil = "2999-01-01T00:00:00Z";
    expect(await openWorkspaceScreen("/find/promise")).toMatchObject({ access: false, plan: { paid: true, paused: true } });
    expect(await memberForAction("t1")).toMatchObject({ ok: false, code: "PLAN_PAUSED" });
  });
});

describe("memberForAction and the workspace switch", () => {
  it("refuses a paying member while the switch is off or missing, before the talk is read", async () => {
    for (const data of [{ enabled: false }, null]) {
      w.flag = { data, error: null }; w.asked = [];
      expect(await memberForAction("t1")).toMatchObject({ ok: false, code: "FEATURE_OFF" });
      expect(w.asked).toEqual([]);
    }
  });
  it("a switch that cannot be read is not on", async () => {
    w.flag = { data: null, error: { message: "down" } };
    expect(await memberForAction("t1")).toMatchObject({ ok: false, code: "TRY_AGAIN" });
  });
});

describe("MembersOnly", () => {
  const base = { title: "Speaker Promise", lead: "One clear promise.", points: ["Point one", "Point two"] };
  it("names the feature and links to the pricing page, with no price of its own", () => {
    const { container } = render(h(MembersOnly, base));
    expect(screen.getByRole("heading", { level: 1 }).textContent).toBe("Speaker Promise");
    expect(screen.getByRole("link", { name: "See the plans" }).getAttribute("href")).toBe("/pricing");
    expect(container.textContent).not.toMatch(/\$\d/);
    expect(screen.queryByLabelText("What you saved")).toBeNull();
    cleanup();
    render(h(MembersOnly, base, [], null));
    expect(screen.queryByLabelText("What you saved")).toBeNull();
  });
  it("sends a paused member back to their plan and keeps what they saved readable", () => {
    render(h(MembersOnly, { ...base, level: 2, plan: { paid: true, paused: true, pausedUntil: null } }, h("p", null, "My sentence")));
    expect(screen.getByRole("heading", { level: 2 }).textContent).toBe("Speaker Promise");
    expect(screen.getByRole("link", { name: "Resume your plan" }).getAttribute("href")).toBe("/me/plan");
    expect(screen.queryByRole("link", { name: "See the plans" })).toBeNull();
    expect(screen.getByLabelText("What you saved").textContent).toContain("My sentence");
  });
});

describe("nothing in the workspace asks the wider question", () => {
  const files = [...readdirSync("lib/workspace").map((f) => `lib/workspace/${f}`), "app/(app)/find/idea-lab/[ideaId]/page.tsx", "app/(app)/write/brief/page.tsx", "app/(app)/write/stories/page.tsx"];
  it.each(files)("%s never gates on has_member_access", (f) => expect(readFileSync(f, "utf8")).not.toContain('rpc("has_member_access"'));
});
