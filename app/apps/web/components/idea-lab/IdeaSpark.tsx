"use client";
import { useRef, useState, useTransition } from "react";
import { useRouter } from "next/navigation";
import { Button, CharCountField } from "@onebigtalk/ui";
import { Gate, gateFor } from "@/components/Gate";
import { generateIdeas, savePastedMaterial } from "@/app/(app)/find/idea-lab/actions";
import { PASTE_MINIMUM } from "@/lib/find/interview";
import { ErrorNote } from "@/components/ui/ErrorNote";
import { RESUME_HREF, freeIdeasLine } from "@/lib/access";
import { AiActionNote } from "@/components/ui/AiActionNote";

// S1.3 / S3.1 "Paste something": a bio, a book summary or a LinkedIn About, then one batch of five ideas.
// Loading shows a two-phase indicator with a Stop control (the request completes server-side; Stop only
// returns the member to the page). Error keeps the text.
// `plan` (P2-M7, P1-M1): "free" is a member on the free plan whose trial is over (one set of ideas in total, not one a month);
// "paused" is a paid plan that is paused (not a free member; `pausedText` is the sentence with the date). The button
// matches what the note says. Without it the member is on a plan with a monthly count, or in the trial.
export type IdeaPlan = { kind: "free"; used: boolean } | { kind: "paused"; pausedText: string };
export function IdeaSpark({ talkId, initialText = "", allowanceLeft, interviewHref, onDone, plan }: { talkId: string; initialText?: string; allowanceLeft: number | null; interviewHref: string; onDone?: () => void; plan?: IdeaPlan }) {
  const [text, setText] = useState(initialText);
  const [steer, setSteer] = useState("");
  const [phase, setPhase] = useState<"idle" | "reading" | "writing">("idle");
  const [error, setError] = useState<{ code: string; message: string } | null>(null);
  const [pending, start] = useTransition();
  const running = useRef(false);
  const stopped = useRef(false);
  const router = useRouter();
  // The free plan's one set, once used, and a paused plan: the button is off and the note says why.
  const blocked = plan?.kind === "paused" || (plan?.kind === "free" && plan.used);
  const canGo = text.trim().length >= PASTE_MINIMUM && !pending && !blocked;

  function go() {
    if (running.current) return;
    running.current = true;
    stopped.current = false;
    setError(null);
    start(async () => {
      setPhase("reading");
      const saved = await savePastedMaterial(talkId, text);
      if (stopped.current) { running.current = false; return; }
      if (!saved.ok) { setError(saved); setPhase("idle"); running.current = false; return; }
      setPhase("writing");
      const r = await generateIdeas(talkId, steer);
      if (stopped.current) { running.current = false; return; }
      setPhase("idle");
      if (!r.ok) { setError(r); running.current = false; return; }
      running.current = false;
      onDone?.(); router.refresh();
    });
  }

  return (
    <div className="flex flex-col gap-4">
      <CharCountField id="spark" label="Paste your bio, a book summary or your LinkedIn About" value={text} onChange={setText} minChars={PASTE_MINIMUM} maxChars={20000}
        hint="No audio or video, ever. You only type or paste text, and it is saved to your account." rows={8} className="min-h-[180px]" />
      <label className="flex flex-col gap-1 t-compact">
        <span className="text-[var(--text-secondary)]">Anything you want it to focus on? (optional)</span>
        <input value={steer} onChange={(e) => setSteer(e.target.value)} maxLength={200} placeholder="for example: ideas for hospital leaders, not patients"
          className="h-11 rounded-[var(--radius)] border border-[var(--input)] bg-[var(--surface)] px-3 t-body" />
      </label>
      {error && (gateFor(error.code, error.message, "Sets of ideas")
        ? <Gate {...gateFor(error.code, error.message, "Sets of ideas")!} onNotNow={() => setError(null)} />
        : <ErrorNote>{error.message} Your text is still here.</ErrorNote>)}
      <div className="flex flex-wrap items-center gap-3">
        <Button onClick={go} disabled={!canGo} loading={pending} loadingLabel={phase === "reading" ? "Reading what you wrote" : "Writing your five ideas"}>Draft five ideas with AI</Button>
        {pending && <Button variant="ghost" size="sm" onClick={() => { stopped.current = true; running.current = false; setPhase("idle"); router.refresh(); }}>Stop</Button>}
        {!pending && <a href={interviewHref} className="inline-flex min-h-11 items-center t-compact underline underline-offset-2">Or answer the eight prompts instead</a>}
      </div>
      {plan?.kind === "paused" && <p className="t-compact text-[var(--text-secondary)]">{plan.pausedText} <a href={RESUME_HREF} className="underline underline-offset-2">Resume your plan</a> to make more ideas.</p>}
      {plan?.kind === "free" && <p className="t-compact text-[var(--text-secondary)]">{freeIdeasLine(plan.used)}{plan.used && <> <a href="/pricing" className="underline underline-offset-2">See the plans</a>.</>}</p>}
      <AiActionNote>Takes about a minute. {plan ? "" : allowanceLeft === null ? "" : allowanceLeft === 0 ? "No more sets of ideas this month. " : `You have ${allowanceLeft} more ${allowanceLeft === 1 ? "set" : "sets"} of ideas this month. `}Your earlier ideas are kept.</AiActionNote>
    </div>
  );
}
