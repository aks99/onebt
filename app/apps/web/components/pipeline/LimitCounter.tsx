import { counterText } from "@/lib/pipeline/limits";

// A counter that appears near the limit of an editor, so a long text is never a surprise when it is saved (A2-M9).
export function LimitCounter({ length, limit }: { length: number; limit: number }) {
  const c = counterText(length, limit);
  if (!c) return null;
  return <p role={c.over ? "alert" : "status"} className={`t-metadata tabular ${c.over ? "text-[var(--danger-text)]" : "text-[var(--text-muted)]"}`}>{c.text}</p>;
}
