import Link from "next/link";
import { redirect } from "next/navigation";
import { AllowanceMeter, Card } from "@onebigtalk/ui";
import { currentUser, supabaseServer } from "@/lib/supabase/server";
import { currentTalk } from "@/lib/talks";
import { readAllowances } from "@/lib/allowances";
import { pausedSentence, readPlanState } from "@/lib/access";
import { IdeaSpark, type IdeaPlan } from "@/components/idea-lab/IdeaSpark";
import { IdeaGrid, type IdeaRow } from "@/components/idea-lab/IdeaGrid";
import { interviewProgress } from "@/lib/find/interview";
import { WhatToDo } from "@/components/ui/WhatToDo";
import { StepFooter } from "@/components/ui/StepFooter";

export const dynamic = "force-dynamic";
// The server actions this page hosts call the model (up to a minute).
export const maxDuration = 60;

// S3.1 Idea Lab home: ideas for this talk, generate more, lock one, compare two.
export default async function IdeaLabPage({ searchParams }: { searchParams: Promise<{ compare?: string }> }) {
  const user = await currentUser();
  if (!user) redirect("/login?next=/find/idea-lab");
  const talk = await currentTalk(user.id);
  if (!talk) redirect("/onboarding");
  const sb = await supabaseServer();
  const sp = await searchParams;
  const [{ data: ideas }, { data: dossier }, { rows, resetsOn, freePlan }, planState] = await Promise.all([
    sb.from("ideas").select("id, talk_id, status, title_working, throughline, score, source, created_at, batch_id").eq("talk_id", talk.id).neq("status", "archived").order("created_at", { ascending: false }),
    sb.from("idea_dossiers").select("answers, pasted_material").eq("talk_id", talk.id).order("updated_at", { ascending: false }).limit(1).maybeSingle(),
    readAllowances(user.id),
    readPlanState(sb, user.id).catch(() => null),
  ]);
  const batch = rows.find((r) => r.key === "idea_batch");
  const left = batch ? Math.max(0, batch.allowed - batch.used) : null;
  // P2-M7 and P1-M1: a free member has one set of ideas in total (no monthly count to show); a paused member is not a
  // free member and sees the pause. Both say so, and the button matches.
  const plan: IdeaPlan | undefined = planState?.paused ? { kind: "paused", pausedText: pausedSentence(planState.pausedUntil) }
    : freePlan ? { kind: "free", used: !!batch && batch.used >= 1 } : undefined;
  const progress = interviewProgress((dossier?.answers as Record<string, string>) ?? {});
  const list = (ideas ?? []) as IdeaRow[];

  return (
    <div className="flex flex-col gap-6">
      <div className="flex flex-wrap items-end justify-between gap-3">
        <div>
          <h1 className="t-page-title">Idea Lab</h1>
          <p className="t-compact text-[var(--text-secondary)]">One idea that passes the tests organizers apply, before any event is touched.</p>
        </div>
        {batch && !plan && <div className="w-full sm:w-64"><AllowanceMeter label="Sets of ideas" used={batch.used} allowed={batch.allowed} resetsOn={resetsOn} /></div>}
      </div>

      <WhatToDo steps={["Paste a short bio, or answer eight questions instead.", "Read the five ideas that come back.", "Open the one you like best and press Lock this idea. You can change your mind later."]} />

      {list.length === 0 ? (
        <Card className="flex flex-col gap-4">
          <div>
            <h2 className="t-title">Give the Idea Lab something to work with</h2>
            <p className="t-body text-[var(--text-secondary)]">Paste a bio or a book summary, or answer eight written prompts. The Idea Lab returns five ideas with scores. No audio or video, ever. You only type or paste text, and it is saved to your account.</p>
          </div>
          <div className="flex flex-wrap gap-2">
            <Link href="/find/idea-lab/interview" className="inline-flex h-11 items-center rounded-[var(--radius)] border border-[var(--border-strong)] px-4 t-body">Start the Idea Interview <span className="ml-2 t-metadata text-[var(--text-muted)]">8 prompts, about 6 min</span></Link>
          </div>
          <IdeaSpark talkId={talk.id} initialText={dossier?.pasted_material ?? ""} allowanceLeft={left} plan={plan} interviewHref="/find/idea-lab/interview" />
        </Card>
      ) : (
        <>
          <IdeaGrid ideas={list} compare={sp.compare !== "0"} />
          <Card className="flex flex-col gap-3">
            <h2 className="t-section">Get five more ideas</h2>
            <p className="t-compact text-[var(--text-secondary)]">
              {progress.complete ? "Your interview is complete; the next set of ideas reads it." : `Interview ${progress.answered} of ${progress.total} answered.`} <Link href="/find/idea-lab/interview" className="underline">Open the interview</Link>.
            </p>
            <IdeaSpark talkId={talk.id} initialText={dossier?.pasted_material ?? ""} allowanceLeft={left} plan={plan} interviewHref="/find/idea-lab/interview" />
          </Card>
          {list.some((i) => i.status === "locked") && <StepFooter back={{ href: "/today", label: "Today" }} next={{ href: "/find/events", label: "find events that fit it" }} />}
        </>
      )}
    </div>
  );
}
