// Editors keep a local copy of what the member is typing. router.refresh() and revalidatePath() keep that local
// copy alive, so when the server writes something new (an AI draft, a new version, fields filled from the Pitch
// Pack) the screen would go on showing the old text until a reload. These two rules decide when the local copy
// follows the server. Pure functions, so they are tested without a browser.

/** A stable fingerprint of a server value; two renders with the same content give the same string. */
export function fingerprint(value: unknown): string {
  return JSON.stringify(value ?? null);
}

/**
 * Field-by-field editors that save on blur (application answers, Pitch Pack blocks): take the server's value
 * only for the fields the server changed since the last render. A field the member is still typing in, and
 * the server has not touched, keeps what they typed.
 */
export function mergeServerFields(local: Record<string, string>, prevServer: Record<string, string>, nextServer: Record<string, string>): Record<string, string> {
  const out = { ...local };
  for (const key of new Set([...Object.keys(prevServer), ...Object.keys(nextServer)])) {
    const before = prevServer[key] ?? "", after = nextServer[key] ?? "";
    if (before !== after) out[key] = after;
  }
  return out;
}
