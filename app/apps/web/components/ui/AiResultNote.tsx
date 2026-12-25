"use client";
import { Button, Card } from "@onebigtalk/ui";

// Shown after AI wrote a new version over one the member had: what changed, and a way back.
export function AiResultNote({ title, changed, notes, removed, onKeep, onGoBack, busy = false, children }: {
  title: string; changed?: string[]; notes?: string[]; removed?: string[]; onKeep: () => void; onGoBack?: () => void; busy?: boolean; children?: React.ReactNode;
}) {
  return (
    <Card data-ai-result className="flex flex-col gap-2 t-compact">
      <h2 className="t-section">{title}</h2>
      {children}
      {changed && <p>Changed sections: {changed.join(", ") || "none"}. This is a new version. The previous one is kept.</p>}
      {!!notes?.length && <ul className="list-disc pl-5">{notes.map((n, i) => <li key={i}>{n}</li>)}</ul>}
      {!!removed?.length && <p><strong>Removed:</strong> {removed.join("; ")}</p>}
      <div className="flex flex-wrap gap-2">
        <Button size="sm" onClick={onKeep}>Keep this version</Button>
        {onGoBack && <Button size="sm" variant="ghost" loading={busy} onClick={onGoBack}>Go back to the previous version</Button>}
      </div>
    </Card>
  );
}
