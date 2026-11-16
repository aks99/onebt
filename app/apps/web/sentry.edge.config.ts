import * as Sentry from "@sentry/nextjs";
import { scrub } from "@/lib/errors/report";

// Errors in the middleware (edge runtime). Off without SENTRY_DSN. No performance tracing, no personal data, member text removed.
Sentry.init({
  dsn: process.env.SENTRY_DSN,
  enabled: !!process.env.SENTRY_DSN,
  environment: process.env.VERCEL_ENV ?? process.env.NODE_ENV,
  tracesSampleRate: 0,
  // Collect nothing a member typed or sent: no user details, cookies, headers, bodies, query strings, AI text, database values or local variables.
  dataCollection: { userInfo: false, cookies: false, httpHeaders: false, httpBodies: [], urlQueryParams: false, graphQL: { document: false, variables: false }, genAI: { inputs: false, outputs: false }, mcp: { inputs: false, outputs: false }, databaseQueryData: false, queues: false, stackFrameVariables: false },
  beforeSend: (event) => scrub(event),
});
