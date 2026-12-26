import { ErrorNote } from "@/components/ui/ErrorNote";
import { MembersOnly } from "@/components/workspace/MembersOnly";
import { PreviousScores, ScorecardView } from "@/components/scorecard/ScorecardView";
import { openWorkspaceScreen } from "@/lib/workspace/access";

export const dynamic = "force-dynamic";
export const maxDuration = 60;

// Readiness Scorecard (plan 5.4). A failed read is told apart from "no scorecard yet".
export default async function ScorecardPage() {
  const { talk, sb, access, plan } = await openWorkspaceScreen("/journey/scorecard");
  const rows = await readRows(sb, talk.id);

  if (!access) {
    return (
      <MembersOnly plan={plan} title="Readiness Scorecard" lead="See how your material reads on eight points an organizer looks at, and the three things to fix first."
        points={["A score out of 100 for each point, from what you have saved", "Three fixes, each one a link to the place to do it", "Every earlier score kept, so you can see the change"]}>
        {rows && rows.length > 0 ? <PreviousScores rows={rows} /> : null}
      </MembersOnly>
    );
  }
  if (rows === undefined) {
    return (
      <div className="flex flex-col gap-4">
        <h1 className="t-page-title">Readiness Scorecard</h1>
        <ErrorNote>We could not load your scores just now. Nothing is lost. Reload the page to try again.</ErrorNote>
      </div>
    );
  }
  return <ScorecardView talkId={talk.id} latest={rows[0] ?? null} previous={rows.slice(1, 11)} />;
}

// Newest first, eleven at most (the latest and ten before it). Undefined when the read failed; an empty list is "none yet".
async function readRows(sb: Awaited<ReturnType<typeof openWorkspaceScreen>>["sb"], talkId: string) {
  const { data, error } = await sb.from("readiness_scorecards").select("id, method, overall, lowest_dimension, dimensions, top_fixes, created_at")
    .eq("talk_id", talkId).order("created_at", { ascending: false }).limit(11);
  return error ? undefined : ((data ?? []) as unknown[]);
}
