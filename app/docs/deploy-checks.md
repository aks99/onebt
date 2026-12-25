# Checks around a deployment

What the code checks by itself, and what lives outside the repository and needs a person.

## Checked by the app

- **Settings.** On the live site the server names every missing setting once at start (log and Sentry), and Admin, Needs attention lists them with what each one breaks. The list is `apps/web/lib/config/env.ts`.
- **Checkout** stays closed on the live site while the Stripe key, the webhook secret or the database key is missing. Nothing is charged.
- **Prices.** Before the first checkout of a price, the server asks Stripe whether it is active, in USD, the advertised amount and the right renewal. A mismatch stops the checkout.
- **A replaced price.** Move its id to the setting of the same name with `_PREVIOUS`, so renewals of the members who have it are still recognised.
- **Preview roles** open only when `ENABLE_DEV_PREVIEW` is set and Vercel says the deployment is `preview` or `development`. Never set that flag for Production.

## Check by hand in Supabase

The login screen makes three promises that are kept by the Supabase project, not by this code. Authentication, then:

1. **Email templates, Magic Link and Confirm signup.** Both must contain the link `{{ .SiteURL }}/auth/confirm?token_hash={{ .TokenHash }}&type=email` and the code `{{ .Token }}`. Without the code, the box for typing it on the login screen is of no use.
2. **Sign-in email expiry:** 900 seconds. The screen says the link lasts 15 minutes.
3. **Rate limits:** five emails an hour for one address, and a sender name of One Big Talk.

Then ask for a login email, open its link on another device, and log in once with the code instead.

## Database

- `pnpm db:apply:local` applies every migration to an empty database. `pnpm db:test` does the same and runs every check, including an upgrade of existing records from migration 0037 and pairs of changes that arrive at the same moment.
- Two limits are deliberately soft. Members can file ten event reports in 24 hours, counted on reports that still exist. `app.merging_events` is a plain session setting that only `merge_events` turns on.
- Deploy the migration before the app that uses it.

## Still outside this list

An independent security assessment has not been done. Treat the automated checks above as checks, not as clearance.
