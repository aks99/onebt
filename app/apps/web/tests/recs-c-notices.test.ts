// @vitest-environment jsdom
import React from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { cleanup, render, screen } from "@testing-library/react";

// Fable Phase 2, Priority 5: never tell a member to do something the screen cannot do. For each of these screens, any
// sentence outside a control that names an action (Park this application, Start application, Tell me when it opens and
// the rest of the list below) must have a control of that name on the same screen.

const mocks = vi.hoisted(() => ({ db: null as any }));
vi.mock("next/link", async () => (await import("./helpers/tour-mocks")).createNextLinkMock());
vi.mock("next/navigation", () => ({ useRouter: () => ({ refresh: vi.fn(), push: vi.fn(), replace: vi.fn() }), redirect: vi.fn(), notFound: vi.fn() }));
vi.mock("next/cache", () => ({ revalidatePath: vi.fn() }));
vi.mock("@/lib/talks", () => ({ currentTalk: async () => ({ id: "t1" }) }));
vi.mock("@/lib/roles", () => ({ currentRole: async () => null }));
vi.mock("@/lib/phase2b-server", () => ({ cohortRows: async () => [] }));
vi.mock("@/lib/supabase/server", () => ({ currentUser: async () => ({ id: "u1" }), supabaseServer: async () => mocks.db.client }));

import EventsPage from "@/app/(app)/find/events/page";
import TargetsPage from "@/app/(app)/find/targets/page";
import ApplicationsPage from "@/app/(app)/find/applications/page";
import { fakeDb } from "./helpers/recs-c-fakedb";

const h = React.createElement;
// The names of the actions a notice might ask for. A new action word goes here.
const ACTIONS = ["Start application", "Save for later", "Tell me when it opens", "Park this application", "Reopen", "Turn reminder emails on", "Remove", "Report outdated"];

const call = (id: string, status: string, over: Record<string, unknown> = {}) => ({ id, name: `TEDx${id}`, city: "Pune", region: null, country_code: "IN", venue: null, lat: null, lng: null, event_type: "standard", event_date: "2099-03-01", theme: null, theme_history: [], application_status: status, application_deadline: status === "open" ? "2099-01-15" : null, deadline_time: null, deadline_timezone: null, deadline_timezone_status: "unknown", status_label: null, local_connection_required: null, pitch_video_required: null, talk_length_target: null, last_verified_at: new Date().toISOString().slice(0, 10), source: "curator", curator_verified: true, expired: false, ...over });
function seed() {
  const db = fakeDb("u1"); mocks.db = db;
  db.rpcResults.has_full_catalogue_access = true; db.rpcResults.has_member_access = true; db.rpcResults.is_spark_free = false;
  return db;
}
const interactive = () => [...document.querySelectorAll("button, a")].map((el) => (el.getAttribute("aria-label") ?? el.textContent ?? "").toLowerCase());
// Every action named in text that is not itself a control.
function namedActions(): string[] {
  const found = new Set<string>();
  for (const el of document.querySelectorAll("p, li, span, div")) {
    if (el.closest("button, a, label, select, h1, h2, h3")) continue;
    const own = [...el.childNodes].filter((n) => n.nodeType === 3).map((n) => n.textContent ?? "").join(" ");
    for (const a of ACTIONS) if (own.toLowerCase().includes(a.toLowerCase())) found.add(a);
  }
  return [...found];
}
function expectEveryNamedActionToExist(screenName: string) {
  const names = namedActions(); const controls = interactive();
  expect(names.length, `${screenName} names no action, so this test checks nothing`).toBeGreaterThan(0);
  for (const a of names) expect(controls.some((c) => c.includes(a.toLowerCase())), `${screenName} says "${a}" but has no control with that name`).toBe(true);
}

beforeEach(() => { vi.stubGlobal("React", React); });
afterEach(() => { cleanup(); vi.unstubAllGlobals(); });

describe("notices that name an action have that action on the screen", () => {
  it("Event Finder: the intro lines and the Not open yet note", async () => {
    const db = seed();
    db.rows("catalogue_events").push(call("a", "open"), call("b", "closed"));
    render(await EventsPage({ searchParams: Promise.resolve({}) }));
    expectEveryNamedActionToExist("the Event Finder");
  });
  it("Saved events: the steps at the top", async () => {
    const db = seed();
    db.rows("target_list").push({ user_id: "u1", event_id: "a", priority: 1, note: null, events: { id: "a", name: "TEDxa", city: "Pune", country_code: "IN", event_date: "2099-03-01", application_status: "open", application_deadline: null, expired: false } });
    render(await TargetsPage());
    expectEveryNamedActionToExist("Saved events");
  });
  it("Applications with five drafts: the notice says to park one, and the list has that button", async () => {
    const db = seed();
    for (let i = 0; i < 5; i++) db.rows("applications").push({ id: `a${i}`, user_id: "u1", talk_id: "t1", event_id: `e${i}`, status: "drafting", applied_at: null, parked_at: null, send_logged_at: null, events: { name: `TEDx${i}`, city: "Pune" }, updated_at: "2026-01-01" });
    db.rpcResults.ready_applications_detail = [{ sent: 0 }];
    render(await ApplicationsPage({ searchParams: Promise.resolve({}) }));
    expect(document.body.textContent).toContain("press Park this application");
    expectEveryNamedActionToExist("Applications");
    expect(screen.getAllByRole("button", { name: /Park this application/ })).toHaveLength(5);
  });
});
