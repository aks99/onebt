// Editors keep a local copy of what the member is typing. router.refresh() and revalidatePath() keep that local
// copy alive, so when the server writes something new (an AI draft, a new version, fields filled from the Pitch
// Pack) the screen would go on showing the old text until a reload. These two rules decide when the local copy
// follows the server. Pure functions, so they are tested without a browser.

/** A stable fingerprint of a server value; two renders with the same content give the same string. */
export function fingerprint(value: unknown): string {
  return JSON.stringify(value ?? null);
}

/**
 * Stands in for a generation id when the draft on screen came from the server with the page, so "Regenerate" after a
 * reload asks for a new draft and not for the one saved two days ago. A short mark of the saved content: the same
 * content gives the same mark, so a repeated request is still answered from the saved result. Null when there is
 * nothing saved to replace: a draft that was generated and lost is then handed back at no charge.
 */
export function savedMark(value: readonly unknown[] | Record<string, unknown> | string | null | undefined): string | null {
  if (!value || (Array.isArray(value) || typeof value === "string" ? value.length === 0 : Object.keys(value).length === 0)) return null;
  // cyrb53: 53 bits, no dependency. Not a secret; it only has to differ when the content does.
  const text = fingerprint(value);
  let a = 0xdeadbeef, b = 0x41c6ce57;
  for (let i = 0; i < text.length; i++) { const c = text.charCodeAt(i); a = Math.imul(a ^ c, 2654435761); b = Math.imul(b ^ c, 1597334677); }
  a = Math.imul(a ^ (a >>> 16), 2246822507) ^ Math.imul(b ^ (b >>> 13), 3266489909);
  b = Math.imul(b ^ (b >>> 16), 2246822507) ^ Math.imul(a ^ (a >>> 13), 3266489909);
  return `saved:${(4294967296 * (2097151 & b) + (a >>> 0)).toString(36)}`;
}

/**
 * Field-by-field editors that save on blur (application answers, Pitch Pack blocks, dates and notes): take the
 * server's value only for the fields the server changed since the last render. A field the member is still typing
 * in, and the server has not touched, keeps what they typed.
 *
 * `sent` lists, per field, the values this tab itself has asked the server to save. When the server's new value is
 * one of those, the change is only this tab's own earlier save coming back. If the member has typed more in that
 * field since, the newer text stays on screen (Codex audit, finding 27): a note saved on blur, edited again while
 * the save was on its way, is not put back to the saved text when the page refreshes. A value this tab never sent
 * (an AI draft, a fill from the Pitch Pack, another tab) still replaces the local text, as before.
 */
export function mergeServerFields(local: Record<string, string>, prevServer: Record<string, string>, nextServer: Record<string, string>, sent: Record<string, readonly string[]> = {}): Record<string, string> {
  const out = { ...local };
  for (const key of new Set([...Object.keys(prevServer), ...Object.keys(nextServer)])) {
    const before = prevServer[key] ?? "", after = nextServer[key] ?? "";
    if (before === after) continue;
    const mine = local[key] ?? "";
    if (mine !== before && mine !== after && (sent[key] ?? []).includes(after)) continue;
    out[key] = after;
  }
  return out;
}

/** How many of a field's own saves are remembered for the echo check above. */
export const SENT_VALUES_KEPT = 20;

/** Records that this tab asked the server to save `value` for `key`. Returns the same object, for a ref. */
export function noteSentValue(sent: Record<string, string[]>, key: string, value: string): Record<string, string[]> {
  const list = (sent[key] ??= []);
  if (list[list.length - 1] !== value) list.push(value);
  if (list.length > SENT_VALUES_KEPT) list.splice(0, list.length - SENT_VALUES_KEPT);
  return sent;
}
