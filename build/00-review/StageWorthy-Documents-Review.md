# Review of the StageWorthy documents (16 November 2026)

Reviewed: "StageWorthy: Master Project Plan and Complete Feature Set" (version 3.0, 22 September 2026), "StageWorthy: Build Specification for Lovable" (version 1.0, same date) and the research report "StageWorthy: Product Structure and Strategy for a Guided TEDx Platform" (PDF, about 6,000 words). All three were produced in another Claude account five weeks before blueprint v1.0 and before any of the owner's decisions of 31 October, 1 November and 16 November. They sat in the working folder without a review. The three ChatGPT documents in the same folder are byte-identical to the ones reviewed on 31 October (`External-Documents-Review.md`) and are not reviewed again.

Judged against blueprint v1.17, the ten non-negotiables in Section 0.3 and the owner's decisions. The result is blueprint v1.18: three small rules adopted, the rest already covered or declined for the reasons below. Nothing in these documents changes the first-release scope.

## 1. What the documents get right, and the blueprint already has

The frame is the same: an independent product with a neutral name and a disclaimer on every page; idea first, credentials second; never promise selection, never sell access, never submit for the member; fit before volume with a cap near five applications; every date with its source and its last-verified time; a closed call outranks any match score and the score is called fit, never odds; the organizer's AI policy switches drafting off; an authorship record; watch alerts; a verify queue with flag rules; claim statuses and an evidence check; measured pace feeding the word budget; publication states; a north-star metric counted in milestones with three-action activation; an organizer claim portal later; a public Idea Test and public event status pages; the first cohort as the interview panel; no in-house social scheduler; privacy by default with no training on member content.

Most of these reached the blueprint on 31 October through the third ChatGPT document, which the StageWorthy plan itself names as its strongest source.

## 2. Adopted in v1.18 (three rules, no new screens)

| # | Rule | Where it came from | Where it lives now | Why it earns its place |
|---|---|---|---|---|
| 1 | Whether a call is open is never behind the paywall. The free plan and the public page always show the verified status; the exact date, filters and alerts are the member features | Plan 7.3: "the free tier never hides whether an event is publicly accepting applications" | 10.4 | Keeps the product clear of selling a public fact as insider access. It matches what the app already does |
| 2 | Curation goes deep before it goes wide: speaker-call research and verification go first to Standard events in the United States, Canada, the United Kingdom, Australia and India | Plan Section 10 (a hand-curated pilot set) and the research report ("applying to the wrong format is a common rejection cause") | 12.5 | The 1 November workbook has 1,865 events and no call status for any of them; 62 percent are Youth or University events. A short verified list is worth more than a long unverified one |
| 3 | A false-open rate under 2 percent joins the data metrics: calls shown as open that were not | Plan Section 10, quality KPI | 14.3 | The most expensive error the product can make now has a number the curator owns |

## 3. Not adopted, and why

| Idea | Source | Reason |
|---|---|---|
| Browser recording, transcripts, delivery score, Compare Runs, movement and eye-line analysis, the intro-video recorder, the free "Baseline Rehearsal" upload, Deepgram and AssemblyAI | Plan 5.2 to 5.4; spec Sections 2 and 10 | Non-negotiable 7: text only. The practice timer, the drills and the typed self-review are the text-only form of the same goals |
| Pro at $29 a month or $249 a year, Studio at $79, Coach and Agency from $149, Enterprise | Plan 7.1 | Owner decision 31 Oct: one paid plan. Founding at $17, $77 and $147 for 30 seats, then $97 a month |
| 14-day reverse trial of the paid plan | Plan 0.11 | Owner decision 1 Nov: a 3-day trial limited to one idea and three events |
| Founding offer of 150 members at $199 a year with an included human review and a private cohort | Plan Section 12 | Owner decisions: 30 seats at the founding prices; no cohort, no community |
| Team access and collaborator seats | Plan 0.8, Studio tier | Declined on 31 Oct with the ChatGPT documents; one member, one Talk Record |
| Coach marketplace, booked sessions by video call, community cohorts | Plan 0.13, 0.14 | Owner decisions: no 1:1 call, no community, and from 16 Nov no clinic. Human help is the two $497 text reviews |
| "Stage Ready Review" at $499 with a 60-minute live rehearsal | Plan 7.2 | The live rehearsal is a call. The two text reviews at $497 stand |
| Signature Talk and Authority Concierge, $2,000 to $7,500, and the paid concierge pilot before any code | Plan 7.2, Section 11 | Done-for-you work belongs to GBP's Elite and Guided offers, which the owner keeps separate from this product (31 Oct). The app is built, so the pilot's purpose is served by the founding 30 interviews |
| Press release hand-off at $297 from inside Amplify | Plan 5.9 | Owner decision 31 Oct: no order bump and no cross-sell inside application or script flows. The one reverse path stays as written in 10.9 |
| A single Talk Readiness Score from 0 to 100 on the home screen | Plan 6.1 | Thirty-five of its hundred points come from recordings. A single number on the home screen also reads as odds, which the blueprint avoids; the Journey and the rubric levels already show what is done and what is next |
| Talk landing page on a subdomain or custom domain; Brand Asset Vault | Plan 0.6, 5.3 | The Speaker Page is a separate project that waits (owner decision 31 Oct). The profile already holds the bio and headshot the launch kit needs |
| Clip tools for the speaker's own footage, YouTube metadata helper | Plan 5.6, 5.8 | Footage tools sit outside a text-only product. The upload pack already carries titles and descriptions with the compliance check |
| Blue and gold design system | Spec Section 3 | The Ink and Ivory tokens are built, contrast-checked and in use |
| Lovable-first build with a contractor; Clerk or Auth0; React with Vite | Plan 8.2; report Section 8 | The coded Next.js and Supabase app exists and passes its checks. Owner decision 16 Nov: the builder prompts are not used |
| The "rejected once?" ad funnel aimed at people who posted a rejection | Plan Section 12 | Targeting a person at a low moment is outside the house voice ("we will care"), and paid acquisition is not in the launch plan (14.4) |
| Odds and volume figures: "200 to 800 applications for 10 to 15 slots", "1 in 80", "fewer than 20 percent contacted", "56,000 TEDx talks a year, 40 to 45 promoted" | Research report Section 4 | Not traced to Appendix A; some sources are marketing blogs. The blueprint's own figures (2.2) stand. None of these may appear in public copy unless a research note supports it |
| Model and speech-to-text price tables | Research report Section 7 | Out of date. The registry carries current Claude prices, checked against Anthropic's pricing page on 16 Nov |

## 4. Left for the owner (no change made)

1. **What the product is after the talk.** The plan's sharpest point: "TEDx is the wedge. Authority through ideas and speaking is the business." TED discourages repeat TEDx talks, so a member's need ends when the talk is published. The blueprint answers with Amplify and the twelve-month plan and defers the paid-stage pipeline (F4.10). At $97 a month for members after the first 30, this question matters more than it did at $17. A decision on the direction after launch would shape Phase 2.
2. **Deadline dates as a paid feature.** The plan would show free users the date as well as the status. The blueprint hides the date on the free plan as an upgrade trigger (10.4, owner-approved plan table). Rule 1 above protects the status; the date is a pricing choice that stays with the owner.
3. **Event types in the Event Finder.** The plan tags type clearly because the wrong format is a common reason for a no. The catalogue stores the type. A default view that shows Standard events first and keeps Youth, University, Salon and the other types under a filter is a small build item for after the security work.
4. **A weekly open-calls email.** The app captures addresses on the public page; no digest is written yet. It is the plan's cheapest lead magnet.

## 5. Cautions these documents raise that stay on record

- **Paid help that is specific to TEDx.** The plan marks this risk as critical and asks for a lawyer's review: TED treats services that charge to land a talk as illegitimate, and its license bars use of its marks for paid guidance on getting chosen. The blueprint's name, disclaimer and "never promise selection" rule cover most of it. The item closest to the line is the $497 human application review, which is a paid review of an application to a TEDx event. It is phased for after launch; its page copy should describe a review of the idea and the writing, never of the member's chances.
- **Automated collection from ted.com.** The plan asks that counsel review TED's terms first. The owner accepted this exposure on 31 October (12.5) and the mitigations there stand. Section 14.5 of the blueprint still lists "counsel review of marketing before launch" as a mitigation, while 12.5 records that no counsel review is commissioned; one of the two lines should be made true.
- **Save state everywhere.** Principle 8 of the plan: close the tab and nothing is lost. The script draft does not meet it yet. A draft in progress lives in the browser until its last section is written (found in the 16 November review, still open).

## 6. Files changed

`TEDx-OS-Master-Blueprint-v1.18.md` (10.4, 12.5, 14.3, Appendix C). This file. No code.
