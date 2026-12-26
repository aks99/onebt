"use client";
import { useRouter } from "next/navigation";
import { Button } from "@onebigtalk/ui";

// A failed read is not an empty list (A2-M32). This offers the member another go at loading the same page.
export function TryAgain({ what, note }: { what: string; note?: string }) {
  const router = useRouter();
  return (
    <div role="alert" className="flex flex-col gap-2 rounded-[var(--radius)] border border-[var(--danger-text)] p-3 t-compact">
      <p>We could not load {what} just now. Nothing was lost or removed. This is a loading problem, not an empty list.{note ? ` ${note}` : ""}</p>
      <div><Button size="sm" variant="secondary" onClick={() => router.refresh()}>Try again</Button></div>
    </div>
  );
}
