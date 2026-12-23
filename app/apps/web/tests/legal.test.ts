import { describe, it, expect } from "vitest";
import { existsSync, readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { AI_DISCLOSURE, COMPANY, DRAFT_NOTICE, EARNINGS_DISCLAIMER, ETHICS, GAP_TAG, LEGAL_DOCS, LEGAL_LINKS, PRIVACY, REFUNDS, SUPPORT_EMAIL, TERMS } from "@/lib/legal/content";
import { welcomeEmail } from "@/lib/email/templates";

const root = join(dirname(fileURLToPath(import.meta.url)), "..");
const read = (p: string) => readFileSync(join(root, p), "utf8");
const text = (d: { sections: { heading: string; paragraphs: string[] }[] }) => d.sections.flatMap((s) => [s.heading, ...s.paragraphs]).join("\n");

describe("legal pages (GBP verbatim + One Big Talk pages)", () => {
  it("has a route file for each of the six pages and the footer links to all of them", () => {
    expect(LEGAL_LINKS.map((l) => l.href)).toEqual(["/terms", "/privacy", "/earnings-disclaimer", "/ethics", "/refunds", "/ai-disclosure"]);
    for (const l of LEGAL_LINKS) expect(existsSync(join(root, "app", l.href, "page.tsx"))).toBe(true);
    expect(read("app/layout.tsx")).toContain("LEGAL_LINKS");
    expect(LEGAL_DOCS.map((d) => d.slug)).toEqual(LEGAL_LINKS.map((l) => l.href.slice(1)));
    expect(read("app/earnings-disclaimer/page.tsx")).toContain("EARNINGS_DISCLAIMER");
  });
  it("GBP-sourced pages are final (isDraft false); the renderer shows the draft notice only for drafts", () => {
    for (const d of [TERMS, PRIVACY, EARNINGS_DISCLAIMER, REFUNDS]) expect(d.isDraft).toBe(false);
    const page = read("components/public/LegalPage.tsx");
    expect(page).toMatch(/doc\.isDraft\s*&&/);
    expect(page).toContain("DRAFT_NOTICE");
    expect(DRAFT_NOTICE).toMatch(/owner review/);
  });
  it("Terms: verbatim GBP body with its exact headings, operator, governing law and arbitration", () => {
    const t = text(TERMS);
    expect(TERMS.title).toBe("Terms and Conditions");
    for (const h of ["General", "Definitions", "Author Rights", "Limitations", "Interactive Features", "Dispute Resolution", "Payment Plans", "Refunds and Fees", "Class Action Waiver", "Indemnity", "Severability", "Agreement"]) {
      expect(TERMS.sections.map((s) => s.heading)).toContain(h);
    }
    expect(t).toContain("operated by Global Management Network LLC (“GBP,” “the Company,” “we,” “our,” or “us”)");
    expect(t).toContain("GBP is a partnership publisher. We are not a traditional publisher or a hybrid publisher.");
    expect(t).toContain("our liability to you shall in no event exceed the total amount you have paid us during the three (3) month period immediately preceding any claim");
    expect(t).toContain("governed by and construed in accordance with the laws of the State of Texas and any dispute shall be subject to binding arbitration in Austin, Texas.");
    expect(t).toContain("By accessing this Site, you agree to abide and be bound by these Terms and Conditions.");
    expect(t).toContain(SUPPORT_EMAIL);
    expect(t).not.toContain("Skip to content");
    expect(t).not.toMatch(/Full-service publishing for experts/);
    expect(t).not.toMatch(/All rights reserved/);
  });
  it("Privacy: verbatim GBP body", () => {
    const t = text(PRIVACY);
    expect(PRIVACY.summary).toBe("Last updated: November 19, 2026");
    expect(t).toContain("owned by Global Book Publishing, operated by Global Management Network LLC");
    expect(t).toContain("We will retain your information for as long as your account is active or as needed to provide you services.");
    expect(t).toContain("We will respond to your access request within 30 days.");
    expect(t).toContain("GBP does not receive or store your full card number.");
    expect(t).toContain("Meta (Facebook) Pixel");
    expect(t).toContain("support [at] globalbookpublishing [dot] com");
    expect(t).not.toMatch(/Full-service publishing for experts|All rights reserved|Skip to content/);
  });
  it("Earnings Disclaimer: verbatim GBP body", () => {
    const t = text(EARNINGS_DISCLAIMER);
    expect(t).toContain("We do not promise that you will earn any money from your book");
    expect(t).toContain("Author stories are not typical results.");
    expect(t).toContain("Bestseller status is not an income guarantee.");
    expect(t).toContain("You are responsible for your own decisions and results. If you have questions, contact support@globalbookpublishing.com.");
    expect(EARNINGS_DISCLAIMER.sections.flatMap((s) => s.paragraphs)).toHaveLength(6);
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
    expect(ETHICS.isDraft).toBe(true);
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
  it("AI disclosure: aid, text only, member owns work, human in the loop, retention, marked gap, no invented terms", () => {
    const t = text(AI_DISCLOSURE);
    expect(AI_DISCLOSURE.isDraft).toBe(true);
    expect(t).toMatch(/drafting and feedback aid/);
    expect(t).toMatch(/Text only/);
    expect(t).toMatch(/ideas, scripts and applications are yours/);
    expect(t).toMatch(/reviews, edits and approves everything/);
    expect(t).toMatch(/does not replace fact-checking/);
    expect(t).toMatch(/no promise that AI output is accurate/);
    expect(t).toContain("for as long as your account is active or as needed to provide you services");
    expect(t).toContain(`${GAP_TAG}: confirm data processing and no-training terms with AI sub-processors before publish]`);
    expect(t).not.toContain("[VERIFY BEFORE PUBLISH");
  });
  it("operator facts come from the GBP pages", () => {
    expect(COMPANY.operator).toBe("Global Management Network LLC");
    expect(COMPANY.hq).toContain("Austin, Texas");
  });
  it("One Big Talk pages pass the copy lint rules (no em dash, exclamation or banned phrase)", () => {
    // GBP pages are verbatim and exempt. The GAP marker keeps its required em dash.
    for (const d of [ETHICS, AI_DISCLOSURE]) {
      const t = text(d).replaceAll(GAP_TAG, "[GAP");
      expect(t).not.toContain("—");
      expect(t).not.toMatch(/[A-Za-z0-9]!(?=["'\s]|$)/);
      expect(t.toLowerCase()).not.toContain("guarantee" + "d");
    }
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
