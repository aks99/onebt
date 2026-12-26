import * as Sentry from "@sentry/nextjs";
import { duplicatePriceSettings, isLiveProduction, missingSettings } from "@/lib/config/env";

// Next.js calls register() once per server start. Error tracking is loaded for the runtime in use.
export async function register() {
  if (process.env.NEXT_RUNTIME === "nodejs") await import("./sentry.server.config");
  if (process.env.NEXT_RUNTIME === "edge") await import("./sentry.edge.config");
  if (process.env.NEXT_RUNTIME === "nodejs") reportMissingSettings();
}

// Said once per server start, by name and never by value. It does not stop the server: a missing email key must not take
// the whole site down. The places that cannot work without a setting refuse on their own (lib/config/env.ts).
function reportMissingSettings() {
  if (!isLiveProduction()) return;
  const missing = missingSettings().map((s) => s.name);
  const twice = duplicatePriceSettings().map((names) => names.join(" = "));
  if (!missing.length && !twice.length) return;
  const text = [missing.length ? `Missing settings: ${missing.join(", ")}.` : "", twice.length ? `Settings with the same Stripe price: ${twice.join("; ")}.` : ""].filter(Boolean).join(" ");
  console.error(`[config] ${text}`);
  Sentry.captureMessage(text, "error");
}

// Errors thrown while rendering a page, running a server action or a route handler.
export const onRequestError = Sentry.captureRequestError;
