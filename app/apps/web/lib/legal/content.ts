import { DISCLAIMER, PRICING, PRODUCT_NAME } from "@/lib/product";
import { GBP_EARNINGS_SECTIONS, GBP_PRIVACY_SECTIONS, GBP_PRIVACY_UPDATED, GBP_REFUNDS_SECTION, GBP_TERMS_SECTIONS } from "@/lib/legal/gbp-source";

// The six legal pages. Terms, Privacy, Earnings Disclaimer and Refunds are the Global Book Publishing (GBP) text, VERBATIM
// (see gbp-source.ts), so they are final (isDraft false). Ethics and AI Disclosure are One Big Talk pages: every company fact in
// them comes from the GBP pages. Anything with no GBP source is a visible GAP_TAG marker for the owner. Never invent facts.

export const GAP_TAG = "[GAP — NOT IN GBP SOURCE";
export const SUPPORT_EMAIL = "support@globalbookpublishing.com";
export const COMPANY = {
  name: "Global Book Publishing",
  operator: "Global Management Network LLC",
  hq: "Austin, Texas, United States",
  governingLaw: "the State of Texas, with binding arbitration in Austin, Texas",
  website: "globalbookpublishing.com",
} as const;

export const DRAFT_NOTICE = "Draft policy prepared for owner review. It is not final until the owner has approved it.";

export const LEGAL_LINKS = [
  { href: "/terms", label: "Terms of Service" },
  { href: "/privacy", label: "Privacy Policy" },
  { href: "/earnings-disclaimer", label: "Earnings Disclaimer" },
  { href: "/ethics", label: "Ethics Policy" },
  { href: "/refunds", label: "Refund Policy" },
  { href: "/ai-disclosure", label: "AI Disclosure" },
] as const;

export interface LegalSection { heading: string; paragraphs: string[] }
export interface LegalDoc { slug: string; title: string; summary: string; isDraft: boolean; sections: LegalSection[] }

const operator = `${PRODUCT_NAME} is a product of ${COMPANY.name}, operated by ${COMPANY.operator}, ${COMPANY.hq}.`;

export const TERMS: LegalDoc = {
  slug: "terms",
  title: "Terms and Conditions",
  summary: "",
  isDraft: false,
  sections: GBP_TERMS_SECTIONS,
};

export const PRIVACY: LegalDoc = {
  slug: "privacy",
  title: "Privacy Policy",
  summary: GBP_PRIVACY_UPDATED,
  isDraft: false,
  sections: GBP_PRIVACY_SECTIONS,
};

export const EARNINGS_DISCLAIMER: LegalDoc = {
  slug: "earnings-disclaimer",
  title: "Earnings Disclaimer",
  summary: "",
  isDraft: false,
  sections: GBP_EARNINGS_SECTIONS,
};

export const ETHICS: LegalDoc = {
  slug: "ethics",
  title: "Ethics Policy",
  summary: "The line this product will not cross.",
  isDraft: true,
  sections: [
    { heading: "We are independent of TED", paragraphs: [DISCLAIMER, "TEDx organizers are volunteers who run their events independently. We respect their rules and their time."] },
    { heading: "Coaching is fine. Paying for a stage is not.", paragraphs: [
      `${PRODUCT_NAME} sells preparation tools and written reviews. It never charges for, sells or guarantees a speaking slot, and nobody on our team can arrange one.`,
      "We do not broker introductions, contact organizers on your behalf, or submit applications for you. You write and send every application yourself.",
    ] },
    { heading: "Honest, original talks", paragraphs: [
      "Your talk must be your idea, in your words, from your own experience and work. We help you sharpen it. We do not write it for you to pass off as yours.",
      "Fact-check every claim. Do not invent stories, credentials or results, and do not tell another person's story without their consent.",
      "Organizers may ask whether AI was used. Tell them the truth. The authorship meter and authorship note in the app exist to help you do that.",
    ] },
    { heading: "No automated submission or scraping", paragraphs: [
      "The app does not crawl TED or TEDx websites, and it does not auto-submit applications. Do not use the product or any other tool to flood organizers with applications. Application quality limits exist to protect organizers.",
    ] },
    { heading: "Reviewers", paragraphs: [
      "Human reviewers on our team do not contact organizers for members and do not promise outcomes. They review the idea and the writing against the published rubric.",
    ] },
    { heading: "Reporting", paragraphs: [
      `If you meet a pay-to-play offer, tell us at ${SUPPORT_EMAIL}. With your consent we will report it to TED at tedx@ted.com. If you think a member or reviewer broke this policy, write to us as well.`,
    ] },
    { heading: "Who we are", paragraphs: [
      `${operator} Disputes are governed by the laws of ${COMPANY.governingLaw}.`,
      `If you are an organizer and want your contact details removed, email ${SUPPORT_EMAIL}.`,
    ] },
  ],
};

export const REFUNDS: LegalDoc = {
  slug: "refunds",
  title: "Refund Policy",
  summary: "",
  isDraft: false,
  sections: [GBP_REFUNDS_SECTION],
};

export const AI_DISCLOSURE: LegalDoc = {
  slug: "ai-disclosure",
  title: "AI Disclosure",
  summary: "How AI is used in the product, and who is responsible.",
  isDraft: true,
  sections: [
    { heading: "What the AI does", paragraphs: [
      `${PRODUCT_NAME} uses AI models from Anthropic as a drafting and feedback aid: generating idea options, scoring against a rubric, suggesting outlines and drafts, tailoring application text, and flagging claims to check. It only runs when you press an AI action.`,
    ] },
    { heading: "Text only", paragraphs: [
      "The product works with text. It does not record or analyze your voice, face or video.",
    ] },
    { heading: "You own your work, and you are responsible for it", paragraphs: [
      "The ideas, scripts and applications are yours. A person, you, reviews, edits and approves everything before it is used. Nothing is submitted to anyone for you.",
      "AI drafts are labeled in the editor and in exports. The authorship meter shows the share of words you typed yourself, and you can export an authorship note for organizers who ask.",
      "Organizers may ask whether AI was used, or may restrict it. Check each organizer's rules and answer honestly.",
    ] },
    { heading: "AI can be wrong", paragraphs: [
      "AI can invent facts, sources and quotes. It does not replace fact-checking. You must verify every claim. We make no promise that AI output is accurate, original, or will lead to any result, including being chosen by an organizer.",
      "If the AI provider is unavailable, your editors keep working and your work stays saved.",
    ] },
    { heading: "Your data and AI", paragraphs: [
      "Only the text needed for the action you request is sent to the AI provider. See the Privacy Policy for how data is handled.",
      `We keep your information for as long as your account is active or as needed to provide you services. To correct or delete it, email ${SUPPORT_EMAIL}.`,
      `${GAP_TAG}: confirm data processing and no-training terms with AI sub-processors before publish]`,
    ] },
    { heading: "Human review", paragraphs: [
      `The optional $${PRICING.addons.applicationReview} application and script reviews are written by a person on our team, not by AI.`,
    ] },
  ],
};

export const LEGAL_DOCS = [TERMS, PRIVACY, EARNINGS_DISCLAIMER, ETHICS, REFUNDS, AI_DISCLOSURE] as const;
