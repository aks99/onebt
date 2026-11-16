import * as Sentry from "@sentry/nextjs";

// Error tracking (Sentry). With no SENTRY_DSN nothing is sent. What is sent is the error and where it
// happened, never what the member wrote: request bodies, cookies, headers and query strings are removed
// before an event leaves the server (see scrub, used by the Sentry config files).

export function scrub<T extends { request?: any; user?: any; extra?: any; breadcrumbs?: any }>(event: T): T {
  if (event.request) {
    delete event.request.data; delete event.request.cookies; delete event.request.headers; delete event.request.query_string;
    if (typeof event.request.url === "string") event.request.url = event.request.url.split(/[?#]/)[0];
  }
  if (event.user) event.user = event.user.id ? { id: event.user.id } : undefined;
  if (Array.isArray(event.breadcrumbs)) event.breadcrumbs = event.breadcrumbs.map((b: any) => ({ ...b, data: undefined, message: typeof b.message === "string" ? b.message.slice(0, 120) : b.message }));
  return event;
}

// Report an error the code handled (a caught failure the member only saw as "That did not work").
// `where` names the place; `facts` are small labels such as an action key or an error code.
export function reportError(error: unknown, where: string, facts: Record<string, string | number | boolean | null | undefined> = {}): void {
  try {
    Sentry.withScope((scope) => {
      scope.setTag("where", where);
      for (const [k, v] of Object.entries(facts)) if (v !== null && v !== undefined && String(v).length <= 80) scope.setTag(k, String(v));
      Sentry.captureException(error instanceof Error ? error : new Error(String(error)));
    });
  } catch { /* error tracking never breaks the product */ }
}
