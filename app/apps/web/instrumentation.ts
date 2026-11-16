import * as Sentry from "@sentry/nextjs";

// Next.js calls register() once per server start. Error tracking is loaded for the runtime in use.
export async function register() {
  if (process.env.NEXT_RUNTIME === "nodejs") await import("./sentry.server.config");
  if (process.env.NEXT_RUNTIME === "edge") await import("./sentry.edge.config");
}

// Errors thrown while rendering a page, running a server action or a route handler.
export const onRequestError = Sentry.captureRequestError;
