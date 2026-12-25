import { MembersOnly } from "@/components/workspace/MembersOnly";
import { StagePlan, type PlanView } from "@/components/plan/StagePlan";
import { openWorkspaceScreen, type WorkspaceSb } from "@/lib/workspace/access";
import { parseTicks, parseWeeks, pickAnchor } from "@/lib/workspace/plan";
import { dimensionRules } from "@/lib/workspace/scorecard";
import { loadRuleEvidence } from "@/lib/workspace/scorecardEvidence";
import type { ScorecardRow } from "@/lib/workspace/types";
import type { Talk } from "@/lib/talks";

export const dynamic = "force-dynamic";
export const maxDuration = 60;

const PLAN_COLUMNS = "id, starts_on, where_start, weeks, tailored";

async function readPlan(sb: WorkspaceSb, talkId: string): Promise<{ failed: boolean; plan: PlanView | null }> {
  const { data, error } = await sb.from("stage_plans").select(PLAN_COLUMNS).eq("talk_id", talkId).eq("status", "active").limit(1).maybeSingle();
  if (error) return { failed: true, plan: null };
  if (!data) return { failed: false, plan: null };
  const r = data as unknown as { id: string; starts_on: string; where_start: string; weeks: unknown; tailored: boolean };
  return { failed: false, plan: { id: r.id, starts_on: r.starts_on, where_start: r.where_start ?? "", weeks: parseWeeks(r.weeks), tailored: !!r.tailored } };
}

async function suggestionFor(sb: WorkspaceSb, userId: string, talk: Talk) {
  try {
    const { data, error } = await sb.from("readiness_scorecards").select("id, method, overall, lowest_dimension, dimensions, top_fixes, created_at").eq("talk_id", talk.id).order("created_at", { ascending: false }).limit(1).maybeSingle();
    if (error) return null;
    if (data) return { anchor: pickAnchor({ scorecard: data as unknown as ScorecardRow, rules: null }).anchor, source: "scorecard" as const };
    const evidence = await loadRuleEvidence(sb, userId, talk);
    if (!evidence) return null;
    return { anchor: pickAnchor({ scorecard: null, rules: dimensionRules(evidence) }).anchor, source: "workspace" as const };
  } catch { return null; }
}

export default async function PlanPage() {
  const { user, talk, sb, access, plan: planState } = await openWorkspaceScreen("/journey/plan");

  if (!access) {
    // A plan saved while they were a member stays readable.
    const { plan } = await readPlan(sb, talk.id);
    return (
      <MembersOnly title="30-Day Stage Plan" plan={planState}
        lead="A four-week plan of short actions, built from your Readiness Scorecard, with a checklist to run before each pitch."
        points={["Three actions a week, about 30 minutes each", "Week 1 works on your weakest area", "A count of how many of the 12 are done"]}>
        {plan && plan.weeks.length > 0 && (
          <div className="flex flex-col gap-3">
            {plan.weeks.map((w) => (
              <section key={w.week} className="flex flex-col gap-1 rounded-[var(--radius-card)] border border-[var(--border)] bg-[var(--surface)] p-4">
                <h2 className="t-section">Week {w.week} · {w.focus}</h2>
                <ul className="list-disc pl-5 t-body">{w.actions.map((a) => <li key={a.id} className="[overflow-wrap:anywhere]">{a.done ? "Done: " : "Open: "}{a.text}</li>)}</ul>
              </section>
            ))}
            {plan.where_start && <p className="paper t-editor-body rounded-[var(--radius)] border border-[var(--border)] p-3 [overflow-wrap:anywhere]">{plan.where_start}</p>}
          </div>
        )}
      </MembersOnly>
    );
  }

  const [{ failed, plan }, check] = await Promise.all([
    readPlan(sb, talk.id),
    sb.from("workspace_checklists").select("ticks, runs").eq("talk_id", talk.id).eq("key", "before_pitch").maybeSingle(),
  ]);
  const suggestion = !failed && !plan ? await suggestionFor(sb, user.id, talk) : null;
  const row = check.data as { ticks?: unknown; runs?: number } | null;
  const checklist = check.error ? null : { ticks: parseTicks(row?.ticks), runs: Number.isInteger(row?.runs) ? (row!.runs as number) : 0 };
  return <StagePlan talkId={talk.id} plan={plan} planError={failed} suggestion={suggestion} checklist={checklist} />;
}
