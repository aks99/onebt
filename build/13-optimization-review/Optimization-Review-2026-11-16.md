# One Big Talk: status and optimization review

Written 16 November 2026. Scope: everything in `G:\TEDx OS` and the repository it mirrors (`aks99/onebt`, last commit 1 November 2026).

How this was checked: the status files, blueprint v1.17, the acceptance report, the newest prompt file and the event workbook were read from the folder. The code was read from a fresh clone of the repository; seventeen files compared between folder and repository were identical. The test suite was not re-run in this review (running repository code was blocked in the review workspace), so the code findings below come from reading the code, with file references. Nothing has been deployed, so no live behaviour was observed.

## 1. Where the work stands

- Blueprint v1.17, runbook steps 1 to 12 marked done, all on 1 November. About 10,400 lines of TypeScript, 15 migrations, 25 prompts, 240 eval fixtures.
- No change in the repository since 1 November. The only newer file is `build/00-prompts/apper-io-build-prompt1.md` (4 November), which exists in the folder only.
- Not started: deployment, marketing site, legal pages, analytics. The owner list in `build/11-acceptance/` is unchanged.
- The app has never run against real Supabase, Stripe, Resend, Google Sheets or the Claude API. Unit tests use injected fakes and the database tests use a local auth shim. "All green" means the rules are coded, not that the product works end to end.

## 2. Decisions that shape everything else (owner)

**2.1 The price after seat 30.** The founding offer caps at 30 members ($17, $77, $147). Member 31 pays $97 a month with no six or twelve month option. The blueprint's business case was written for a $17 volume product and was not re-run:
- Section 1.5 still targets 500 paying members at month 6 with $14 blended revenue per member and $7K MRR. Thirty founding seats on the monthly plan earn at most $510 a month.
- Section 10.1 calls the product "priced like a book" and names longer terms as the retention lever. At $97 monthly only, both stop being true for every buyer after the first 30.
- Section 10.8 and 14.5 (acquisition under $25 per member, no sales effort) assume $17.
Needed: the six and twelve month regular prices, and one pass through Sections 1.4, 1.5, 10.1, 10.8, 12.9 and 14.3 with the real price ladder.

**2.2 The one promise against the supply.** The promise needs 100 ready applications. The plan allows 15 tailored applications a month and five active drafts, so 100 takes seven months at best. The catalogue holds 116 standard events in the US, Canada, UK and Australia for the next six months, and no speaker-call status for any of them (Section 4). The shared preamble (rule R3) also tells the AI that "seeking many TEDx stages" and "mass pitches" are not a fit. A promise that can rarely be reached, and that rewards volume the product's own rules discourage, is worth a second look before it goes on a public page.

**2.3 One build track.** There are two: the coded Next.js and Supabase app in the repository, and the builder prompts for apper.io and ezsite.ai, the newest written three days after the code was finished. They will drift apart. Pick one and retire the other in writing (Appendix C).

**2.4 Name clearance before copy.** The blueprint records a caution: "The Big Talk Academy" is an existing speaker-coaching brand. The name sits in one code constant, but it is also the domain, the repository and every document. Clear it before the marketing site is written.

## 3. Sources of truth are out of step

- **The Claude Project instructions are an old version.** They name blueprint v1.2, "Stage OS" as placeholder, a 7-day trial, no seat limit, and the joint credential "5X TEDx Speakers". The folder says v1.17, One Big Talk, a 3-day trial limited to one idea and three events, 30 seats then $97, and "10X TEDx Speakers". Every new session starts from the wrong rules. Fix: paste Part 2 of `Handover-to-New-Account.md` into the Project. Please also confirm which credential line is correct.
- **The folder does not mirror the repository.** In the folder only: `event database/` (the workbook and its build script), `apper-io-build-prompt1.md`, two StageWorthy documents and a deep-research PDF. The folder has `Chatgpt research docs/` where the repository has `external-reviews/`; the folder has no `legacy/`; all eighteen blueprint versions sit in the folder root while `blueprint-history/` holds only v1.9 to v1.16.
- **The StageWorthy plan and Lovable build spec (dated 22 September) were never reviewed.** `External-Documents-Review.md` and the blueprint do not mention them. They include recording features, different pricing and a different name, so they should be reviewed and marked as history, or removed from the working folder.
- **Blueprint v1.17 still sells things that were cut.** Section 1.4 lists a monthly live clinic in the Founding plan; 1.3 lists the prompter, run log, event-day kit and cohort stats; 10.1 names "the community" as a retention lever; 10.4 and 10.7 use the clinic as an upgrade trigger and a week-one mechanism; 14.6 requires "the first clinic scheduled". The apper.io prompt tells a builder to read this file as the source of truth.
- **The acceptance report overstates one item.** It says routes exist for the legal footer links. There are no such routes and no such links in the code.

## 4. Event data: the largest product gap

The workbook (`event database/TEDx-Events-Next-6-Months.xlsx`, read 1 November) has 1,865 events. Field coverage:

| Field the Event Finder depends on | Rows filled |
|---|---|
| Speaker-call status, deadline, application form link | 0 (not collected; the workbook says "crawler Phase 3") |
| Theme | 2 (0.1%) |
| Latitude and longitude, timezone | 0 |
| Organizer website | 193 (10.3%) |
| Curator verified | 0 |

- Event types: 625 youth, 537 university, 464 standard, 106 salon, 133 other. Youth and university events are mostly closed to outside experts.
- In the four core countries: 469 events, 116 standard, and 31 of those have a website on file. India: 250 events, 23 standard.
- 279 events have already taken place. The data is 15 days old against a 14-day freshness rule.

The thesis in Section 1.3 puts "a verified database of open calls with theme tags, deadlines and why you match" first. Today the catalogue cannot say which events are taking applications, and matching in the code is word overlap on themes that are missing. The launch condition of 300 verified events is not close.

Suggested change: stop widening and go deep. Run the speaker-call research on the standard events in the core countries and India first (about 140), record call status, deadline, form link and theme with the source link, and have the curator verify those. A list of 40 to 60 verified open calls is worth more than 1,865 rows nobody can act on.

## 5. Code: fix before any member touches it

Each item was confirmed by reading the code.

1. **A script cannot be finished.** Every section call consumes one of the three monthly script drafts. The registry declares `allowanceOncePer: "script_version"` but nothing reads it (`packages/prompts/registry.json` line 17; `lib/ai/runAiAction.ts` step 4; `write/actions.ts` line 176). A member would be stopped after the third section. Credits have the same problem: 60 per section, where the blueprint says 60 per draft.
2. **Failed generations still use up the allowance.** The allowance is consumed before the model call; on failure only the credit reservation is released (`runAiAction.ts` steps 4 to 6; `0008_billing_functions.sql`). The banner says "You weren't charged a credit", which the member will read as untrue.
3. **Retries are not idempotent.** Every server action sends a fresh random key; the result cache is an in-process map that does not survive between serverless calls; `reserve_credits` returns the existing row but its status is never checked. A retry calls the model again and consumes the allowance again.
4. **A half-written script lives only in the browser.** `writeNextSection` saves a version only when every section is done. Closing the tab loses sections already paid for.
5. **Founding seats can leak.** The seat is taken before the Stripe session is created, with no rollback if Stripe errors and no limit per member (`lib/billing/checkout.ts`; `claim_founding_seat`). Each click holds a seat for 30 minutes. The public count can read zero with no seats sold, which breaks the "true count" rule.
6. **Deadline reminders will likely send nothing on hosted Supabase.** The cron route reads `auth.users` through the data API (`api/cron/reminders/route.ts` line 19), and that schema is not exposed there. Rows with no email are skipped silently. Use the auth admin API and test on a real project.
7. **The linter fails open.** If the lint call errors, the output is returned with no flags and no sign the fresh-idea check did not run.

## 6. Security

1. **Upgrade Next.js and React now.** The app is pinned to Next.js 15.5.0 and React 19.1.0. Both are in the range of the December 2025 remote code execution flaw in React Server Components (CVE-2025-55182 and CVE-2025-66478, severity 10 of 10). Patched lines are Next.js 15.5.7 and React 19.1.2 or later; take the newest 15.5 patch, since follow-on fixes came after. Sources: https://nextjs.org/blog/CVE-2025-66478 and https://vercel.com/react2shell
2. **An open AI endpoint.** `POST /api/ai/idea_test` needs no login, has no rate limit and no input length limit, and no page uses it yet. Anyone can spend the Claude key. Switch it off until the public Idea Test page exists, then add a limit per address.
3. **The two-step writing rule can be bypassed through the API.** `/api/ai/[action]` checks gates from ids but takes the prompt text (`vars`) from the browser. A member with any final outline can send any text to the script prompt. The server actions already build the text from the database; make the route do the same or remove it.
4. **`/dev/screens` and `/dev/components` are public** in production. Gate them by environment.
5. **No size limits on any AI input**, and the email capture route has no rate limit.

The database layer is the strongest part of the build: row-level security on member tables, admin functions that assert the role and write to the audit log, money functions limited to the service role.

## 7. AI quality and cost

- **No prompt has met a model.** The 240 fixtures were checked for structure only. The prompts are 400 to 1,700 characters each and untested. This is the product's core, so the first paid action after setting the API key should be the eval run, then a round of prompt work: member material wrapped in tags, one or two worked examples per drafting prompt, and the missing-data cases.
- **The caching the cost model assumes is not happening.** The cache marker sits on the short shared preamble only; the outline and all prior sections are resent uncached in the user turn for every section. Move the outline into the cached block and confirm cache reads in the usage log.
- **No streaming.** The blueprint sets a first token under two seconds; the code waits for the whole section.
- **The cost cap pauses instead of stepping down** to Haiku first, as Section 10.3 describes.
- Model prices in the registry match Anthropic's pricing page as of today ($2 and $10 for Sonnet 5.5, $0.10 and $0.50 for Haiku 5.5 per million tokens). Source: https://platform.claude.com/docs/en/about-claude/pricing

## 8. What a visitor and a member would see

- The landing page is a short placeholder with no button, no navigation and no path to sign up.
- No terms, privacy, ethics, refund or AI disclosure pages, and no routes for them. All are on the binding launch checklist.
- Any unbuilt or mistyped member address shows "Not built yet. This screen arrives in build step 10 or later."
- No error, loading or not-found pages; no robots file or sitemap.
- The README and blueprint name Tiptap, shadcn/ui, PostHog and Sentry. None is installed. Either add them or correct the documents.
- The only email in the code is the deadline reminder. Onboarding, payment failure and the 24-hour personal follow-up are not written.

## 9. Measurement

There is no analytics or error tracking code. The north-star metric, the activation targets in 14.3, the 12-minute usability test and the 90-day outcomes report all need events that are not being recorded. Add PostHog and Sentry before the first outside user, with the product events listed in Section 12.10.

## 10. Suggested order

1. Owner decisions: build track, regular six and twelve month prices, the promise wording, the credential line. Update the Project instructions the same day.
2. Tidy the sources: sync folder and repository, review or archive the StageWorthy files, clean the cut features out of the blueprint, save as v1.18 with Appendix C entries.
3. Security upgrade and the seven code fixes in Section 5, each with a test that would have caught it.
4. Deploy to a test Supabase and Vercel project. Run the evals with a key, one Stripe test purchase per period, one sheet sync, one reminder run. Expect a round of integration fixes.
5. Event data: speaker calls for the standard events in the core countries, verified by the curator.
6. Landing page, legal pages, analytics, the three missing emails.
7. The 8-person usability test, then open the 30 seats.

Items 3 to 6 can run in parallel once item 1 is settled.
