import { DISCLAIMER, PRICING, PRODUCT_NAME } from "@/lib/product";
import { GBP_REFUNDS_SECTION } from "@/lib/legal/gbp-source";

// The six public legal pages. The copied GBP refund text remains in gbp-source.ts.

export const GAP_TAG = "[GAP";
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
  { href: "/how-our-system-works", label: "How our system works" },
] as const;

export interface LegalSection { heading: string; paragraphs: string[] }
export interface LegalDoc { slug: string; title: string; summary: string; isDraft: boolean; sections: LegalSection[] }

const operator = `${PRODUCT_NAME} is a product of ${COMPANY.name}, operated by ${COMPANY.operator}, ${COMPANY.hq}.`;

export const TERMS: LegalDoc = {
  slug: "terms",
  title: "Terms of Service",
  summary: "Terms for using One Big Talk.",
  isDraft: false,
  sections: [
    { heading: "About the service", paragraphs: [`${operator} One Big Talk provides text based tools to help members develop ideas, prepare talks, organize applications and track speaking outcomes. Nothing is recorded: no voice, face or video.`, "Our system is a drafting and feedback aid. It can suggest text and assessments, but members remain responsible for reviewing and deciding what to use. One Big Talk does not submit applications or contact event organizers for members."] },
    { heading: "Your account and use", paragraphs: ["Keep your account access secure and provide accurate information. Use the service lawfully and do not interfere with the service, other accounts or event organizers. You are responsible for the material you enter and for checking facts, permissions and organizer requirements before using or sharing your work.", "You retain your rights in the material you provide. You give One Big Talk permission to process that material as needed to provide the features you request."] },
    { heading: "Subscriptions and cancellation", paragraphs: ["Paid subscriptions are billed through Stripe. You can cancel a subscription through the billing portal available from your plan page. Cancellation stops future renewals; access may continue through the paid period, subject to the account terms and applicable law.", `Refunds are described on our separate Refund Policy page. Questions about your account or billing can be sent to ${SUPPORT_EMAIL}.`] },
    { heading: "Service providers", paragraphs: ["The app uses Supabase, Stripe, Resend, PostHog, Sentry and Vercel to provide its database, payments, email, analytics, error monitoring and hosting. Drafting and scoring run on our proprietary system built on the analysis of top 10,000+ TEDx talks.", "We may update the service and these terms. The current version is posted on this page. If you do not agree to a change, stop using the service and cancel any subscription through the billing portal."] },
    { heading: "Disputes and contact", paragraphs: [`These terms and disputes relating to the service are governed by the laws of ${COMPANY.governingLaw}.`, `Contact ${SUPPORT_EMAIL} with questions about these terms.`] },
  ],
};

export const PRIVACY: LegalDoc = {
  slug: "privacy",
  title: "Privacy Policy",
  summary: "How One Big Talk handles information used to provide the service.",
  isDraft: false,
  sections: [
    { heading: "Information you provide", paragraphs: ["One Big Talk processes account and profile details, subscription and billing status, and text you enter into the service, such as ideas, drafts, answers and application material. The service is text only. Nothing is recorded: no voice, face or video.", "Payment details are handled by Stripe. One Big Talk receives information needed to manage subscriptions and payment status."] },
    { heading: "How information is used", paragraphs: ["Information is used to operate your account, provide requested writing and feedback features, manage billing, send service messages, protect the service, and understand reliability and usage.", "When you ask for a draft or for feedback, relevant text and context are processed by our proprietary system built on the analysis of top 10,000+ TEDx talks, which uses an outside drafting provider to return the result. Member text is not used to train our system or our providers' systems."] },
    { heading: "Service providers", paragraphs: ["One Big Talk uses Supabase, Stripe, Resend, PostHog, Sentry and Vercel to provide database, payment, email, analytics, error monitoring and hosting services. Drafting and scoring run on our proprietary system built on the analysis of top 10,000+ TEDx talks, together with our outside drafting provider. These providers process information as needed for the services they provide.", "We may also disclose information where required by law or where needed to protect the service, its users or others."] },
    { heading: "Cookies and authentication", paragraphs: ["One Big Talk uses strictly necessary authentication cookies set through Supabase SSR to keep you signed in, verify your session, and protect access to your account. Without these essential cookies, sign-in and member features cannot function.", "We do not use third-party advertising cookies."] },
    { heading: "Your choices and questions", paragraphs: ["You can cancel a paid subscription through the billing portal from your plan page. For questions or requests about your information, contact us at the support email below.", `One Big Talk is a product of ${COMPANY.name}, operated by ${COMPANY.operator}, ${COMPANY.hq}. Contact ${SUPPORT_EMAIL}.`] },
  ],
};

export const EARNINGS_DISCLAIMER: LegalDoc = {
  slug: "earnings-disclaimer",
  title: "Earnings Disclaimer",
  summary: "No promise of stage selection, speaking fees, or business outcomes.",
  isDraft: false,
  sections: [
    {
      heading: "No guarantee of speaking or income outcomes",
      paragraphs: [
        `${PRODUCT_NAME} provides software tools, preparation workflows, and optional written human reviews for people applying to and preparing for independently organized TEDx events. We do not promise that you will be selected for any stage, invited to speak, earn speaking fees, gain clients, receive media coverage, or achieve any business or income outcome.`,
        "Results vary. Selection decisions are made solely by independent event organizers and depend on your idea, preparation, application quality, organizer needs, event timing, and factors outside anyone's control.",
      ],
    },
    {
      heading: "Examples and stories",
      paragraphs: [
        "Stories, examples, or results shared by speakers, members, or reviewers on our website or in our materials reflect individual experiences. They are not typical results and are not a promise or prediction of your outcome.",
      ],
    },
    {
      heading: "Our access commitment",
      paragraphs: [
        "The only outcome commitment offered by One Big Talk is the 100 ready applications access extension described on the pricing page and in the app. That commitment provides continued free access to the software while you keep applying with ready applications every week; it is not a promise of stage selection, earnings, or business results.",
        "Any statement about what speaking could do for your career or business is an opinion about what is possible, not a promise.",
        `You are responsible for your own decisions, applications, and results. If you have questions, contact ${SUPPORT_EMAIL}.`,
      ],
    },
  ],
};

export const ETHICS: LegalDoc = {
  slug: "ethics",
  title: "Ethics Policy",
  summary: "The line this product will not cross.",
  isDraft: false,
  sections: [
    { heading: "We are independent of TED", paragraphs: [DISCLAIMER, "TEDx organizers are volunteers who run their events independently. We respect their rules and their time."] },
    { heading: "Coaching is fine. Paying for a stage is not.", paragraphs: [
      `${PRODUCT_NAME} sells preparation tools and written reviews. It never charges for, sells or guarantees a speaking slot, and nobody on our team can arrange one.`,
      "We do not broker introductions, contact organizers on your behalf, or submit applications for you. You write and send every application yourself.",
    ] },
    { heading: "Honest, original talks", paragraphs: [
      "Your talk must be your idea, in your words, from your own experience and work. We help you sharpen it. We do not write it for you to pass off as yours.",
      "Fact-check every claim. Do not invent stories, credentials or results, and do not tell another person's story without their consent.",
      "Organizers may ask how your application was written, and whether software helped. Tell them the truth. The authorship meter and authorship note in the app exist to help you do that.",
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
  slug: "how-our-system-works",
  title: "How our system works",
  summary: "What our system does in the product, and who is responsible.",
  isDraft: false,
  sections: [
    { heading: "What our system does", paragraphs: [
      `${PRODUCT_NAME} runs on our proprietary system built on the analysis of top 10,000+ TEDx talks. Our system is a drafting and feedback aid: generating idea options, scoring against a rubric, suggesting outlines and drafts, tailoring application text, and flagging claims to check. It only runs when you press a drafting or feedback button.`,
    ] },
    { heading: "Text only", paragraphs: [
      "The product works with text. It does not record or analyze your voice, face or video.",
    ] },
    { heading: "You own your work, and you are responsible for it", paragraphs: [
      "The ideas, scripts and applications are yours. A person, you, reviews, edits and approves everything before it is used. Nothing is submitted to anyone for you.",
      "Drafts from our system are labeled in the editor and in exports. The authorship meter shows the share of words you typed yourself, and you can export an authorship note for organizers who ask.",
      "Organizers may ask how an application was written, or may limit the use of drafting software. Check each organizer's rules and answer honestly.",
    ] },
    { heading: "Our system can be wrong", paragraphs: [
      "Our system can invent facts, sources and quotes. It does not replace fact-checking. You must verify every claim. We make no promise that what our system writes is accurate, original, or will lead to any result, including being chosen by an organizer.",
      "If our drafting provider is unavailable, your editors keep working and your work stays saved.",
    ] },
    { heading: "Your data and our system", paragraphs: [
      "Only the text needed for the action you request is sent to our drafting provider. See the Privacy Policy for how data is handled.",
      "Member text is not used to train our system or our providers' systems.",
      `For questions about your information, email ${SUPPORT_EMAIL}.`,
    ] },
    { heading: "Human review", paragraphs: [
      `The optional $${PRICING.addons.applicationReview} application and script reviews are written by a person on our team, not by our system.`,
    ] },
  ],
};

export const LEGAL_DOCS = [TERMS, PRIVACY, EARNINGS_DISCLAIMER, ETHICS, REFUNDS, AI_DISCLOSURE] as const;
