// Wording for the "Suggest tags" result in the Curator Console.
// Kept apart from the server action so the client and the tests can share it.

const events = (n: number) => `${n} ${n === 1 ? "event" : "events"}`;

/** Shown when no suggestion could be made for any event. */
export function tagFailureText(failed: number) {
  return `Could not suggest tags: the AI step did not run for ${failed === 1 ? "the 1 event" : `any of the ${failed} events`} tried. Nothing was changed. Try again in a minute.`;
}

/** Shown when the run finished; says plainly when there was nothing to do or some events were missed. */
export function tagSuccessText(d: { tagged: number; tried: number; failed: number }) {
  if (d.tried === 0) return "Nothing to tag: every event with a theme already has tags.";
  if (d.tagged === 0) return `No tags fit the ${events(d.tried)} checked. Nothing was changed.`;
  const missed = d.failed > 0 ? ` ${events(d.failed)} could not be tagged; press the button again to retry.` : "";
  return `Suggested tags for ${events(d.tagged)}. Review and accept them below.${missed}`;
}
