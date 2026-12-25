// @vitest-environment jsdom
import React from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { act, cleanup, fireEvent, render, screen } from "@testing-library/react";

// Reviews: what the coach sees when the member's email is late or never went out, what survives an error, and the page
// a $497 buyer returns to.

const mocks = vi.hoisted(() => ({
  user: { id: "u1" } as { id: string } | null, talk: null as unknown, reviews: [] as any[], paid: true,
  role: "admin" as string, adminReviews: [] as any[], logged: [] as string[], logError: null as unknown,
}));
vi.mock("next/navigation", () => ({ redirect: (to: string) => { throw new Error(`REDIRECT ${to}`); }, useRouter: () => ({ refresh: vi.fn() }) }));
vi.mock("@/lib/talks", () => ({ currentTalk: async () => mocks.talk }));
vi.mock("@/lib/roles", () => ({ currentRole: async () => ({ role: mocks.role }) }));
vi.mock("@/lib/errors/report", () => ({ reportError: vi.fn() }));
vi.mock("@/lib/supabase/server", () => ({
  currentUser: async () => mocks.user,
  supabaseServer: async () => ({
    rpc: async () => ({ data: mocks.paid, error: null }),
    from: (table: string) => { const b: any = { select: () => b, eq: () => b, order: () => b, limit: () => b, then: (r: any) => Promise.resolve({ data: table === "reviews" ? mocks.reviews : [], error: null }).then(r) }; return b; },
  }),
}));
vi.mock("@/lib/supabase/admin", () => ({
  supabaseAdmin: () => ({
    from: (table: string) => {
      const b: any = { select: () => b, eq: () => b, gt: () => b, in: () => b, then: (r: any) => Promise.resolve(table === "reviews" ? { data: mocks.adminReviews, error: null } : { data: mocks.logged.map((id) => ({ subject_id: id })), error: mocks.logError }).then(r) };
      return b;
    },
  }),
}));

import ReviewsPage from "@/app/(app)/reviews/page";
import { GET as noticesGet } from "@/app/api/admin/reviews/notices/route";
import { AdminReviews } from "@/components/admin/AdminReviews";
import { boughtNotice, noticeState } from "@/lib/reviews-ui";

const h = React.createElement;
const flush = () => act(async () => { for (let i = 0; i < 12; i++) await Promise.resolve(); });
beforeEach(() => { vi.stubGlobal("React", React); mocks.user = { id: "u1" }; mocks.talk = null; mocks.reviews = []; mocks.paid = true; mocks.role = "admin"; mocks.adminReviews = []; mocks.logged = []; mocks.logError = null; vi.stubGlobal("fetch", vi.fn(async () => new Response(JSON.stringify({ reviews: [] })))); });
afterEach(() => { cleanup(); vi.unstubAllGlobals(); });

const NOW = new Date("2026-12-25T12:00:00Z");

describe("the page a review buyer returns to", () => {
  it("says the review is paid for once the review exists", async () => {
    mocks.reviews = [{ kind: "script_review", created_at: "2026-12-25T11:59:00Z" }];
    render(await ReviewsPage({ searchParams: Promise.resolve({ bought: "script_review", session_id: "cs_1" }) })); await flush();
    expect(screen.getByText("Your review is paid for. Send your material below.")).toBeTruthy();
    expect(screen.queryByText(/this can take a minute/)).toBeNull();
  });

  it("when the payment confirmation has not arrived, says so calmly and offers a refresh that keeps the session", async () => {
    render(await ReviewsPage({ searchParams: Promise.resolve({ bought: "application_review", session_id: "cs_1" }) })); await flush();
    expect(screen.getByRole("status").textContent).toContain("this can take a minute");
    expect(screen.getByRole("link", { name: "Refresh this page" }).getAttribute("href")).toBe("/reviews?bought=application_review&session_id=cs_1");
    expect(screen.queryByText("Your review is paid for. Send your material below.")).toBeNull();
  });

  it("an older review of the same kind is not taken for the one just bought", () => {
    expect(boughtNotice("script_review", [{ kind: "script_review", created_at: "2026-11-01T10:00:00Z" }], NOW)).toEqual({ state: "waiting", kind: "script_review" });
    expect(boughtNotice("script_review", [{ kind: "application_review", created_at: "2026-12-25T11:00:00Z" }], NOW)).toEqual({ state: "waiting", kind: "script_review" });
    expect(boughtNotice("script_review", [{ kind: "script_review", created_at: "2026-12-25T11:00:00Z" }], NOW)).toEqual({ state: "paid", kind: "script_review" });
  });

  it("shows nothing for a visit without a purchase, or with a made-up value", async () => {
    expect(boughtNotice(undefined, [], NOW)).toBeNull();
    expect(boughtNotice("<script>", [], NOW)).toBeNull();
    render(await ReviewsPage({ searchParams: Promise.resolve({ bought: "nonsense" }) })); await flush();
    expect(screen.queryByText(/paid for/)).toBeNull();
    expect(screen.queryByText(/this can take a minute/)).toBeNull();
  });

  it("a signed-out visitor is sent to log in", async () => {
    mocks.user = null;
    await expect(ReviewsPage({ searchParams: Promise.resolve({ bought: "script_review" }) })).rejects.toThrow("REDIRECT /login?next=/reviews");
  });
});

describe("the email that tells a member a review is ready", () => {
  it("is sent, read, pending, or no longer retried", () => {
    const row = { returned_at: "2026-12-20T10:00:00Z", opened_at: null };
    expect(noticeState(row, true, NOW)).toBe("sent");
    expect(noticeState({ ...row, opened_at: "2026-12-21T10:00:00Z" }, false, NOW)).toBe("read");
    expect(noticeState(row, false, NOW)).toBe("pending");
    expect(noticeState({ ...row, returned_at: "2026-12-01T10:00:00Z" }, false, NOW)).toBe("failed");
    expect(noticeState({ returned_at: null }, false, NOW)).toBe("pending");
  });

  it("the notices route reads the log with the service role and only for admins", async () => {
    mocks.adminReviews = [{ id: "r1", returned_at: new Date().toISOString(), opened_at: null }, { id: "r2", returned_at: new Date(Date.now() - 20 * 86400000).toISOString(), opened_at: null }, { id: "r3", returned_at: new Date(Date.now() - 20 * 86400000).toISOString(), opened_at: null }];
    mocks.logged = ["r3"];
    expect(await (await noticesGet()).json()).toEqual({ notices: { r1: "pending", r2: "failed", r3: "sent" } });
    mocks.role = "member";
    expect((await noticesGet()).status).toBe(403);
  });

  it("a log that cannot be read says nothing is known, never that the email failed", async () => {
    mocks.adminReviews = [{ id: "r2", returned_at: new Date(Date.now() - 20 * 86400000).toISOString(), opened_at: null }];
    mocks.logError = { message: "down" };
    const res = await noticesGet();
    expect(res.status).toBe(500);
  });
});

const inProgress = { id: "11111111-1111-4111-8111-111111111111", kind: "script_review", status: "in_progress", due_at: "2027-01-08", submission_text: "My script", member_email: "m@example.org" };
const returned = { id: "22222222-2222-4222-8222-222222222222", kind: "application_review", status: "returned", due_at: "2027-01-02", returned_at: "2026-12-24T10:00:00Z", opened_at: null, notes: { organizer_eyes: "Clear.", edits: [], next_step: "Send it." }, member_email: "m@example.org" };

function adminNetwork(list: any[], notices: Record<string, string> | null, fulfill: () => Response) {
  const f = vi.fn(async (url: string, init?: RequestInit) => {
    if (String(url).endsWith("/fulfill")) return fulfill();
    if (String(url).endsWith("/notices")) return notices ? new Response(JSON.stringify({ notices })) : new Response("{}", { status: 500 });
    return new Response(JSON.stringify({ reviews: list }));
  });
  vi.stubGlobal("fetch", f); return f;
}
const fillAndSend = async () => {
  fireEvent.change(screen.getByLabelText("Organizer-eyes paragraph"), { target: { value: "A careful paragraph." } });
  fireEvent.change(screen.getByLabelText("One next step"), { target: { value: "Send it on Friday." } });
  fireEvent.click(screen.getByRole("button", { name: "Send review to member" })); await flush();
};

describe("the coach's screen", () => {
  it("shows a returned review's email state, and a boxed warning when it is no longer retried", async () => {
    adminNetwork([returned], { [returned.id]: "failed" }, () => new Response("{}"));
    render(h(AdminReviews)); await flush();
    fireEvent.click(screen.getByText(/Returned \(1\)/)); await flush();
    const alert = screen.getByRole("alert");
    expect(alert.textContent).toContain("never went out, and it is no longer retried");
    expect(alert.textContent).toContain("!");
  });

  it("a pending email is calm, a sent one is plain, and an unreadable state says nothing", async () => {
    adminNetwork([returned], { [returned.id]: "pending" }, () => new Response("{}"));
    const first = render(h(AdminReviews)); await flush();
    fireEvent.click(screen.getByText(/Returned \(1\)/)); await flush();
    expect(screen.getByText(/has not gone out yet. The daily run tries again/)).toBeTruthy();
    first.unmount();
    adminNetwork([returned], null, () => new Response("{}"));
    render(h(AdminReviews)); await flush();
    fireEvent.click(screen.getByText(/Returned \(1\)/)); await flush();
    expect(screen.queryByText(/email/i)).toBeNull();
  });

  it("when the review saved but the email did not go out, the coach is told the review is done", async () => {
    adminNetwork([inProgress], {}, () => new Response(JSON.stringify({ ok: true, emailed: false })));
    render(h(AdminReviews)); await flush();
    await fillAndSend();
    expect(screen.getByText(/The review was saved and is now with the member. The email telling them it is ready has not gone out yet/)).toBeTruthy();
  });

  it("when the email went out, the coach is told that", async () => {
    adminNetwork([inProgress], {}, () => new Response(JSON.stringify({ ok: true, emailed: true })));
    render(h(AdminReviews)); await flush();
    await fillAndSend();
    expect(screen.getByText("The review was saved and the member was emailed.")).toBeTruthy();
  });

  it("a failed save keeps everything the coach wrote and says nothing was sent", async () => {
    adminNetwork([inProgress], {}, () => new Response(JSON.stringify({ error: "UPDATE_FAILED", message: "The review was not saved. Nothing was sent to the member. Please try again." }), { status: 500 }));
    render(h(AdminReviews)); await flush();
    await fillAndSend();
    expect(screen.getByRole("alert").textContent).toContain("The review was not saved. Nothing was sent to the member.");
    expect((screen.getByLabelText("Organizer-eyes paragraph") as HTMLTextAreaElement).value).toBe("A careful paragraph.");
    expect((screen.getByLabelText("One next step") as HTMLInputElement).value).toBe("Send it on Friday.");
  });

  it("an invalid review (no next step) is refused before anything is sent, with the text kept", async () => {
    const f = adminNetwork([inProgress], {}, () => new Response("{}"));
    render(h(AdminReviews)); await flush();
    fireEvent.change(screen.getByLabelText("Organizer-eyes paragraph"), { target: { value: "Only this." } });
    fireEvent.click(screen.getByRole("button", { name: "Send review to member" })); await flush();
    expect(f.mock.calls.some(([u]) => String(u).endsWith("/fulfill"))).toBe(false);
    expect(screen.getByRole("alert").textContent).toContain("!");
    expect((screen.getByLabelText("Organizer-eyes paragraph") as HTMLTextAreaElement).value).toBe("Only this.");
  });
});
