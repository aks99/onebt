"use client";
import { useEffect, useRef, useState } from "react";
import { FieldAutosave, type SaveOutcome } from "@/lib/pipeline/autosave";
import { useUnsavedWarning } from "@/components/ui/useUnsavedWarning";

/**
 * Timed autosave for fields saved one at a time (P2-L8), like the Idea Brief's. Typing saves after a pause, leaving
 * a field saves at once, and the last words are sent when the tab is hidden or the screen goes away. While something
 * is typed but not saved the browser asks before the tab is closed (see useUnsavedWarning). The rules are in
 * lib/pipeline/autosave.ts. `save` is read at the moment of each save, so it always sees the current screen.
 */
export function useAutosave(save: (key: string, value: string) => Promise<SaveOutcome>, delayMs = 1500) {
  const saveRef = useRef(save);
  saveRef.current = save;
  const [, setTick] = useState(0);
  const saver = useRef<FieldAutosave | null>(null);
  if (!saver.current) saver.current = new FieldAutosave({ delayMs, save: (k, v) => saveRef.current(k, v), onChange: () => setTick((n) => n + 1) });
  const s = saver.current;
  useEffect(() => {
    const hide = () => { if (document.visibilityState === "hidden") void s.flushAll(); };
    const gone = () => { void s.flushAll(); };
    window.addEventListener("pagehide", gone);
    document.addEventListener("visibilitychange", hide);
    return () => { window.removeEventListener("pagehide", gone); document.removeEventListener("visibilitychange", hide); void s.flushAll(); s.dispose(); };
  }, [s]);
  const dirty = s.dirty();
  useUnsavedWarning(dirty);
  return { change: s.change.bind(s), flush: s.flush.bind(s), flushAll: s.flushAll.bind(s), confirmed: s.confirmed.bind(s), dirty, saving: s.saving(), failed: s.failed() };
}
