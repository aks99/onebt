"use client";
import { useCallback, useState } from "react";

/**
 * Runs a save that was triggered by leaving a field (blur), outside React's transition.
 *
 * Why: a blur fires on mouse-down, just before the click lands. If the save set the shared "pending"
 * flag, every button would turn busy (disabled) in between and the member's click on "Check readiness",
 * "Save" or "Track" would be swallowed. Saves started here never disable a button; `saving` is only
 * for a quiet "Saving…" note.
 */
export function useBlurSave() {
  const [count, setCount] = useState(0);
  const save = useCallback((work: () => Promise<void>) => {
    setCount((n) => n + 1);
    void work().catch(() => undefined).finally(() => setCount((n) => Math.max(0, n - 1)));
  }, []);
  return { saving: count > 0, save };
}
