# Step 15: review faults fixed, emails, analytics, error tracking, landing page

Done 16 November 2026 on the owner's instruction. Blueprint v1.19 logs the decisions in Appendix C.

How it was checked: in a clone of `aks99/onebt` with dependencies installed and a local Postgres 16. After the last change: the acceptance script (nine checks), 185 unit tests, 269 database checks, `pnpm audit`, a production build, and the built app started and called over HTTP. Limits are in Section 6.

## 1. Faults fixed

| # | Fault (from the 16 Nov review) | Fix | Where |
|---|---|---|---|
| 1 | A script could not be finished: every section used one of the three monthly script drafts and 60 credits | One draft uses one script draft and 60 credits, however many sections it has. The allowance is tied to the draft's id. A section that names no draft is refused, so this cannot quietly return | `lib/ai/runAiAction.ts`, migration 18 (`allowance_scopes`, `consume_allowance_once`) |
| 2 | A failed generation still used up the allowance, while the banner said nothing was charged | A model error, an unusable output or the monthly cap gives back the allowance, the fair-use count and the credit reservation. Never below zero | `lib/ai/runAiAction.ts`, migration 18 (`refund_allowance`, `refund_fair_use`) |
| 3 | A draft in progress lived only in the browser | The draft is on the script row and saved after every section. The studio shows what is written and a "Continue writing (3 of 7 sections written)" button. Sections can be edited once the draft is complete | `app/(app)/write/actions.ts`, `lib/write/draft.ts`, `components/write/ScriptStudio.tsx`, migration 18 |
| 4 | A retry called the model and charged again | A script section's result is kept for two days under the draft id and section id. A retry returns the saved text: no model call, no charge | `lib/ai/deps.ts`, migration 18 (`ai_results`) |
| 5 | Deadline reminders would send nothing on hosted Supabase | Addresses are read through the auth admin API. The job reports how many members had no address | `lib/email/recipient.ts`, `app/api/cron/reminders/route.ts` |
| 6 | Members could land on "Not built yet. This screen arrives in build step 10 or later" | Unknown addresses show a plain not-found page. The after-launch card stays for the deferred Deliver screens | `app/(app)/[...later]/page.tsx`, `app/not-found.tsx` |

## 2. Emails

Six messages in `lib/email/templates.ts`, sent through `lib/email/notify.ts`. Plain text first, footer with the disclaimer, every send written to `email_log`.

| Email | When | How often |
|---|---|---|
| Welcome | First sign-in | Once per member |
| Trial ending | About a day before the 3-day trial ends (daily job) | Once per member. States the real number of founding seats, or $97 once they are gone |
| Plan purchased | Stripe confirms a plan checkout | On the event. Names the price paid, the period end, the 30-day refund window and the one promise |
| Payment failed | A renewal payment fails | At most once in three days, however many times Stripe retries |
| Plan ended | The membership is cancelled or unpaid | At most once in three days. Says the work is kept, and whether the founding price is held for 30 days |
| Review booked | One of the two $497 reviews is bought | On the event. Gives the due date. The application review is described as a review of the idea and the writing, never of the member's chances |

A mail failure never undoes a payment or blocks a sign-in. With no `RESEND_API_KEY` each message is logged as skipped, so nothing is lost in testing.

Not written: the weekly plan email, milestone messages and the 24-hour personal follow-up to qualified leads (that one is a person's email by design).

## 3. Analytics and error tracking

Both are off until their keys are set.

**PostHog.** Server events, sent after the response so no member waits: `signed_up`, `profile_saved`, `onboarding_completed`, `idea_locked`, `brief_saved`, `outline_finalized`, `script_drafted`, `script_locked`, `event_tracked`, `application_ready`, `application_sent`, `outcome_logged`, `run_logged`, `drill_completed`, `plan_upgraded`, `plan_ended`, `addon_purchased`, and `ai_action` (action, model, credits, whether it worked). Page views in the browser use no cookies, no session recording and no automatic capture.

**Sentry.** On the server and the middleware. Every category of personal data collection is switched off (user details, cookies, headers, bodies, query strings, AI inputs and outputs, database values, local variables), and a scrub step runs before anything is sent. Handled failures in AI actions, checkout and the Stripe webhook are reported with a place name and short labels. The browser library is not loaded: the error pages post the message, the page path and the digest to `/api/client-error`.

**The rule both follow:** nothing a member writes can leave the product. Event properties pass a filter that keeps numbers, yes or no and labels of 64 characters or fewer. Page addresses lose query strings and ids. This is tested.

New pages: `app/error.tsx`, `app/global-error.tsx`, `app/not-found.tsx`.

## 4. Landing page

`app/page.tsx`, screen S0.1: hero, four pillars, the seven-stage journey, honest numbers, what the product never does, the founding prices with the live seat count, the one promise, seven questions, who makes it. The disclaimer is in the footer of every page.

Every number is traced in a comment at the top of the file: prices, seats and trial limits from `lib/product.ts`; "786 applications" and "8 of 300+" from blueprint 2.2 (Odds); "3 to 7 months" from 2.2 (Timelines); seats left and open calls read live and hidden when they cannot be read or are zero. A claim that the first session takes about ten minutes was left out until the usability test supports it. The cohort line from the wireframe ("this month members sent N ready applications") waits for real members.

## 5. Acceptance checks

| Check | Result | Evidence |
|---|---|---|
| Acceptance script | pass | Nine PASS lines (`SKIP_DB=1`) |
| Unit tests | pass | 185 in 10 files (was 161). New: one draft one allowance, refunds on three kinds of failure, a refused section with no draft, draft continue and outline-change rules, six emails against the lint's own banned list, sending rules, webhook notices, analytics and error filters |
| Database suite | pass | 269 checks (was 258). New: once per draft, the fourth draft refused and nothing recorded, refund and its floor, saved results returned and expired, members refused on all of it |
| `pnpm audit` | pass | No known vulnerabilities, with the three new libraries |
| Production build | pass | All routes compile |
| Landing page | pass | 200; headline, pillars, numbers, prices, promise, questions and disclaimer present; no long dash or exclamation mark; counts hidden when the database is unreachable |
| Not-found page | pass | "That page is not here" |
| Browser error endpoint | pass | 200 with no DSN set; body capped at 2,000 bytes |

## 6. Limits of this check

- Nothing has run against hosted Supabase, Stripe, Resend, PostHog, Sentry or the Claude API. The first test deployment should send one of each email, one event and one test error.
- PostHog's and Sentry's documentation could not be opened during this step, so their setup follows the installed libraries' own type definitions. Both compile and build; neither has sent a real event yet.
- The database suite ran locally with the `vector` columns read as text (no pgvector here). GitHub Actions runs it on the real image.
- No screenshots were taken for this step. The landing page was checked by reading its rendered HTML.

## 7. Still open

1. No screen shows `linterRan`, so a member is not told when the fresh-idea check could not run.
2. Only script sections have saved results for retries. Other AI actions use a fresh key per press and rely on the button being disabled while it works.
3. A member can still create many rows; each is capped at 512 KB.
4. Prompt caching covers the short preamble only; the outline is resent for every section. No streaming.
5. The legal pages (terms, privacy, ethics, refund, AI disclosure) need the owner's text. The landing page links to none of them yet.
6. The marketing pages other than landing and pricing: how it works, the rubric page.
7. The weekly plan email and milestone messages.
8. The speaker-call data for the event catalogue, and every owner item in `build/11-acceptance/`.

## 8. Settings for deployment

In `.env.example`: `POSTHOG_KEY` and `NEXT_PUBLIC_POSTHOG_KEY` (the same project key), `POSTHOG_HOST`, `SENTRY_DSN`, plus `RATE_LIMIT_SALT` from step 14. `RESEND_API_KEY` and `EMAIL_FROM` for the emails. Apply migration 18 with the rest.

## 9. Decisions logged (Appendix C, v1.19)

Ten rows dated 2026-11-16: server-side drafts; one allowance per draft; refunds; saved results; the address lookup; the six emails; analytics; error tracking; the landing page; the not-found page.
