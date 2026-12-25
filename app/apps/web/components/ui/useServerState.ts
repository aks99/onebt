"use client";
import { useCallback, useRef, useState, type Dispatch, type SetStateAction } from "react";
import { fingerprint, mergeServerFields, noteSentValue } from "@/lib/ui/serverState";

// Local editing state that follows the server. See lib/ui/serverState.ts for the why.

/**
 * Whole-document editors with an explicit Save (outline, script, launch kit): when the server's document changes, show it.
 * `version` is for editors that show one saved version at a time: the text belongs to that version, so when the page
 * shows another version the text starts again from that version's saved text, even if the two versions hold the same text.
 * `dirty`: the member has typed text that is not saved. A new value from the server for the same version does not replace it.
 */
export function useServerState<T>(server: T, version?: string | null, opts: { dirty?: boolean } = {}): [T, Dispatch<SetStateAction<T>>] {
  const [value, setValue] = useState<T>(server);
  const print = fingerprint([version ?? null, server]);
  const [seen, setSeen] = useState(print);
  const [seenVersion, setSeenVersion] = useState(version ?? null);
  if (print !== seen) {
    setSeen(print); setSeenVersion(version ?? null);
    // Text the member typed that is not saved yet is newer than anything the server sent for the same version: it stays
    // (A2-H2). Another version, or a screen with nothing unsaved, takes the server's text as before.
    if (!(opts.dirty && (version ?? null) === seenVersion)) setValue(server);
  }
  return [value, setValue];
}

/**
 * Runs `reset` when the version an editor shows changes (never on the first render). The editor stays the same
 * component: a draft being written section by section moves through several versions, and its progress must survive.
 * What must not survive is what belonged to the version left behind: the unsaved flag, a typed reason, old notes.
 */
export function useOnVersionChange(version: string | null, reset: () => void): void {
  const [seen, setSeen] = useState(version);
  if (seen !== version) { setSeen(version); reset(); }
}

/**
 * Field-by-field editors that save on blur: only the fields the server changed are replaced. The third value,
 * `noteSent(key, value)`, is called when a save of that field is sent: if the member goes on typing in the field
 * before the saved value comes back with a refresh, the newer text is kept (see mergeServerFields).
 */
export function useServerFields(server: Record<string, string>): [Record<string, string>, Dispatch<SetStateAction<Record<string, string>>>, (key: string, value: string) => void] {
  const [value, setValue] = useState<Record<string, string>>(server);
  const [prev, setPrev] = useState<Record<string, string>>(server);
  const sent = useRef<Record<string, string[]>>({});
  const noteSent = useCallback((key: string, text: string) => { noteSentValue(sent.current, key, text); }, []);
  if (prev !== server && fingerprint(prev) !== fingerprint(server)) { const mine = sent.current; setValue((local) => mergeServerFields(local, prev, server, mine)); setPrev(server); }
  return [value, setValue, noteSent];
}
