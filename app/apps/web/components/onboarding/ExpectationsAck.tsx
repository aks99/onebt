"use client";
import { useState, useTransition } from "react";
import { useRouter } from "next/navigation";
import { Button } from "@onebigtalk/ui";
import { ErrorNote } from "@/components/ui/ErrorNote";
import type { ActionResult } from "@/app/(app)/find/idea-lab/actions";
import type { OnboardingLanding } from "@/lib/onboarding/landing";

export function ExpectationsAck({ action, landing }: { action: () => Promise<ActionResult>; landing: OnboardingLanding }) {
  const [message, setMessage] = useState<string | null>(null);
  const [pending, start] = useTransition();
  const router = useRouter();
  return <div className="flex flex-col gap-2">
    <Button loading={pending} onClick={() => start(async () => { setMessage(null); const result = await action(); if (!result.ok) setMessage(result.message); else router.push(landing); })}>I understand, show me my journey</Button>
    {message && <ErrorNote>{message}</ErrorNote>}
  </div>;
}
