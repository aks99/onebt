# Step 14: security hardening, cut features removed, StageWorthy documents reviewed

Done 16 November 2026 on the owner's instruction, after the review in `build/13-optimization-review/`. Blueprint v1.18 logs every decision in Appendix C.

How it was checked: the changes were made in a clone of `aks99/onebt` (main), with the dependencies installed and a local Postgres 16 running. The unit tests, both typechecks, the copy, contrast, no-capture, prompt and eval-structure guards, `pnpm audit`, a production build and the database suite were all run after the last change. The built app was started and the hardened routes were called over HTTP. Limits of the check are in Section 6.

## 1. What was fixed

| # | Problem | Fix | Where |
|---|---|---|---|
| 1 | Next.js 15.5.0 and React 19.1.0 were open to the December 2025 remote code execution flaw and to later ones. `pnpm audit` reported 51 advisories (7 critical, 19 high) | Next.js 15.5.29, React and React DOM 19.1.10, Vitest 4.1.12, PostCSS 8.5.33, Supabase clients current, `sharp` and `yaml` overridden to patched releases. `pnpm audit` now reports nothing | `app/apps/web/package.json`, `app/packages/ui/package.json`, `app/package.json`, `app/pnpm-lock.yaml` |
| 2 | `/api/ai/idea_test` needed no login, had no rate limit and no size limit. Anyone could spend the Claude key | The Idea Test is off behind the flag `public_idea_test`. When switched on it takes 5 tries an hour per address and 300 a day site-wide, plain text only, 600 characters, a 4,000-byte body. With no limiter a public action is refused | `app/api/ai/[action]/route.ts`, `lib/ai/runAiAction.ts`, `lib/security/rateLimit.ts`, migration 16 |
| 3 | The same route let a logged-in member send any text to any prompt. Gates checked ids, not content, so the two-step writing rule could be skipped by a direct request | The route serves public actions only. Member actions run only as server actions that build the prompt from the member's saved rows | `app/api/ai/[action]/route.ts` |
| 4 | No size limit on any AI input | Every action has `maxInputChars` in the registry, checked before any allowance, credit or model call: 600 for the Idea Test, 6,000 to 30,000 for idea, pitch and application actions, 40,000 for outline, rubric, fact-check and beat map, 60,000 for a script section and an editing pass. An 18-minute script is about 16,000 characters | `packages/prompts/registry.json`, `lib/ai/runAiAction.ts` |
| 5 | A founding seat was taken when a checkout started, with no rollback and no limit per member. The public count could reach zero with nothing sold | A seat is sold when paid. A checkout holds one seat per member; a second click closes the earlier checkout and reuses the hold; a Stripe failure gives it back; holds older than 45 minutes free themselves; an old checkout expiring never frees a newer hold; a member with a plan cannot buy a second; when unsold seats are all held the buyer is asked to wait and is never charged $97. The public count is 30 minus seats sold. Six checkouts an hour per member | `lib/billing/checkout.ts`, `lib/billing/webhook.ts`, `lib/billing/deps.ts`, `app/api/billing/checkout/route.ts`, migration 16 |
| 6 | Seventeen database functions ran with the owner's rights, checked nobody, and were callable by visitors and members. A member could ask about another member's access or application count; a visitor could run catalogue maintenance | Functions that take a member id answer only for that member, an admin or the server. Maintenance and the duplicate finder answer curators, admins and the server. Server-only functions lost every other grant. Visitors keep one function, the seat count. A test fails if a new unchecked function is left open | migration 16, `tests/rls_and_gates.sql` |
| 7 | Login accepted any address as the page to go to next, including another site | Only a path on this site is accepted, in the login form and in the callback | `lib/security/safePath.ts`, `app/auth/callback/route.ts`, `app/(auth)/login/actions.ts` |
| 8 | `/dev/screens` and `/dev/components` were public on a deployment | They return 404 unless `ENABLE_DEV_PREVIEW=1`. They still work on a developer's machine | `app/dev/layout.tsx` |
| 9 | Only one security header was sent | No framing, HTTPS only, no content-type guessing, origin-only referrer, camera and microphone refused, no "powered by" header | `next.config.ts` |
| 10 | Stripe return addresses came from the request's host header | They use `NEXT_PUBLIC_SITE_URL` | `lib/security/safePath.ts`, checkout and portal routes |
| 11 | The email capture route had no size or rate limit | 2,000-byte body, 5 an hour per address, 1,000 a day site-wide | `app/api/public/email-capture/route.ts` |
| 12 | The scheduled routes compared the secret with a plain equality | Constant-time comparison; no secret set means no access | `lib/security/cron.ts` |
| 13 | A cell starting with `=`, `+`, `-` or `@` in the pipeline export would run as a formula in a spreadsheet | Such cells are written as text | `lib/pipeline/rules.ts` |
| 14 | When the linter failed, the result looked clean | The result carries `linterRan`. The screens do not show it yet (Section 5) | `lib/ai/runAiAction.ts` |
| 15 | Members write their own rows straight to the database, and most of their text columns had no length limit, so one row could store unlimited text | One member record cannot exceed 512 KB (a long script is about 40 KB). A trigger on every member-owned table refuses more | migration 16 |

Also done in this step, outside security:

- **The clinic is removed** (owner decision 16 Nov). Blueprint Section 9.3 is now the two paid text reviews; every clinic and community mention is gone from plans, navigation, Today, emails, metrics, team and the launch checklist; C1 and C2 are marked Delete in the decisions workbook, the CSV and `MVP-First-Release.md`; the clinic screen is out of the screen inventory; migration 17 drops the three unused clinic tables and the flag. Coach-only mode, peer rehearsal matching, office hours and the 1:1 call no longer appear in the body of the blueprint.
- **The StageWorthy plan, build spec and research report are reviewed**: `build/00-review/StageWorthy-Documents-Review.md`. Three small rules adopted, no new screens.
- **The rules are final as the folder states them** and the name One Big Talk is kept (Appendix C). `START-HERE.md`, `README.md` and `Handover-to-New-Account.md` are updated; Part 2 of the handover is the text to paste into the Claude Project's instructions.
- **The apper.io builder prompts are retired** and marked so at the top of each file.

## 2. Acceptance checks

| Check | Result | Evidence |
|---|---|---|
| `pnpm audit` | pass | "No known vulnerabilities found" (was 51 advisories) |
| Acceptance script, nine automated checks | pass | `bash scripts/acceptance.sh` with `SKIP_DB=1`: nine PASS lines |
| Unit tests | pass | 161 tests in 9 files (was 143 in 8). New: size limit, rate limit, flag, linter status, six checkout rules, safe redirects, rate-limit helpers, cron secret, CSV formulas |
| Database suite | pass | 258 checks, 0 failures (was 235). New: holds, paid seats, the held-seats refusal, stale holds, caller checks for member, admin, visitor and server, the rate limit, the record size cap, the open-function guard |
| Production build on the new framework | pass | `next build` completes; all routes compile |
| A member action through the API | refused | `POST /api/ai/script_section` returns 404 |
| The Idea Test with its flag off | refused | `POST /api/ai/idea_test` returns 404 `FEATURE_OFF` |
| An oversized body | refused | 5,000 characters returns 413 `INPUT_TOO_LARGE` |
| Login redirect to another site | refused | `/auth/callback?next=https://evil.example` stays on this site |
| Preview screens on a production build | hidden | `/dev/screens` and `/dev/components` return 404 |
| Security headers | present | Six headers on `/login`; no `X-Powered-By` |

## 3. Rules carried into code

- A public AI action needs three things before any model call: its flag on, a body under the size limit, and a caller under the rate limit. A limiter that cannot be reached refuses.
- Member AI actions exist only as server actions. The prompt text comes from the database.
- The seat number on the pricing page is 30 minus seats paid for. Nothing else moves it.
- Nobody is charged the regular price while an unsold founding seat is only held.
- A database function with the owner's rights names who may call it, or a test fails.
- Raw visitor addresses are never stored; rate limits use a salted hash.

## 4. New settings for deployment

Add to the host's environment (both are in `.env.example`):

- `RATE_LIMIT_SALT`: any long random string.
- `ENABLE_DEV_PREVIEW`: leave empty in production.

`NEXT_PUBLIC_SITE_URL` must be the real address before Stripe is used, because checkout return pages now use it. Apply migrations 16 and 17 with the rest. To open the public Idea Test later, build its page first, then switch `public_idea_test` on under Admin, AI settings.

## 5. Still open from the 16 November review (not part of this step)

These are code faults, not security faults. They should be fixed before any member uses the app.

1. A script cannot be finished: each section uses one of the three monthly script drafts, and 60 credits (`allowanceOncePer` in the registry is never read).
2. A failed generation still uses up the allowance, while the banner says nothing was charged.
3. Retries are not idempotent: every action sends a fresh key and the result cache does not survive between serverless calls.
4. A script draft in progress lives only in the browser until its last section is written.
5. The deadline reminder job reads `auth.users` through the data API, which hosted Supabase does not expose. Use the auth admin API.
6. No screen shows `linterRan` yet, so a member is not told when the fresh-idea check did not run.
7. A member can still create many rows. Each row is capped at 512 KB, but there is no limit on how many briefs, versions or notes one account stores.
8. No analytics or error tracking is installed. No legal pages exist. The landing page is a placeholder.
9. Prompt caching covers the short preamble only; the outline is resent uncached for every section.

## 6. Limits of this check

- Nothing has run against hosted Supabase, Stripe, Resend or the Claude API. The seat and rate-limit rules are tested against a local Postgres and against fakes.
- The local Postgres has no pgvector, so the database suite ran on a copy of the migrations with `vector(1024)` columns read as text. No migration in this step touches those columns. GitHub Actions runs the suite on the real pgvector image.
- The caller check treats a connection with no JWT claims as the server (migrations, scheduled jobs, the auth service creating a user). On hosted Supabase every browser request carries claims, so visitors and members are told apart. Confirm this on the first test project with one visitor call to `has_member_access`.
- The changes are in the owner's folder. They are not pushed to GitHub.

## 7. Folder housekeeping the owner can do in two minutes

The folder tools available in this session could add and replace files but not move or delete them.

- Delete the old blueprints at the top level, `TEDx-OS-Master-Blueprint-v1.md` to `v1.17.md`. Copies of v1.9 to v1.17 are in `blueprint-history/`; move the older ones there first if you want them kept.
- `TEDx-OS-Handoff-Prompt.md` is superseded by `START-HERE.md` and `Handover-to-New-Account.md`.
- `Chatgpt research docs/` is what the repository calls `external-reviews/`, and `sweta - TEDx-Engine-Rebuild-Plan.md` is what it calls `legacy/`. Rename and move if you want the folder to match.
- Keep `event database/` out of the public repository: it lists organizers by name.

## 8. Decisions logged (Appendix C, v1.18)

Fourteen rows dated 2026-11-16: the final rules; the name; the clinic; the cut features; the builder prompts; the framework versions; the API route; the Idea Test flag and limits; the input size limits; founding seats; the database caller checks; rate limits; the smaller hardening items; the StageWorthy review.
