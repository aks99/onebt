"use client";
import Link from "next/link";
import { useState } from "react";
import { Button, Card } from "@onebigtalk/ui";
import { postPhase2b, type Celebration } from "@/lib/phase2b-client";

export function CelebrationBanner({ talkId, items }: { talkId: string; items: Celebration[] }) {
  const [hidden, setHidden] = useState<string[]>([]);
  const [error, setError] = useState<string | null>(null);
  const pendingItems = items.filter((c) => !hidden.includes(c.key));
  // Only the newest milestone is shown, so banners never stack above the next action. Dismissing it
  // also clears the older ones it was covering; they stay listed under Milestones on the Journey.
  const shown = pendingItems.slice(-1);
  const dismiss = async () => {
    setError(null);
    const keys = pendingItems.map((c) => c.key);
    setHidden((h) => [...h, ...keys]);
    const results = await Promise.all(keys.map((key) => postPhase2b({ kind: "celebration_dismiss", talkId, milestone_key: key })));
    const failed = keys.filter((_, i) => !results[i].ok);
    if (failed.length) {
      setHidden((h) => h.filter((k) => !failed.includes(k as typeof failed[number])));
      setError("Couldn't save that dismissal. Try again.");
    }
  };
  if (!shown.length && !error) return null;
  return (
    <section aria-label="Milestones" className="flex flex-col gap-2">
      {error && <p role="alert" className="t-compact text-[var(--danger,#b00020)]">{error}</p>}
      {shown.map((c) => (
        <Card key={c.key} milestone className="flex flex-col gap-2">
          <h2 className="t-title">{c.title}</h2>
          <p className="t-body text-[var(--text-secondary)]">{c.body}</p>
          <div className="flex flex-wrap items-center gap-3">
            <Link href={c.href} className="inline-flex h-11 items-center gap-2 rounded-[var(--radius)] border border-[var(--border-strong)] px-4 t-compact">{c.cta}<span aria-hidden="true">→</span></Link>
            <Button variant="ghost" className="min-h-11" onClick={() => dismiss()}>Dismiss</Button>
          </div>
        </Card>
      ))}
    </section>
  );
}
