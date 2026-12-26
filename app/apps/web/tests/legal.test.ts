import { describe, it, expect } from "vitest";
import { existsSync, readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { AI_DISCLOSURE, COMPANY, DRAFT_NOTICE, EARNINGS_DISCLAIMER, ETHICS, GAP_TAG, LEGAL_DOCS, LEGAL_LINKS, PRIVACY, REFUNDS, SUPPORT_EMAIL, TERMS } from "@/lib/legal/content";
import { welcomeEmail } from "@/lib/email/templates";

const root = join(dirname(fileURLToPath(import.meta.url)), "..");
const read = (p: string) => readFileSync(join(root, p), "utf8");
// Owner wording, December 2026. tests/system-wording.test.ts checks that no legal page names the vendor.
const SYSTEM_PHRASE = "our proprietary system built on the analysis of top 10,000+ TEDx talks";
const text = (d: { sections: { heading: string; paragraphs: string[] }[] }) => d.sections.flatMap((s) => [s.heading, ...s.paragraphs]).join("\n");

describe("legal pages (One Big Talk terms, privacy and disclosures; copied GBP refund text)", () => {
  it("has a route file for each of the six pages and the footer links to all of them", () => {
    expect(LEGAL_LINKS.map((l) => l.href)).toEqual(["/terms", "/privacy", "/earnings-disclaimer", "/ethics", "/refunds", "/how-our-system-works"]);
    for (const l of LEGAL_LINKS) expect(existsSync(join(root, "app", l.href, "page.tsx"))).toBe(true);
    expect(read("app/layout.tsx")).toContain("LEGAL_LINKS");
    expect(LEGAL_DOCS.map((d) => d.slug)).toEqual(LEGAL_LINKS.map((l) => l.href.slice(1)));
    expect(read("app/earnings-disclaimer/page.tsx")).toContain("EARNINGS_DISCLAIMER");
  });
  it("all published pages are final (isDraft false); the renderer shows the draft notice only for drafts", () => {
    for (const d of LEGAL_DOCS) expect(d.isDraft).toBe(false);
    const page = read("components/public/LegalPage.tsx");
    expect(page).toMatch(/doc\.isDraft\s*&&/);
    expect(page).toContain("DRAFT_NOTICE");
    expect(DRAFT_NOTICE).toMatch(/owner review/);
  });
  it("Terms describe One Big Talk, its text-only AI aid, cancellation and Texas dispute terms", () => {
    const t = text(TERMS);
    expect(TERMS.title).toBe("Terms of Service");
    expect(t).toContain("text based tools");
    expect(t).toContain("Nothing is recorded: no voice, face or video.");
    expect(t).toContain("Our system is a drafting and feedback aid");
    expect(t).toContain("billing portal");
    expect(t).toContain("Supabase, Stripe, Resend, PostHog, Sentry and Vercel");
    expect(t).toContain(`Drafting and scoring run on ${SYSTEM_PHRASE}.`);
    expect(t).toContain("binding arbitration in Austin, Texas");
    expect(t).toContain("laws of the State of Texas");
    expect(t).toContain(SUPPORT_EMAIL);
    expect(t).not.toContain("Skip to content");
    expect(t).not.toMatch(/Full-service publishing for experts/);
    expect(t).not.toMatch(/All rights reserved/);
  });
  it("Privacy describes actual text data, essential auth cookies, and named service providers without invented retention claims", () => {
    const t = text(PRIVACY);
    expect(t).toContain("text you enter into the service");
    expect(t).toContain("Nothing is recorded: no voice, face or video.");
    expect(t).toContain("Member text is not used to train our system or our providers' systems.");
    expect(t).toContain("Supabase, Stripe, Resend, PostHog, Sentry and Vercel");
    expect(t).toContain(`relevant text and context are processed by ${SYSTEM_PHRASE}`);
    // Unnamed, but still said: member text reaches an outside provider.
    expect(t).toContain("an outside drafting provider");
    expect(t).toContain("strictly necessary authentication cookies");
    expect(t).toContain("Supabase SSR");
    expect(t).toContain(SUPPORT_EMAIL);
    expect(t).not.toMatch(/retain.{0,30}for \d+|within \d+ days/i);
    expect(t).not.toMatch(/Full-service publishing for experts|All rights reserved|Skip to content/);
  });
  it("Earnings Disclaimer: tailored to One Big Talk speaking coaching and tools", () => {
    const t = text(EARNINGS_DISCLAIMER);
    expect(t).toContain("One Big Talk");
    expect(t).toContain("independently organized TEDx events");
    expect(t).toContain("We do not promise that you will be selected for any stage");
    expect(t).toContain("speaking fees");
    expect(t).toContain("100 ready applications access extension");
    expect(t).toContain(SUPPORT_EMAIL);
    expect(t).not.toContain("Global Book Publishing helps authors write, publish, and launch books");
    expect(t).not.toContain("Bestseller status");
  });
  it("Refunds: verbatim GBP Refunds and Fees, still non-refundable", () => {
    const t = text(REFUNDS);
    expect(t).toContain("Refunds and Fees");
    expect(t).toContain("Program fees and deposits are non-refundable.");
    expect(t).toContain("Digital Products. All sales of digital products");
    expect(t).toContain("Refundable Seat Deposits are non-transferable.");
    expect(t).toContain("submit your online account information by email to support@globalbookpublishing.com within seven (7) business days");
    expect(t).not.toMatch(/within 30 days of paying|first membership purchase/);
  });
  it("Ethics: independence, no pay-to-play, honest talks, no scraping or auto-submission, GBP facts", () => {
    const t = text(ETHICS);
    expect(ETHICS.isDraft).toBe(false);
    expect(t).toMatch(/not affiliated with, endorsed by, or sponsored by TED Conferences, LLC/);
    expect(t).toMatch(/never charges for, sells or guarantees a speaking slot/);
    expect(t).toMatch(/submit applications for you/);
    expect(t).toMatch(/your idea, in your words/);
    expect(t).toMatch(/does not crawl TED or TEDx websites, and it does not auto-submit/);
    expect(t).toContain("Global Management Network LLC");
    expect(t).toContain("State of Texas, with binding arbitration in Austin, Texas");
    expect(t).toContain(SUPPORT_EMAIL);
    expect(t).not.toContain("[VERIFY BEFORE PUBLISH");
  });
  it("AI disclosure: aid, text only, member owns work, no-training statement and no gap marker", () => {
    const t = text(AI_DISCLOSURE);
    expect(AI_DISCLOSURE.isDraft).toBe(false);
    expect(AI_DISCLOSURE.title).toBe("How our system works");
    expect(t).toContain(`One Big Talk runs on ${SYSTEM_PHRASE}.`);
    expect(t).toMatch(/drafting and feedback aid/);
    expect(t).toMatch(/Text only/);
    expect(t).toMatch(/ideas, scripts and applications are yours/);
    expect(t).toMatch(/reviews, edits and approves everything/);
    expect(t).toMatch(/does not replace fact-checking/);
    expect(t).toMatch(/no promise that what our system writes is accurate/);
    expect(t).toContain("Member text is not used to train our system or our providers' systems.");
    expect(t).not.toContain(GAP_TAG);
    expect(t).not.toContain("[VERIFY BEFORE PUBLISH");
  });
  it("operator facts come from the GBP pages", () => {
    expect(COMPANY.operator).toBe("Global Management Network LLC");
    expect(COMPANY.hq).toContain("Austin, Texas");
  });
  it("One Big Talk pages pass the copy lint rules (no em dash, en dash, exclamation or banned phrase)", () => {
    for (const d of [TERMS, PRIVACY, EARNINGS_DISCLAIMER, ETHICS, AI_DISCLOSURE]) {
      const t = text(d);
      expect(t).not.toContain("—");
      expect(t).not.toContain("–");
      expect(t).not.toMatch(/[A-Za-z0-9]!(?=["'\s]|$)/);
      expect(t.toLowerCase()).not.toContain("guarantee" + "d");
      expect(t).not.toMatch(/\bAI\b/);
    }
    expect(text(REFUNDS)).not.toMatch(/\bAI\b/);
  });
});

describe("removed unbuilt promises (15B, 16C)", () => {
  it("open calls page no longer promises a weekly email or one-click unsubscribe", () => {
    const p = read("app/open-calls/page.tsx") + read("components/public/EmailCapture.tsx");
    expect(p).not.toMatch(/full list every week|weekly list|One email a week|unsubscribe in one click|arrives on Monday|unsubscribe at any time/i);
  });
  it("open calls page promises no email delivery of any kind", () => {
    const p = read("app/open-calls/page.tsx");
    expect(p).not.toMatch(/write once|available by email|every Monday|weekly|unsubscribe|EmailCapture/i);
  });
  it("email footer has no notification-settings promise", () => {
    expect(read("lib/email/send.ts")).not.toMatch(/notification settings/i);
    expect(read("lib/email/templates.ts")).not.toMatch(/notification settings/i);
    expect(welcomeEmail("https://x.test", null).text).not.toMatch(/notification settings/i);
  });
  it("Request the extension link is hidden until /me/extension exists", () => {
    expect(existsSync(join(root, "app/(app)/me/extension/page.tsx"))).toBe(false);
    const plan = read("app/(app)/me/plan/page.tsx");
    expect(plan).not.toMatch(/<a[^>]*href="\/me\/extension"/);
    expect(plan).toContain("16C");
  });
});
