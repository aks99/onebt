"use client";
import Link from "next/link";
import { useState } from "react";
import { Button, Card } from "@onebigtalk/ui";
import { postPhase2b, type Celebration } from "@/lib/phase2b-client";

export function CelebrationBanner({ talkId, items }: { talkId: string; items: Celebration[] }) {
  const [hidden, setHidden] = useState<string[]>([]);
  const [error, setError] = useState<string | null>(null);
  const dismiss = async (key: string) => {
    setError(null);
    setHidden((h) => [...h, key]);
    const r = await postPhase2b({ kind: "celebration_dismiss", talkId, milestone_key: key });
    if (!r.ok) {
      setHidden((h) => h.filter((k) => k !== key));
      setError("Couldn't save that dismissal. Try again.");
    }
  };
  const shown = items.filter((c) => !hidden.includes(c.key));
  if (!shown.length && !error) return null;
  return (
    <section aria-label="Milestones" className="flex flex-col gap-2">
      {error && <p role="alert" className="t-compact text-[var(--danger,#b00020)]">{error}</p>}
      {shown.map((c) => (
        <Card key={c.key} milestone className="flex flex-col gap-2">
          <h2 className="t-title">{c.title}</h2>
          <p className="t-body text-[var(--text-secondary)]">{c.body}</p>
          <div className="flex flex-wrap items-center gap-3">
            <Link href={c.href} className="inline-flex h-11 items-center rounded-[var(--radius)] border border-[var(--border-strong)] px-4 t-compact">{c.cta}</Link>
            <Button variant="ghost" className="min-h-11" onClick={() => dismiss(c.key)}>Dismiss</Button>
          </div>
        </Card>
      ))}
    </section>
  );
}
