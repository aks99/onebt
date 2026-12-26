import { describe, it, expect } from "vitest";
import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { addonPurchasedEmail, foundingSeatUnavailableEmail, paymentFailedEmail, planEndedEmail, planPurchasedEmail, reviewSubmittedEmail, trialEndingEmail, welcomeEmail } from "@/lib/email/templates";
import { NOTICE_RULES, noticeCopy, notifyMember, type Notice } from "@/lib/email/notify";
import { safePath, safeProps } from "@/lib/analytics/events";
import { scrub } from "@/lib/errors/report";
import { handleStripeEvent, businessDaysFrom, type BillingDeps, type StripeEventLike } from "@/lib/billing/webhook";
import { PRICING, THE_PROMISE } from "@/lib/product";
import { hideEventDeadlines } from "@/lib/catalogue/deadlines";

// Build step 15: the onboarding and payment emails, the analytics and error-report filters.

// The banned phrases come from the copy lint itself, so the emails and the lint can never disagree.
const lintSource = readFileSync(join(dirname(fileURLToPath(import.meta.url)), "../../../tools/copy-lint/check.mjs"), "utf8");
const BANNED: string[] = JSON.parse(lintSource.match(/const banned = (\[[^\]]*\]);/)![1]);

const site = "https://onebigtalk.com";
const step15Migration = readFileSync(join(dirname(fileURLToPath(import.meta.url)), "../../../packages/db/supabase/migrations/0019_step15_limits_and_idempotency.sql"), "utf8");
const all = [
  welcomeEmail(site, "2026-11-19T10:00:00Z"), welcomeEmail(site, null),
  trialEndingEmail(site, "2026-11-19T10:00:00Z", 12), trialEndingEmail(site, "2026-11-19T10:00:00Z", 0),
  planPurchasedEmail(site, { founding: true, period: "six_month", periodEnd: "2027-05-16T00:00:00Z" }),
  planPurchasedEmail(site, { founding: false, period: "monthly", periodEnd: "2026-12-16T00:00:00Z" }),
  paymentFailedEmail(site),
  planEndedEmail(site, { wasFounding: true, keepsFoundingPrice: true }), planEndedEmail(site, { wasFounding: true, keepsFoundingPrice: false }), planEndedEmail(site, { wasFounding: false, keepsFoundingPrice: false }),
  addonPurchasedEmail(site, { kind: "application_review" }), addonPurchasedEmail(site, { kind: "script_review" }),
  reviewSubmittedEmail(site, { kind: "application_review", dueOn: "2026-11-23" }), reviewSubmittedEmail(site, { kind: "script_review", dueOn: "2026-11-23" }),
  foundingSeatUnavailableEmail(site),
];

describe("onboarding and payment emails", () => {
  it("follow the house style: no long dashes, no exclamation marks, none of the lint's banned phrases", () => {
    expect(BANNED.length).toBeGreaterThan(8);
    for (const m of all) {
      const t = `${m.subject}\n${m.text}`;
      expect(t).not.toMatch(new RegExp(`[${String.fromCharCode(0x2014)}${String.fromCharCode(33)}]`));
      for (const banned of [...BANNED, "undefined", "NaN"]) expect(t.toLowerCase(), banned).not.toContain(banned.toLowerCase());
      expect(m.subject.length).toBeLessThanOrEqual(70);
    }
  });
  it("welcome says the trial facts and the two honest lines", () => {
    const m = welcomeEmail(site, "2026-11-19T10:00:00Z");
    expect(m.text).toContain(`${PRICING.trial.days} days`); expect(m.text).toContain("one idea and three events"); expect(m.text).toContain("November 19, 2026");
    expect(m.text).toContain("nothing is ever recorded"); expect(m.text).toContain("nobody can promise you a stage"); expect(m.text).toContain(`${site}/onboarding`);
  });
  it("trial ending states the real seat count, or the regular price once the seats are gone", () => {
    const open = trialEndingEmail(site, "2026-11-19T10:00:00Z", 12).text;
    expect(open).toContain("$17 a month, $77 for six months or $147 for twelve months"); expect(open).toContain("12 of the 30 founding seats are open today"); expect(open).toContain("Nothing is lost");
    const gone = trialEndingEmail(site, "2026-11-19T10:00:00Z", 0).text;
    expect(gone).toContain("$97 a month"); expect(gone).not.toContain("founding seats are open");
  });
  it("plan purchased names the price paid, the period end, the refund window and the one promise", () => {
    const f = planPurchasedEmail(site, { founding: true, period: "six_month", periodEnd: "2027-05-16T00:00:00Z" });
    expect(f.subject).toContain("Founding Member"); expect(f.text).toContain("$77 for six months"); expect(f.text).toContain("May 16, 2027"); expect(f.text).toContain("within 30 days"); expect(f.text).toContain(THE_PROMISE);
    expect(planPurchasedEmail(site, { founding: false, period: "monthly", periodEnd: "2026-12-16T00:00:00Z" }).text).toContain("$97 a month");
  });
  it("payment failed and plan ended say the work is safe and where to act", () => {
    expect(paymentFailedEmail(site).text).toContain(`${site}/me/plan`); expect(paymentFailedEmail(site).text).toContain("Your work is safe");
    expect(planEndedEmail(site, { wasFounding: true, keepsFoundingPrice: true }).text).toContain("held for 30 days");
    expect(planEndedEmail(site, { wasFounding: true, keepsFoundingPrice: false }).text).toContain("no longer applies");
    expect(planEndedEmail(site, { wasFounding: false, keepsFoundingPrice: false }).text).not.toContain("founding price");
  });
  it("a paid application review is described as a review of the writing, never of the member's chances", () => {
    const m = addonPurchasedEmail(site, { kind: "application_review" });
    expect(m.text).toContain("5 business days"); expect(m.text).toContain("not a view on whether an organizer will choose you");
  });
});

describe("post-trial Spark limits", () => {
  it("keeps trial idea and event limits while applying one batch and one application after trial", () => {
    expect(step15Migration).toMatch(/if not public\.is_trial_active\(p_user\) and not public\.is_spark_free\(p_user\) then return true/);
    expect(step15Migration).toMatch(/if public\.is_trial_active\(p_user\) then return true; end if;\s*select count\(distinct coalesce\(batch_id/);
    expect(step15Migration).toMatch(/if public\.is_trial_active\(p_user\) then return true; end if;\s*select count\(\*\) into n from public\.applications/);
    expect(step15Migration).toContain("return n < 1;"); expect(step15Migration).toContain("return n < 3;");
  });
  it("redacts deadline fields before data reaches Spark clients", () => {
    const event = { application_deadline: "2027-02-01", deadline_time: "23:59", deadline_timezone: "UTC", deadline_timezone_status: "stated" };
    expect(hideEventDeadlines(event, true)).toEqual({ application_deadline: null, deadline_time: null, deadline_timezone: null, deadline_timezone_status: null });
    expect(hideEventDeadlines(event, false)).toEqual(event);
  });
});

// A tiny stand-in for the Supabase client: the email log, the auth admin lookup, nothing else.
function fakeDb(opts: { email?: string | null; log?: { user_id: string; template: string; status: string; created_at: string }[] } = {}) {
  const log = opts.log ?? [];
  const db: any = {
    auth: { admin: { getUserById: async (_id: string) => ({ data: { user: opts.email === null ? null : { email: opts.email ?? "member@example.com" } }, error: null }) } },
    from: (table: string) => {
      if (table !== "email_log") throw new Error(`unexpected table ${table}`);
      const f: Record<string, any> = {};
      const q: any = {
        select: () => q, eq: (k: string, v: any) => { f[k] = v; return q; }, in: (k: string, v: any[]) => { f[`${k}_in`] = v; return q; }, gte: (k: string, v: any) => { f[`${k}_gte`] = v; return q; },
        then: (res: any) => res({ count: log.filter((r) => r.user_id === f.user_id && r.template === f.template && (f.status_in ?? [r.status]).includes(r.status) && (!f.created_at_gte || r.created_at >= f.created_at_gte)).length }),
        insert: async (row: any) => { log.push({ user_id: row.user_id, template: row.template, status: row.status, created_at: new Date().toISOString() }); return { error: null }; },
      };
      return q;
    },
  };
  return { db, log };
}

describe("sending rules", () => {
  it("the welcome goes once per member, ever", async () => {
    const { db, log } = fakeDb();
    const n: Notice = { kind: "welcome", trialEndsAt: null };
    expect((await notifyMember(db, "u1", n)).sent).toBe(true);
    expect(await notifyMember(db, "u1", n)).toEqual({ sent: false, reason: "already sent" });
    expect((await notifyMember(db, "u2", n)).sent).toBe(true);
    expect(log.filter((r) => r.template === "welcome")).toHaveLength(2);
  });
  it("a failing payment is mailed once in three days, however many times Stripe retries", async () => {
    const old = new Date(Date.now() - 4 * 86400000).toISOString();
    const { db, log } = fakeDb({ log: [{ user_id: "u1", template: "payment_failed", status: "sent", created_at: old }] });
    expect((await notifyMember(db, "u1", { kind: "payment_failed" })).sent).toBe(true);
    expect(await notifyMember(db, "u1", { kind: "payment_failed" })).toEqual({ sent: false, reason: "sent recently" });
    expect(log).toHaveLength(2);
  });
  it("never throws: no address and a broken database both come back as not sent", async () => {
    expect(await notifyMember(fakeDb({ email: null }).db, "u1", { kind: "payment_failed" })).toEqual({ sent: false, reason: "no address" });
    const broken: any = { from: () => { throw new Error("database down"); } };
    expect((await notifyMember(broken, "u1", { kind: "welcome", trialEndsAt: null })).sent).toBe(false);
  });
  it("every notice has a rule and copy", () => {
    const notices: Notice[] = [{ kind: "welcome", trialEndsAt: null }, { kind: "trial_ending", trialEndsAt: "2026-11-19T10:00:00Z", seatsRemaining: 3 }, { kind: "plan_purchased", founding: true, period: "monthly", periodEnd: "2026-12-16T00:00:00Z" }, { kind: "payment_failed" }, { kind: "plan_ended", wasFounding: false, keepsFoundingPrice: false }, { kind: "addon_purchased", addon: "script_review" }, { kind: "review_submitted", addon: "script_review", dueOn: "2026-11-23" }, { kind: "founding_seat_unavailable" }];
    for (const n of notices) { expect(NOTICE_RULES[n.kind]).toBeDefined(); expect(noticeCopy(n, site).subject.length).toBeGreaterThan(10); }
  });
});

describe("the billing webhook tells the member what happened", () => {
  function deps() {
    const state = { notices: [] as any[], processed: new Set<string>() };
    const prices: Record<string, any> = { price_f_6: { tier: "founding", period: "six_month", amountCents: 7700 }, price_addon_app: { addon: "application_review", amountCents: 49700 } };
    const d: BillingDeps = {
      claimEvent: async (id) => { if (state.processed.has(id)) return false; state.processed.add(id); return true; }, releaseEvent: async (id) => { state.processed.delete(id); }, completeEvent: async () => {},
      priceToPlan: (id) => prices[id] ?? null, findReservation: async () => ({ user_id: "u1", claimed_tier: "founding", resolution: null }), resolveReservation: async () => {},
      settlePlanCheckout: async () => "paid", refundDuplicateCheckout: async () => ({ status: "none" as const, refundId: null }), isDuplicateSubscription: async () => false, restoreDuplicatePlan: async () => false, getPlanSubscription: async () => null,
      foundingSeatPaid: async () => {}, releaseFoundingHold: async () => {},
      getSubscription: async (id) => (id === "sub_1" ? { id: "sub_1", user_id: "u1", stripe_customer_id: "cus_1", status: "active", plan: "founding", billing_period: "six_month", founding_price: true, price_id: "price_f_6", amount_cents: 7700, current_period_end: "2026-01-01T00:00:00.000Z", cancel_at: null, canceled_at: null, last_event_created: null } : null),
      refreshSubscription: async (event) => event,
      projectSubscription: async () => ({ accepted: true, lapsed: true, keepFounding: true }),
      getCheckoutSubscription: async (id, user_id) => ({ id, user_id, stripe_customer_id: "cus_1", plan: "founding", founding_price: true,
        status: "active", billing_period: "six_month", current_period_end: "2026-07-01T00:00:00.000Z", price_id: "price_f_6",
        amount_cents: 7700, cancel_at: null, canceled_at: null, last_event_created: null }),
      applyCheckoutPlan: async (_user, _session, sub) => sub.current_period_end, upsertInvoice: async (inv) => inv.paid_at === null, recordRefund: async () => {}, recordDispute: async () => {}, getCharge: async () => null, recordAddon: async () => true,
      businessDaysFrom, log: async () => {}, notify: async (userId, notice) => { state.notices.push({ userId, ...notice }); },
    };
    return { d, state };
  }
  const t0 = 1_767_225_600;
  const ev = (id: string, type: string, object: any): StripeEventLike => ({ id, type, created: t0, data: { object } });
  it("plan purchased, once, with the period end", async () => {
    const { d, state } = deps();
    const e = ev("e1", "checkout.session.completed", { id: "cs_1", mode: "subscription", subscription: "sub_1", metadata: { user_id: "u1", price_id: "price_f_6" } });
    await handleStripeEvent(e, d); await handleStripeEvent(e, d);
    expect(state.notices).toEqual([{ userId: "u1", kind: "plan_purchased", founding: true, period: "six_month", periodEnd: "2026-07-01T00:00:00.000Z" }]);
  });
  it("review booked with no date (the clock starts at submission), payment failed, and plan ended with the founding price held", async () => {
    const { d, state } = deps();
    await handleStripeEvent(ev("e2", "checkout.session.completed", { id: "cs_2", mode: "payment", payment_intent: "pi_1", metadata: { user_id: "u1", price_id: "price_addon_app" } }), d);
    await handleStripeEvent(ev("e3", "invoice.payment_failed", { id: "in_1", subscription: "sub_1", status: "open" }), d);
    await handleStripeEvent(ev("e4", "customer.subscription.deleted", { id: "sub_1", customer: "cus_1", status: "canceled", items: { data: [{ price: { id: "price_f_6" } }] }, current_period_end: t0 }), d);
    expect(state.notices.map((n) => n.kind)).toEqual(["addon_purchased", "payment_failed", "plan_ended"]);
    expect(state.notices[0]).toEqual({ userId: "u1", kind: "addon_purchased", addon: "application_review" });
    expect(state.notices[2]).toMatchObject({ wasFounding: true, keepsFoundingPrice: true });
  });
});

describe("what leaves the building", () => {
  it("analytics properties keep small facts and drop anything that could be a member's words", () => {
    expect(safeProps({ action: "outline", ok: true, credits: 20, text: "x".repeat(65), email: "a@example.com", multi: "line one\nline two", nested: { a: 1 }, list: [1], n: NaN, nothing: null }))
      .toEqual({ action: "outline", ok: true, credits: 20 });
  });
  it("page paths lose query strings, fragments and ids", () => {
    expect(safePath("/login?sent=a%40example.com&next=/today")).toBe("/login");
    expect(safePath("/find/applications/3f2a1b4c-9d8e-4f7a-8b6c-1a2b3c4d5e6f#notes")).toBe("/find/applications/:id");
    expect(safePath("/api/calendar/0123456789abcdef0123456789abcdef0123.ics")).toBe("/api/calendar/:token.ics");
    expect(safePath("")).toBe("/");
  });
  it("error reports carry no request body, cookies, headers, query string or user details beyond the id", () => {
    const e = scrub({ request: { url: "https://onebigtalk.com/write/brief?x=secret#y", data: { answers: "my unpublished idea" }, cookies: { sb: "token" }, headers: { cookie: "sb=token" }, query_string: "x=secret" }, user: { id: "u1", email: "a@example.com", ip_address: "203.0.113.9" }, breadcrumbs: [{ message: "m".repeat(300), data: { body: "my unpublished idea" } }] });
    expect(e.request).toEqual({ url: "https://onebigtalk.com/write/brief" }); expect(e.user).toEqual({ id: "u1" });
    expect(e.breadcrumbs[0].data).toBeUndefined(); expect(e.breadcrumbs[0].message).toHaveLength(120); expect(JSON.stringify(e)).not.toContain("unpublished");
  });
});
