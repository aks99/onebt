// @vitest-environment jsdom
import React from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { act, cleanup, fireEvent, render, screen } from "@testing-library/react";
import { MemberReviews } from "@/components/reviews/MemberReviews";
import { AdminReviews } from "@/components/admin/AdminReviews";

// A39 A1-M10 (a returned review is opened only when the member opens it), A2-L7 (the message sits beside the field and
// the text stays) and A2-L8 (the queue shows a date).

const h = React.createElement;
const flush = () => act(async () => { for (let i = 0; i < 10; i++) await Promise.resolve(); });
const returned = (id: string, opened: string | null = null) => ({ id, kind: "script_review", status: "returned", returned_at: "2027-01-04T10:00:00Z", opened_at: opened, notes: { organizer_eyes: `Eyes of ${id}.`, edits: [], next_step: `Step of ${id}.` } });
type Json = unknown;
function network(list: Json[], extra: (url: string, init?: RequestInit) => Response | undefined = () => undefined) {
  const fetchMock = vi.fn(async (url: string, init?: RequestInit) => extra(url, init) ?? new Response(JSON.stringify({ reviews: list })));
  vi.stubGlobal("fetch", fetchMock);
  return fetchMock;
}
const openedCalls = (f: ReturnType<typeof network>) => f.mock.calls.filter(([u]) => String(u).endsWith("/opened")).map(([u]) => String(u));
beforeEach(() => { vi.stubGlobal("React", React); window.location.hash = ""; });
afterEach(() => { cleanup(); vi.unstubAllGlobals(); document.body.innerHTML = ""; });

describe("A1-M10 returned reviews", () => {
  it("shows several returned reviews folded and marks none of them opened", async () => {
    const f = network([returned("a"), returned("b")]);
    render(h(MemberReviews, { applications: [], scripts: [], canBuy: true }));
    await flush();
    expect(screen.getAllByText("New")).toHaveLength(2);
    expect(screen.queryByText("Eyes of a.")).toBeNull();
    expect(openedCalls(f)).toEqual([]);
  });

  it("marks only the review that is opened, and only once, when its content is on screen (no observer: on opening)", async () => {
    vi.stubGlobal("IntersectionObserver", undefined);
    const f = network([returned("a"), returned("b")]);
    render(h(MemberReviews, { applications: [], scripts: [], canBuy: true }));
    await flush();
    const buttons = screen.getAllByRole("button", { name: /returned/ });
    fireEvent.click(buttons[1]);
    await flush();
    expect(screen.getByText("Eyes of b.")).toBeTruthy();
    expect(openedCalls(f)).toEqual(["/api/reviews/b/opened"]);
    fireEvent.click(buttons[1]); fireEvent.click(buttons[1]);
    await flush();
    expect(openedCalls(f)).toEqual(["/api/reviews/b/opened"]);
    expect(screen.getAllByText("New")).toHaveLength(1);
  });

  it("waits for the content to be on screen when the browser can tell", async () => {
    let seen: ((e: { isIntersecting: boolean }[]) => void) | null = null;
    vi.stubGlobal("IntersectionObserver", class { constructor(cb: (e: { isIntersecting: boolean }[]) => void) { seen = cb; } observe() {} disconnect() {} });
    const f = network([returned("a")]);
    render(h(MemberReviews, { applications: [], scripts: [], canBuy: true }));
    await flush();
    expect(screen.getByText("Eyes of a.")).toBeTruthy();   // a single returned review starts open
    expect(openedCalls(f)).toEqual([]);
    act(() => { seen!([{ isIntersecting: true }]); });
    await flush();
    expect(openedCalls(f)).toEqual(["/api/reviews/a/opened"]);
  });

  it("starts the review open that the email or Today link names", async () => {
    window.location.hash = "#review-b";
    network([returned("a"), returned("b")]);
    render(h(MemberReviews, { applications: [], scripts: [], canBuy: true }));
    await flush();
    expect(screen.getByText("Eyes of b.")).toBeTruthy();
    expect(screen.queryByText("Eyes of a.")).toBeNull();
  });

  it("a review that was opened before is not marked again", async () => {
    vi.stubGlobal("IntersectionObserver", undefined);
    const f = network([returned("a", "2027-01-05T00:00:00Z")]);
    render(h(MemberReviews, { applications: [], scripts: [], canBuy: true }));
    await flush();
    expect(openedCalls(f)).toEqual([]);
    expect(screen.queryByText("New")).toBeNull();
  });
});

describe("A2-L7 member form", () => {
  const purchased = { id: "p1", kind: "script_review", status: "purchased", opened_at: null };
  it("shows the field's message beside it, keeps the text and sends nothing when the text is too long", async () => {
    const f = network([purchased]);
    render(h(MemberReviews, { applications: [], scripts: [], canBuy: true }));
    await flush();
    const box = screen.getByLabelText(/^Script text/) as HTMLTextAreaElement;
    fireEvent.change(box, { target: { value: "w".repeat(40001) } });
    expect(screen.getByText(/40,001 of 40,000 characters/)).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: "Submit for review" }));
    await flush();
    expect(screen.getByText(/The limit is 40,000/)).toBeTruthy();
    expect(box.value).toHaveLength(40001);
    expect(f.mock.calls.some(([u]) => String(u).endsWith("/submit"))).toBe(false);
  });
  it("shows the server's TOO_LONG message beside the notes field", async () => {
    const f = network([purchased], (u) => (u.endsWith("/submit") ? new Response(JSON.stringify({ error: "TOO_LONG", field: "submission_notes", limit: 4000, message: "Notes are too long. Cut them." }), { status: 400 }) : undefined));
    render(h(MemberReviews, { applications: [], scripts: [], canBuy: true }));
    await flush();
    fireEvent.change(screen.getByLabelText(/^Script text/), { target: { value: "Some words." } });
    fireEvent.change(screen.getByLabelText(/^Notes for the coach/), { target: { value: "My notes" } });
    fireEvent.click(screen.getByRole("button", { name: "Submit for review" }));
    await flush();
    expect(f.mock.calls.some(([u]) => String(u).endsWith("/submit"))).toBe(true);
    expect(screen.getByText("Notes are too long. Cut them.")).toBeTruthy();
    expect((screen.getByLabelText(/^Notes for the coach/) as HTMLTextAreaElement).value).toBe("My notes");
  });
});

describe("A2-L7 and A2-L8 coach queue", () => {
  const inProgress = { id: "c1", kind: "script_review", status: "in_progress", member_email: "m@example.com", due_at: "2027-01-04T00:00:00+00:00", submission_text: "Text" };
  it("shows the due date without a time", async () => {
    network([inProgress]);
    render(h(AdminReviews));
    await flush();
    expect(screen.getByText(/due Mon, Jan 4, end of day UTC/)).toBeTruthy();
    expect(document.body.textContent).not.toMatch(/00:00/);
  });
  it("shows a too-long next step beside its field and keeps the text", async () => {
    network([inProgress]);
    render(h(AdminReviews));
    await flush();
    fireEvent.change(screen.getByLabelText(/^Organizer-eyes paragraph/), { target: { value: "Good." } });
    const next = screen.getByLabelText(/^One next step/) as HTMLInputElement;
    fireEvent.change(next, { target: { value: "s".repeat(1001) } });
    fireEvent.click(screen.getByRole("button", { name: "Send review to member" }));
    await flush();
    expect(screen.getByText(/The limit is 1,000/)).toBeTruthy();
    expect(next.value).toHaveLength(1001);
  });
});
