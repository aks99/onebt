import { DISCLAIMER, PRICING, PRODUCT_NAME } from "@/lib/product";

// The five legal pages (step 15, decision 5B). Facts about the company come only from the Global Book Publishing
// about page (globalbookpublishing.com/about-us). Anything not in that source is marked VERIFY_TAG so the owner
// can approve it before launch. Drafts for owner review: not legal advice, not yet reviewed by counsel.

export const VERIFY_TAG = "[VERIFY BEFORE PUBLISH";
export const SUPPORT_EMAIL = "support@globalbookpublishing.com";
export const COMPANY = {
  name: "Global Book Publishing (GBP)",
  founded: 2017,
  hq: "Austin, Texas, United States",
  founders: "Ash Akshay Goel and Susmita Dutta",
  website: "globalbookpublishing.com",
} as const;

export const DRAFT_NOTICE = "Draft policy prepared for owner review. It is not final until the owner has approved it.";

export const LEGAL_LINKS = [
  { href: "/terms", label: "Terms of Service" },
  { href: "/privacy", label: "Privacy Policy" },
  { href: "/ethics", label: "Ethics Policy" },
  { href: "/refunds", label: "Refund Policy" },
  { href: "/ai-disclosure", label: "AI Disclosure" },
] as const;

export interface LegalSection { heading: string; paragraphs: string[] }
export interface LegalDoc { slug: string; title: string; summary: string; sections: LegalSection[] }

const operator = `${PRODUCT_NAME} is operated by ${COMPANY.name}, founded in ${COMPANY.founded} and headquartered in ${COMPANY.hq}. The co-founders are ${COMPANY.founders}. Website: ${COMPANY.website}. Support: ${SUPPORT_EMAIL}.`;
const entity = `${VERIFY_TAG}: the full legal entity name and registered mailing address of the operator. They are not in the company's public about page, so none is stated here.]`;
const governing = `${VERIFY_TAG}: governing law and venue for disputes. Counsel to confirm before launch.]`;

export const TERMS: LegalDoc = {
  slug: "terms",
  title: "Terms of Service",
  summary: `The rules for using ${PRODUCT_NAME}.`,
  sections: [
    { heading: "Who we are", paragraphs: [operator, `Legal entity and mailing address: ${entity}`] },
    { heading: "What the service is", paragraphs: [
      `${PRODUCT_NAME} is a text-only platform that helps you find an idea worth spreading, find independently organized TEDx events with open speaker applications, write your own applications and talk, and prepare to deliver it. Nothing is ever recorded: no audio, no video.`,
      `${PRODUCT_NAME} is not affiliated with TED Conferences, LLC. TEDx events are independently organized. ${DISCLAIMER}`,
    ] },
    { heading: "No promise of a stage", paragraphs: [
      "We do not guarantee that any organizer will choose you. Nobody can. Organizers decide, and we have no influence over their decisions.",
      "We do not broker, submit or send applications on your behalf, and we do not contact organizers for you. You review every application and submit it yourself on the organizer's own form.",
      "Our one promise is the 100-applications extension described on the pricing page. It is not a refund, and it is not a promise of selection.",
    ] },
    { heading: "Your account", paragraphs: [
      "You sign in with a magic link sent to your email address. You are responsible for keeping access to that mailbox and for what happens in your account. Give us accurate information.",
    ] },
    { heading: "Plans and payment", paragraphs: [
      `The free plan has no end date. New accounts get a ${PRICING.trial.days}-day trial of the member tools for one idea and three events, with no card.`,
      `Founding Member seats are limited to ${PRICING.founding.seats}. The founding price is $${PRICING.founding.monthly} a month, $${PRICING.founding.sixMonth} for six months or $${PRICING.founding.twelveMonth} for twelve months, and it is kept while the membership stays active. After the founding seats are taken, membership is $${PRICING.regular.monthly} a month.`,
      `Two optional human reviews, an application review and a script review, cost $${PRICING.addons.applicationReview} each, with written notes returned within ${PRICING.addons.slaBusinessDays} business days.`,
      "All prices are in US dollars. Payments are processed by Stripe. Taxes may be added where the law requires. You can cancel in two clicks under Me, Plan. Refunds are covered in the Refund Policy.",
    ] },
    { heading: "Your content", paragraphs: [
      "You own the ideas, briefs, outlines, scripts and applications you create. You give us only the permission we need to store them, show them to you, and send them to our AI provider to produce the suggestions you ask for.",
      "You are responsible for the truth of your claims, for any permission needed to tell other people's stories, and for fact-checking your script.",
    ] },
    { heading: "What you may not do", paragraphs: [
      "Do not use the product for pay-to-play: do not offer or buy a speaking slot, an introduction to an organizer, or a nomination for money. Anyone offering an organizer introduction for money loses the account.",
      "Do not submit work that is not yours, invent credentials or facts, scrape or automate submissions to organizers, attempt to bypass limits, or probe the service for weaknesses.",
      "We may suspend or close an account that breaks these terms.",
    ] },
    { heading: "Availability and liability", paragraphs: [
      "We work to keep the service available, but it is provided as is, and AI suggestions can be wrong. To the extent the law allows, we are not liable for indirect or consequential losses, including an application that is not chosen.",
      `Governing law and disputes: ${governing}`,
    ] },
    { heading: "Changes and contact", paragraphs: [
      "We will update these terms when the product changes and will show the date of the latest version. If a change is material, we will tell members by email.",
      `Questions: ${SUPPORT_EMAIL}.`,
    ] },
  ],
};

export const PRIVACY: LegalDoc = {
  slug: "privacy",
  title: "Privacy Policy",
  summary: "What we collect, why, and who handles it.",
  sections: [
    { heading: "Who is responsible", paragraphs: [operator, `Legal entity and mailing address: ${entity}`] },
    { heading: "What we collect", paragraphs: [
      "Account data: your email address and profile details you add. Work data: your ideas, briefs, outlines, scripts, applications, notes and practice logs. Billing data: handled by Stripe, so we never see or store your full card number. Usage data: pages viewed, features used and error reports, to keep the product working and improve it. Email capture: the address you leave on a public page and the consent text you agreed to.",
      "We do not collect recordings, audio, video or biometrics. The product is text only and does not ask for camera or microphone permission.",
    ] },
    { heading: "Why we use it", paragraphs: [
      "To provide the service you signed up for (the contract), to take payment, to send the transactional emails you need such as receipts, deadline reminders and plan notices, to keep the service secure, and to improve it. We send marketing email only where you have agreed to it.",
    ] },
    { heading: "AI processing", paragraphs: [
      "When you press an AI action, the text needed for that action is sent to our AI provider, Anthropic, to produce a draft or feedback. See the AI Disclosure for how this works. We ask our providers not to use your content for training their models and will confirm the exact terms before launch.",
      `${VERIFY_TAG}: confirm the data processing terms with each provider before publishing the sentence above.]`,
    ] },
    { heading: "Who else handles your data", paragraphs: [
      "We use service providers to run the product: Supabase (database and sign-in), Vercel (hosting), Stripe (payments), Resend (email), PostHog (product analytics), Sentry (error reports) and Anthropic (AI). They process data only to provide their service to us.",
    ] },
    { heading: "Organizer information", paragraphs: [
      "Our event list contains facts about independently organized TEDx events and publicly posted organizer contact details, collected outside the app and checked by a person. If you are an organizer and want your details corrected or removed, email us.",
    ] },
    { heading: "Your rights and choices", paragraphs: [
      "You can export your work and delete your account. You can ask us to access, correct or delete your data, or to stop marketing email, by writing to us. Wherever you live, we will treat a reasonable request as seriously as the law of your country requires.",
      "We keep your data while your account is open and delete it afterwards, except what we must keep for tax, fraud or legal reasons. Retention periods: [VERIFY BEFORE PUBLISH: owner to confirm exact retention periods.]",
    ] },
    { heading: "Security and transfers", paragraphs: [
      "Every member's data is separated at the database level, traffic uses HTTPS, and access is limited to what each person needs. No system is perfectly secure. We operate from the United States, so your data may be processed there.",
    ] },
    { heading: "Contact", paragraphs: [`Privacy questions and requests: ${SUPPORT_EMAIL}.`] },
  ],
};

export const ETHICS: LegalDoc = {
  slug: "ethics",
  title: "Ethics Policy",
  summary: "The line this product will not cross.",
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
  ],
};

export const REFUNDS: LegalDoc = {
  slug: "refunds",
  title: "Refund Policy",
  summary: "Trial, memberships and paid reviews.",
  sections: [
    { heading: "Free plan and trial", paragraphs: [
      `The free plan costs nothing. New accounts get a ${PRICING.trial.days}-day trial of the member tools, limited to ${PRICING.trial.ideas} idea and ${PRICING.trial.events} events, with no card. When the trial ends nothing is charged and your work stays on the free plan.`,
    ] },
    { heading: "Memberships", paragraphs: [
      "We refund your first membership purchase in full if you write to us within 30 days of paying. No conditions.",
      "Six-month and twelve-month plans are refundable pro rata in the first 30 days only. After that they are not refundable, but you can cancel to stop the next renewal and keep access to the end of the period you paid for.",
      `Founding Member pricing ($${PRICING.founding.monthly} a month, $${PRICING.founding.sixMonth} for six months, $${PRICING.founding.twelveMonth} for twelve months) is kept while your membership is active. If it lapses for more than 30 days, the founding price is lost.`,
      "Cancel in two clicks under Me, Plan. You can also pause for up to three months once a year.",
    ] },
    { heading: "Human reviews", paragraphs: [
      `The application review and the script review cost $${PRICING.addons.applicationReview} each. Written notes are returned within ${PRICING.addons.slaBusinessDays} business days. If we miss that date, write to us and we will refund the review.`,
      `Once the written review has been delivered it is not refundable, because the work is done. If a review is not useful, tell us and we will make it right. ${VERIFY_TAG}: owner to confirm the refund rule for delivered reviews.]`,
    ] },
    { heading: "Not a refund reason", paragraphs: [
      "An application not being chosen is not a ground for a refund, because nobody can promise selection. The 100-applications extension is a separate promise of extended access, not a refund.",
    ] },
    { heading: "How to ask", paragraphs: [
      `Email ${SUPPORT_EMAIL} from your account address. Refunds go back to the original payment method through Stripe in US dollars. Your bank decides how long it takes to appear.`,
    ] },
  ],
};

export const AI_DISCLOSURE: LegalDoc = {
  slug: "ai-disclosure",
  title: "AI Disclosure",
  summary: "How AI is used in the product, and who is responsible.",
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
    ] },
    { heading: "Human review", paragraphs: [
      `The optional $${PRICING.addons.applicationReview} application and script reviews are written by a person on our team, not by AI.`,
    ] },
  ],
};

export const LEGAL_DOCS = [TERMS, PRIVACY, ETHICS, REFUNDS, AI_DISCLOSURE] as const;
