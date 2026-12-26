// Which value this browser tab last knew the server to hold for each application answer (ASTRA-6). Every save on blur
// sends it as `expected`; the database refuses the save (ANSWER_CONFLICT) when the stored answer is something else,
// so a tab that is behind cannot overwrite newer work without the member seeing it.
//
// The page's value is the starting point. A value saved from this tab replaces it at once, because the refreshed page
// arrives later and two saves of one field can overlap. When a refreshed page shows a value this tab did not save,
// another tab wrote it, and that becomes the known value. Pure functions on a plain object, so they are tested
// without a browser.

export interface KnownAnswers { server: Record<string, string>; saved: Record<string, string>; mine: Record<string, string[]> }

export function knownAnswers(server: Record<string, string> | null | undefined): KnownAnswers {
  return { server: { ...(server ?? {}) }, saved: {}, mine: {} };
}

/** The value to send as `expected` for this field. */
export function expectedAnswer(known: KnownAnswers, key: string): string {
  return known.saved[key] ?? known.server[key] ?? "";
}

/** A save from this tab succeeded. */
export function noteSaved(known: KnownAnswers, key: string, value: string): void {
  known.saved[key] = value;
  (known.mine[key] ??= []).push(value);
}

/** The page was refreshed. A changed field that is not an echo of this tab's own save was written elsewhere. */
export function noteServer(known: KnownAnswers, server: Record<string, string> | null | undefined): void {
  const next = { ...(server ?? {}) };
  for (const key of new Set([...Object.keys(known.server), ...Object.keys(next)])) {
    const after = next[key] ?? "";
    if ((known.server[key] ?? "") === after) continue;
    if (!(known.mine[key] ?? []).includes(after)) { delete known.saved[key]; delete known.mine[key]; }
  }
  known.server = next;
}
