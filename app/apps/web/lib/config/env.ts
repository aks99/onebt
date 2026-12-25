// The settings a live site needs. Pure and free of server-only imports, so the startup check, the routes, the admin page
// and the tests read one list. Values are never returned or logged, only names.

type Env = Record<string, string | undefined>;

export interface Setting { name: string; effect: string }

// What stops working without each one, in words for the owner.
export const REQUIRED_SETTINGS: Setting[] = [
  { name: "NEXT_PUBLIC_SITE_URL", effect: "Login emails and Stripe use the address Vercel gives the site instead of your own." },
  { name: "NEXT_PUBLIC_SUPABASE_URL", effect: "Nothing that needs the database works." },
  { name: "NEXT_PUBLIC_SUPABASE_ANON_KEY", effect: "Nobody can log in." },
  { name: "SUPABASE_SERVICE_ROLE_KEY", effect: "Purchases, emails and scheduled jobs cannot be recorded." },
  { name: "STRIPE_SECRET_KEY", effect: "Nobody can buy a plan or a review." },
  { name: "STRIPE_WEBHOOK_SECRET", effect: "Payments never turn into a membership, so checkout is closed." },
  { name: "STRIPE_PRICE_FOUNDING_MONTHLY", effect: "The founding monthly plan cannot be bought." },
  { name: "STRIPE_PRICE_FOUNDING_SIX_MONTH", effect: "The founding six-month plan cannot be bought." },
  { name: "STRIPE_PRICE_FOUNDING_TWELVE_MONTH", effect: "The founding twelve-month plan cannot be bought." },
  { name: "STRIPE_PRICE_REGULAR_MONTHLY", effect: "The regular monthly plan cannot be bought." },
  { name: "STRIPE_PRICE_ADDON_APPLICATION_REVIEW", effect: "The application review cannot be bought." },
  { name: "STRIPE_PRICE_ADDON_SCRIPT_REVIEW", effect: "The script review cannot be bought." },
  { name: "RESEND_API_KEY", effect: "No email is sent. Each one is only logged as skipped." },
  { name: "ANTHROPIC_API_KEY", effect: "No drafting or scoring tool works." },
  { name: "CRON_SECRET", effect: "Daily reminders and the weekly sheet sync are refused." },
  { name: "RATE_LIMIT_SALT", effect: "The scheduled-job secret or the database key is used to hide visitor addresses instead." },
];

const has = (env: Env, name: string) => !!env[name]?.trim();

/** The live site on Vercel. Local work, tests, builds elsewhere and preview deployments are never held to the full list. */
export function isLiveProduction(env: Env = process.env): boolean {
  return env.VERCEL_ENV === "production";
}

export function missingSettings(env: Env = process.env): Setting[] {
  return REQUIRED_SETTINGS.filter((s) => !has(env, s.name));
}

/** Two settings holding one Stripe price: whichever is listed first would win, and a buyer could get the wrong product. */
export function duplicatePriceSettings(env: Env = process.env): string[][] {
  const by = new Map<string, string[]>();
  for (const { name } of REQUIRED_SETTINGS) {
    if (name.startsWith("STRIPE_PRICE_") && has(env, name)) by.set(env[name]!.trim(), [...(by.get(env[name]!.trim()) ?? []), name]);
  }
  return [...by.values()].filter((names) => names.length > 1);
}

const originOf = (value: string | undefined) => { try { const u = new URL(value ?? ""); return /^https?:$/.test(u.protocol) ? u.origin : null; } catch { return null; } };

/**
 * The site's own address for links in emails. The configured address wins. On the live site the production domain Vercel
 * reports comes next, and with neither this throws: a login email that points at localhost is worse than an error the
 * team sees. Everywhere else the local address is used.
 */
export function siteUrl(env: Env = process.env): string {
  const configured = originOf(env.NEXT_PUBLIC_SITE_URL);
  if (configured) return configured;
  if (!isLiveProduction(env)) return "http://localhost:3000";
  const vercel = env.VERCEL_PROJECT_PRODUCTION_URL ? originOf(`https://${env.VERCEL_PROJECT_PRODUCTION_URL}`) : null;
  if (vercel) return vercel;
  throw new Error("NEXT_PUBLIC_SITE_URL is not set");
}

/** The names of the settings a payment cannot do without, that are missing on the live site. Empty anywhere else. */
export function missingForCheckout(env: Env = process.env): string[] {
  if (!isLiveProduction(env)) return [];
  return ["STRIPE_SECRET_KEY", "STRIPE_WEBHOOK_SECRET", "SUPABASE_SERVICE_ROLE_KEY"].filter((n) => !has(env, n));
}
