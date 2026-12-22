import { describe, it, expect } from "vitest";
import { existsSync, readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { AI_DISCLOSURE, COMPANY, DRAFT_NOTICE, ETHICS, LEGAL_DOCS, LEGAL_LINKS, PRIVACY, REFUNDS, SUPPORT_EMAIL, TERMS, VERIFY_TAG } from "@/lib/legal/content";
import { welcomeEmail } from "@/lib/email/templates";

const root = join(dirname(fileURLToPath(import.meta.url)), "..");
const read = (p: string) => readFileSync(join(root, p), "utf8");
const text = (d: { sections: { heading: string; paragraphs: string[] }[] }) => d.sections.flatMap((s) => [s.heading, ...s.paragraphs]).join("\n");

describe("legal pages (5B)", () => {
  it("has a route file for each of the five pages and the footer links to all of them", () => {
    expect(LEGAL_LINKS.map((l) => l.href)).toEqual(["/terms", "/privacy", "/ethics", "/refunds", "/ai-disclosure"]);
    for (const l of LEGAL_LINKS) expect(existsSync(join(root, "app", l.href, "page.tsx"))).toBe(true);
    expect(read("app/layout.tsx")).toContain("LEGAL_LINKS");
    expect(LEGAL_DOCS.map((d) => d.slug)).toEqual(LEGAL_LINKS.map((l) => l.href.slice(1)));
  });
  it("shows the draft notice at the top of every page", () => {
    expect(read("components/public/LegalPage.tsx")).toContain("DRAFT_NOTICE");
    expect(DRAFT_NOTICE).toMatch(/owner review/);
  });
  it("states only the company facts from the GBP about page", () => {
    const t = text(TERMS);
    expect(t).toContain("Global Book Publishing");
    expect(t).toContain(String(COMPANY.founded));
    expect(t).toContain("Austin, Texas, United States");
    expect(t).toContain("Ash Akshay Goel");
    expect(t).toContain("Susmita Dutta");
    expect(t).toContain("globalbookpublishing.com");
    expect(t).toContain(SUPPORT_EMAIL);
    expect(t).not.toMatch(/Global Book Publishing,? (LLC|Inc|Ltd)/);
    expect(t).not.toMatch(/\+?\d{3}[-. ]\d{3}[-. ]\d{4}/);
  });
  it("marks the unknown legal entity, address, governing law and retention for the owner", () => {
    expect(text(TERMS)).toContain(`${VERIFY_TAG}: the full legal entity name`);
    expect(text(TERMS)).toContain(`${VERIFY_TAG}: governing law`);
    expect(text(PRIVACY)).toContain(VERIFY_TAG);
  });
  it("Terms: text only, no stage promise, no brokering, pricing, Stripe USD", () => {
    const t = text(TERMS);
    expect(t).toMatch(/text-only/);
    expect(t).toMatch(/do not guarantee that any organizer will choose you/);
    expect(t).toMatch(/do not broker, submit or send applications on your behalf/);
    expect(t).toMatch(/Founding Member seats are limited to 30/);
    expect(t).toContain("$497");
    expect(t).toMatch(/3-day trial/);
    expect(t).toMatch(/Stripe/);
    expect(t).toMatch(/US dollars/);
  });
  it("Privacy: data, providers, AI processing, no recordings", () => {
    const t = text(PRIVACY);
    for (const p of ["Stripe", "Anthropic", "Supabase", "Resend", "PostHog", "Sentry"]) expect(t).toContain(p);
    expect(t).toMatch(/do not collect recordings/);
    expect(t).toMatch(/delete your account/);
  });
  it("Ethics: independence, no pay-to-play, honest talks, no scraping or auto-submission", () => {
    const t = text(ETHICS);
    expect(t).toMatch(/not affiliated with, endorsed by, or sponsored by TED Conferences, LLC/);
    expect(t).toMatch(/never charges for, sells or guarantees a speaking slot/);
    expect(t).toMatch(/submit applications for you/);
    expect(t).toMatch(/your idea, in your words/);
    expect(t).toMatch(/does not crawl TED or TEDx websites, and it does not auto-submit/);
  });
  it("Refunds: trial, founding terms, 30 days, $497 reviews", () => {
    const t = text(REFUNDS);
    expect(t).toMatch(/3-day trial/);
    expect(t).toMatch(/no card/);
    expect(t).toMatch(/within 30 days/);
    expect(t).toMatch(/\$17 a month, \$77 for six months, \$147 for twelve months/);
    expect(t).toContain("$497");
    expect(t).toContain(SUPPORT_EMAIL);
  });
  it("AI disclosure: aid, text only, member owns work, human in the loop, no guarantees", () => {
    const t = text(AI_DISCLOSURE);
    expect(t).toMatch(/drafting and feedback aid/);
    expect(t).toMatch(/Text only/);
    expect(t).toMatch(/ideas, scripts and applications are yours/);
    expect(t).toMatch(/reviews, edits and approves everything/);
    expect(t).toMatch(/does not replace fact-checking/);
    expect(t).toMatch(/no promise that AI output is accurate/);
  });
  it("passes the copy lint rules (no em dash, exclamation or banned phrase)", () => {
    for (const d of LEGAL_DOCS) {
      const t = text(d);
      expect(t).not.toContain("\u2014");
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
