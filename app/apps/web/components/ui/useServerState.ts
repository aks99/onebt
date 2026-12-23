"use client";
import { useState, type Dispatch, type SetStateAction } from "react";
import { fingerprint, mergeServerFields } from "@/lib/ui/serverState";

// Local editing state that follows the server. See lib/ui/serverState.ts for the why.

/** Whole-document editors with an explicit Save (outline, script, launch kit): when the server's document changes, show it. */
export function useServerState<T>(server: T): [T, Dispatch<SetStateAction<T>>] {
  const [value, setValue] = useState<T>(server);
  const print = fingerprint(server);
  const [seen, setSeen] = useState(print);
  if (print !== seen) { setSeen(print); setValue(server); }
  return [value, setValue];
}

/** Field-by-field editors that save on blur: only the fields the server changed are replaced. */
export function useServerFields(server: Record<string, string>): [Record<string, string>, Dispatch<SetStateAction<Record<string, string>>>] {
  const [value, setValue] = useState<Record<string, string>>(server);
  const [prev, setPrev] = useState<Record<string, string>>(server);
  if (prev !== server && fingerprint(prev) !== fingerprint(server)) { setValue((local) => mergeServerFields(local, prev, server)); setPrev(server); }
  return [value, setValue];
}
