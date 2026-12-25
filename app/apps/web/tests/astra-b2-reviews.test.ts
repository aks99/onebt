import { createElement, Fragment } from "react";
import { beforeEach, describe, expect, it, vi } from "vitest";
import BillingPage from "@/app/(app)/admin/billing/page";
import { POST as fulfillReview } from "@/app/api/admin/reviews/[reviewId]/fulfill/route";
import { POST as submitReview } from "@/app/api/reviews/[reviewId]/submit/route";
import { NOTICE_RULES, noticeCopy } from "@/lib/email/notify";
import { addonPurchasedEmail, foundingSeatUnavailableEmail, reviewSubmittedEmail } from "@/lib/email/templates";
import { when } from "@/components/admin/ui";
import { PRICING } from "@/lib/product";
import { businessDaysFrom } from "@/lib/reviews/sla";

// ASTRA audit 1, Batch 2 (reviews and admin billing): ASTRA-27 refund and dispute reporting, ASTRA-29 the
// delivery promise, ASTRA-30 the fulfilment audit trail.

// react-dom has no type declarations in this workspace, and this one function is all that is used.
const reactDomServer = "react-dom/server";
const { renderToStaticMarkup } = (await import(/* @vite-ignore */ reactDomServer)) as { renderToStaticMarkup(node: unknown): string };

const mocks = vi.hoisted(() => ({
  from: vi.fn(), rpc: vi.fn(), adminFrom: vi.fn(), adminRpc: vi.fn(), notify: vi.fn(), reportError: vi.fn(),
  role: { current: "admin" as string | null }, user: { current: { id: "11111111-1111-4111-8111-111111111111" } as { id: string } | null },
}));
vi.mock("@/lib/supabase/server", () => ({
  currentUser: async () => mocks.user.current,
  supabaseServer: async () => ({ from: mocks.from, rpc: mocks.rpc }),
}));
vi.mock("@/lib/supabase/admin", () => ({ supabaseAdmin: () => ({ from: mocks.adminFrom, rpc: mocks.adminRpc }) }));
vi.mock("@/lib/roles", () => ({ currentRole: async () => (mocks.role.current ? { role: mocks.role.current } : null) }));
vi.mock("@/lib/errors/report", () => ({ reportError: mocks.reportError }));
vi.mock("@/lib/email/notify", async (load) => ({ ...await load<typeof import("@/lib/email/notify")>(), notifyMember: mocks.notify }));

type DbError = { message: string; code?: string } | null;
function query(data: unknown = null, error: DbError = null) {
  const result = { data, error };
  const q: Record<string, any> = { then: (resolve: (value: typeof result) => unknown) => Promise.resolve(result).then(resolve) };
  for (const m of ["select", "eq", "update", "insert", "order", "limit"]) q[m] = vi.fn(() => q);
  q.maybeSingle = vi.fn(async () => result);
  return q;
}
const site = "https://onebigtalk.com";
const reviewId = "12345678-abcd-4000-8000-123456789012";
const json = (body: unknown) => new Request("https://example.com", { method: "POST", body: JSON.stringify(body) });
const params = { params: Promise.resolve({ reviewId }) };

beforeEach(() => {
  vi.resetAllMocks();
  mocks.role.current = "admin"; mocks.user.current = { id: "11111111-1111-4111-8111-111111111111" };
  mocks.notify.mockResolvedValue({ sent: true });
  vi.stubGlobal("React", { createElement, Fragment });   // the test transform compiles JSX to React.createElement
});

describe("ASTRA-30: returning a review and writing its audit entry are one step", () => {
  const payload = { organizer_eyes: "Clear idea, late hook.", edits: [{ location: "Opening", before: "So,", after: "In 2019", reason: "Start in the scene" }], next_step: "Move the hook up." };
  const returned = { id: reviewId, status: "returned", notes: payload };

  it("sends the whole outcome to fulfill_review, and writes nothing itself", async () => {
    mocks.adminRpc.mockResolvedValue({ data: { review: returned, already: false }, error: null });
    const res = await fulfillReview(json(payload), params);
    expect(res.status).toBe(200); expect(await res.json()).toEqual({ ok: true, emailed: false, review: returned, already: false });
    expect(mocks.adminRpc).toHaveBeenCalledExactlyOnceWith("fulfill_review", { p_review: reviewId, p_reviewer: "11111111-1111-4111-8111-111111111111", p_notes: payload, p_rubric: null });
    expect(mocks.adminFrom).not.toHaveBeenCalled();   // no separate update, no separate audit insert
  });

  it("passes the rubric through when there is one", async () => {
    mocks.adminRpc.mockResolvedValue({ data: { review: returned, already: false }, error: null });
    await fulfillReview(json({ ...payload, rubric: { clarity: 4 } }), params);
    expect(mocks.adminRpc.mock.calls[0][1]).toMatchObject({ p_rubric: { clarity: 4 } });
  });

  it("answers 200 when the same review is sent again, so a missing audit entry can be repaired", async () => {
    mocks.adminRpc.mockResolvedValue({ data: { review: returned, already: true }, error: null });
    const res = await fulfillReview(json(payload), params);
    expect(res.status).toBe(200); expect(await res.json()).toEqual({ ok: true, emailed: false, review: returned, already: true });
  });

  it("answers 500 when the database fails, and says the member was sent nothing", async () => {
    const error = { message: "could not serialize access", code: "40001" };
    mocks.adminRpc.mockResolvedValue({ data: null, error });
    const res = await fulfillReview(json(payload), params);
    expect(res.status).toBe(500);
    expect(await res.json()).toEqual({ error: "UPDATE_FAILED", message: "The review was not saved. Nothing was sent to the member. Please try again." });
    expect(mocks.reportError).toHaveBeenCalledWith(error, "review_fulfill", { code: "40001" });
    expect(mocks.adminFrom).not.toHaveBeenCalled();   // no second write that could leave half an outcome
  });

  it.each([
    ["NOT_FOUND", 404], ["NOT_IN_PROGRESS", 409], ["ALREADY_RETURNED_DIFFERENT", 409],
  ])("maps %s to %i", async (code, status) => {
    mocks.adminRpc.mockResolvedValue({ data: null, error: { message: code, code: "23514" } });
    const res = await fulfillReview(json(payload), params);
    expect(res.status).toBe(status); expect((await res.json()).error).toBe(code);
    expect(mocks.reportError).not.toHaveBeenCalled();
  });

  it("tells the admin a different review was already returned, and that nothing changed", async () => {
    mocks.adminRpc.mockResolvedValue({ data: null, error: { message: "ALREADY_RETURNED_DIFFERENT" } });
    expect((await (await fulfillReview(json(payload), params)).json()).message).toContain("already returned with different notes");
  });

  it("still refuses anyone but an admin, and an invalid payload, before the database is called", async () => {
    mocks.role.current = "curator";
    expect((await fulfillReview(json(payload), params)).status).toBe(403);
    mocks.role.current = "admin";
    expect((await fulfillReview(json({ ...payload, next_step: "" }), params)).status).toBe(400);
    expect((await fulfillReview(json(payload), { params: Promise.resolve({ reviewId: "nope" }) })).status).toBe(400);
    mocks.user.current = null;
    expect((await fulfillReview(json(payload), params)).status).toBe(401);
    expect(mocks.adminRpc).not.toHaveBeenCalled();
  });
});

describe("ASTRA-29: the review is promised from the day of submission", () => {
  it("the purchase email names no date and says the days run from submitting", () => {
    for (const kind of ["application_review", "script_review"] as const) {
      const m = addonPurchasedEmail(site, { kind });
      expect(m.text).toContain(`within ${PRICING.addons.slaBusinessDays} business days of submitting`);
      expect(`${m.subject}\n${m.text}`).not.toMatch(/\b\d{1,2} (January|February|March|April|May|June|July|August|September|October|November|December) \d{4}\b/);
      expect(m.text).not.toMatch(/reach you by/);
      expect(m.text).toContain(`${site}/reviews`);
    }
    // Whatever the caller passes, the purchase notice carries no date to print.
    const copy = noticeCopy({ kind: "addon_purchased", addon: "script_review", dueOn: "2026-11-23" } as any, site);
    expect(copy.text).not.toContain("2026"); expect(copy.text).not.toContain("November");
  });

  it("the submission email carries the date, counted from submission", () => {
    const m = reviewSubmittedEmail(site, { kind: "script_review", dueOn: "2026-12-30" });
    expect(m.subject).toBe("We have what you sent for your script review");
    expect(m.text).toContain("by December 30, 2026"); expect(m.text).toContain(`${PRICING.addons.slaBusinessDays} business days from the day you submitted it`);
    expect(noticeCopy({ kind: "review_submitted", addon: "application_review", dueOn: "2026-12-30" }, site).text).toContain("December 30, 2026");
    expect(NOTICE_RULES.review_submitted).toEqual({});   // every submission gets its own
  });

  it("the submit route emails the date it has just stored, not one from the purchase", async () => {
    const before = new Date();
    const stored = { id: reviewId, kind: "application_review", status: "in_progress", due_at: businessDaysFrom(before, 5) };
    const update = query(stored);
    mocks.from.mockReturnValue(query({ status: "purchased", application_id: null, script_version_id: null }));
    mocks.adminFrom.mockReturnValue(update);
    const res = await submitReview(json({ submission_text: "My application, pasted." }), params);
    expect(res.status).toBe(200);
    const written = update.update.mock.calls[0][0];
    expect(written).toMatchObject({ status: "in_progress", due_at: stored.due_at });
    expect(written.due_at).toBe(businessDaysFrom(new Date(written.submitted_at), PRICING.addons.slaBusinessDays));   // five business days from now
    expect(mocks.notify).toHaveBeenCalledExactlyOnceWith(expect.anything(), "11111111-1111-4111-8111-111111111111", { kind: "review_submitted", addon: "application_review", dueOn: stored.due_at });
  });

  it("a purchase made on Monday and submitted on Friday is promised from the Friday", async () => {
    vi.useFakeTimers({ now: new Date("2026-12-11T15:00:00Z") });   // a Friday; the purchase on Monday 7 December had due_at 14 December
    try {
      const update = query(null);
      update.maybeSingle.mockImplementation(async () => ({ data: { id: reviewId, kind: "script_review", status: "in_progress", ...update.update.mock.calls[0][0] }, error: null }));
      mocks.from.mockReturnValue(query({ status: "purchased", application_id: null, script_version_id: null }));
      mocks.adminFrom.mockReturnValue(update);
      expect((await submitReview(json({ submission_text: "The script." }), params)).status).toBe(200);
      expect(mocks.notify.mock.calls[0][2]).toEqual({ kind: "review_submitted", addon: "script_review", dueOn: "2026-12-18" });
    } finally { vi.useRealTimers(); }
  });

  it("a mail problem does not fail the submission, and a refused submission sends nothing", async () => {
    const stored = { id: reviewId, kind: "script_review", status: "in_progress", due_at: "2026-12-30" };
    mocks.from.mockReturnValue(query({ status: "purchased", application_id: null, script_version_id: null }));
    mocks.adminFrom.mockReturnValue(query(stored));
    mocks.notify.mockRejectedValue(new Error("mail provider down"));
    const ok = await submitReview(json({ submission_text: "The script." }), params);
    expect(ok.status).toBe(200); expect(await ok.json()).toEqual({ ok: true, review: stored });

    mocks.notify.mockClear();
    mocks.adminFrom.mockReturnValue(query(null));   // lost the race: already submitted
    expect((await submitReview(json({ submission_text: "The script." }), params)).status).toBe(409);
    mocks.from.mockReturnValue(query({ status: "in_progress" }));
    expect((await submitReview(json({ submission_text: "The script." }), params)).status).toBe(409);
    expect(mocks.notify).not.toHaveBeenCalled();
  });
});

describe("ASTRA-4: the email for a founding payment that arrived too late", () => {
  it("says the payment was refunded, why, and that the regular plan is open", () => {
    const m = foundingSeatUnavailableEmail(site);
    expect(m.subject).toBe("Your founding seat payment has been refunded");
    expect(m.text).toContain("refunded the payment in full"); expect(m.text).toContain(`last of the ${PRICING.founding.seats} founding seats`);
    expect(m.text).toContain(`$${PRICING.regular.monthly} a month`); expect(m.text).toContain(`${site}/pricing`);
    expect(noticeCopy({ kind: "founding_seat_unavailable" }, site)).toEqual(m);
    expect(NOTICE_RULES.founding_seat_unavailable).toEqual({ onceWithinDays: 1 });   // a webhook retry does not send it twice
  });
});

describe("ASTRA-27: the admin billing page", () => {
  const billing = {
    founding_seats_remaining: 4,
    revenue_this_month_cents: 9700, tax_this_month_cents: 700, refunds_this_month_cents: 1700, disputes_this_month_cents: 49700,
    subscriptions: [],
    addons: [
      { id: "ad_1", email: "waiting@example.com", kind: "script_review", amount_cents: 49700, purchased_at: "2026-12-07T10:00:00Z", review_status: "purchased", due_at: "2026-12-14", refunded_at: null },
      { id: "ad_2", email: "reading@example.com", kind: "application_review", amount_cents: 49700, purchased_at: "2026-12-07T10:00:00Z", review_status: "in_progress", due_at: "2026-12-18", refunded_at: null },
    ],
    invoices: [
      { id: "in_disputed", email: "lost@example.com", amount_paid_cents: 49700, tax_cents: 0, refunded_cents: 0, disputed_cents: 49700, status: "disputed", paid_at: "2026-12-02T10:00:00Z", url: null },
      { id: "in_refunded", email: "back@example.com", amount_paid_cents: 1700, tax_cents: 100, refunded_cents: 1700, disputed_cents: 0, status: "refunded", paid_at: "2026-11-20T10:00:00Z", url: "https://invoice.example/in_refunded" },
      { id: "in_paid", email: "paid@example.com", amount_paid_cents: 9700, tax_cents: 700, refunded_cents: 0, disputed_cents: 0, status: "paid", paid_at: "2026-12-03T10:00:00Z", url: null },
    ],
    overlapping_subscriptions: [] as unknown[],
  };
  const render = async (data: unknown) => {
    mocks.rpc.mockResolvedValue({ data, error: null });
    const html = renderToStaticMarkup(await BillingPage());
    expect(mocks.rpc).toHaveBeenCalledExactlyOnceWith("admin_billing");
    return html;
  };
  // The cells of one table row, by the member's email in its first cell.
  const row = (html: string, email: string) => {
    const tr = html.split("<tr").find((r) => r.includes(`>${email}</td>`))!;
    return [...tr.matchAll(/<td[^>]*>(.*?)<\/td>/g)].map((m) => m[1].replace(/<[^>]+>/g, ""));
  };
  const stat = (html: string, label: string) => {
    const at = html.indexOf(`>${label}</span>`);
    expect(at, label).toBeGreaterThan(-1);
    return [...html.slice(html.lastIndexOf("<span", at)).matchAll(/<span[^>]*>(.*?)<\/span>/g)].slice(0, 3).map((m) => m[1]);
  };

  it("shows disputes as their own stat and their own invoice column", async () => {
    const html = await render(billing);
    expect(stat(html, "Disputes this month").slice(0, 2)).toEqual(["Disputes this month", "$497.00"]);
    expect(stat(html, "Refunds this month").slice(0, 2)).toEqual(["Refunds this month", "$17.00"]);
    expect(stat(html, "Revenue this month")).toEqual(["Revenue this month", "$97.00", "paid invoices less refunds and lost disputes"]);
    expect(html).toContain(">Disputed</th>");
    const head = [...html.slice(html.indexOf('aria-label="Invoices"')).matchAll(/<th\s[^>]*>(.*?)<\/th>/g)].map((m) => m[1]);
    expect(head).toEqual(["Member", "Paid", "Tax", "Refunded", "Disputed", "Status", "Paid on", "Stripe"]);
    // A fully lost dispute: nothing refunded, the whole payment disputed, and a status that says so.
    expect(row(html, "lost@example.com")).toEqual(["lost@example.com", "$497.00", "$0.00", "$0.00", "$497.00", "disputed", when("2026-12-02T10:00:00Z"), ""]);
    expect(row(html, "back@example.com").slice(3, 6)).toEqual(["$17.00", "$0.00", "refunded"]);
    expect(row(html, "paid@example.com").slice(3, 6)).toEqual(["$0.00", "$0.00", "paid"]);
  });

  it("shows no due date for a review that has not been submitted", async () => {
    const html = await render(billing);
    expect(row(html, "waiting@example.com")[5]).toBe("after submission");
    expect(row(html, "reading@example.com")[5]).toBe(when("2026-12-18"));   // submitted: its date, as the page formats dates
  });

  it("raises an alert when a member is charged for more than one subscription, and none otherwise", async () => {
    expect(await render(billing)).not.toContain('role="alert"');
    mocks.rpc.mockClear();
    const html = await render({ ...billing, overlapping_subscriptions: [{ user_id: "u2", email: "twice@example.com", subscriptions: ["sub_x", "sub_y"] }] });
    const alert = html.slice(html.indexOf('role="alert"'), html.indexOf("Founding seats left"));
    expect(alert).toContain("One member is being charged for more than one subscription.");
    expect(alert).toContain("twice@example.com: sub_x, sub_y");
  });

  it("renders with an older database answer that has none of the new fields", async () => {
    const { disputes_this_month_cents: _d, overlapping_subscriptions: _o, ...older } = billing;
    const html = await render({ ...older, invoices: billing.invoices.map(({ disputed_cents: _c, ...i }) => i) });
    expect(stat(html, "Disputes this month")[1]).toBe("$0.00");
    expect(row(html, "paid@example.com")[4]).toBe("$0.00");
    expect(html).not.toContain('role="alert"'); expect(html).not.toContain("NaN"); expect(html).not.toContain("undefined");
  });
});
