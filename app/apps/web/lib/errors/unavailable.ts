// An export or feed whose data could not be read answers 503, never an empty file (ASTRA-36). A calendar app or a
// browser must be able to tell "nothing to show" (200 with an empty file) from "could not read it" (try again later),
// and must not cache the failure.
export function exportUnavailable(retryAfterSeconds = 300): Response {
  return new Response("This export could not be read right now. Nothing is wrong with your data. Try again in a few minutes.", {
    status: 503,
    headers: { "content-type": "text/plain; charset=utf-8", "cache-control": "no-store", "retry-after": String(retryAfterSeconds) },
  });
}
