import { redirect } from "next/navigation";
import { readAllowanceSnapshot } from "@/lib/allowances";
import { currentUser, supabaseServer } from "@/lib/supabase/server";
import { currentTalk } from "@/lib/talks";
import { loadUiMode } from "@/lib/phase2b/server";
import { ScriptStudio, type VersionRow } from "@/components/write/ScriptStudio";
import { draftFromEarlierOutline, draftProgress } from "@/lib/write/draft";
import { outlineForBudget, type OutlineDoc, type ScriptDoc, type ScriptRubric } from "@/lib/write/rules";

export const dynamic = "force-dynamic";
// The server actions this page hosts call the model (up to a minute).
export const maxDuration = 60;

export default async function ScriptPage({ searchParams }: { searchParams: Promise<{ v?: string }> }) {
  const user = await currentUser();
  if (!user) redirect("/login?next=/write/script");
  const talk = await currentTalk(user.id);
  if (!talk) redirect("/onboarding");
  const sp = await searchParams;
  const sb = await supabaseServer();
  const [{ data: finalV }, { data: script }, { snap: allowance }, { data: access }, uiMode] = await Promise.all([
    sb.from("outline_versions").select("id, doc, outlines!inner(talk_id)").eq("status", "final").eq("outlines.talk_id", talk.id).maybeSingle(),
    sb.from("scripts").select("*").eq("talk_id", talk.id).eq("user_id", user.id).limit(1).maybeSingle(),
    readAllowanceSnapshot(user.id), // P2-M7: this month, brought up to date; never last month's row
    sb.rpc("has_member_access", { p_user: user.id }),
    // Guided mode groups the screen into three steps; the studio is told the mode so the headings match.
    loadUiMode(sb, user.id),
  ]);
  let versions: VersionRow[] = []; let current: any = null; let outlineChanged = false;
  if (script) {
    const { data: vs } = await sb.from("script_versions").select("id, version, source, pass_key, word_count, est_seconds, post_lock, created_at, rubric, rubric_slot_minutes, rubric_wpm, doc").eq("script_id", script.id).order("version", { ascending: false });
    versions = (vs ?? []).map(({ doc, ...r }) => r as VersionRow);
    current = (vs ?? []).find((v) => v.id === sp.v) ?? (vs ?? []).find((v) => v.id === script.locked_version_id) ?? (vs ?? [])[0] ?? null;
    outlineChanged = !!finalV && finalV.id !== script.outline_version_id;
  }
  // P2-M2: an all-empty draft is never shown in place of a saved version. It is what "Draft again" leaves behind when
  // its first section fails, and the finished script must stay in front of the member. It does not hide the
  // button either: the page offers "Draft again" while that empty slot is there.
  const stored = (script?.draft_doc as ScriptDoc | null) ?? null;
  const storedText = !!stored && draftProgress(stored).written > 0;
  const draft = !outlineChanged && !sp.v && stored && (storedText || versions.length === 0) ? stored : null;
  const emptySlotWithVersions = !outlineChanged && !!stored && !storedText && versions.length > 0;
  if (draft) current = null;
  const wpm = talk.measured_wpm ?? talk.target_wpm;
  const rubricStale = !!current?.rubric && (current.rubric_slot_minutes !== talk.slot_minutes || current.rubric_wpm !== wpm);
  // The editor binds its text to versionId: showing another version starts it again from that version's saved text,
  // so Save, Score, Lock and the downloads act on what is shown (ASTRA-7). It is deliberately not given a React key:
  // while a draft is written section by section this page refreshes after every section and the version shown
  // changes, and remounting the editor there would drop its progress.
  return <ScriptStudio draftFromEarlierOutline={!!draft && draftFromEarlierOutline(script)} draftId={(script?.draft_id as string | null) ?? null} canDiscard={!!script?.draft_id && !!stored && (versions.length > 0 || storedText)} redoAfterFailure={emptySlotWithVersions} talkId={talk.id} scriptId={script?.id ?? null} outline={finalV ? outlineForBudget(finalV.doc as OutlineDoc, talk.slot_minutes, wpm) : null} outlineFinal={!!finalV} outlineChangedAfterScript={outlineChanged} doc={(current?.doc as ScriptDoc) ?? null} draft={draft} versionId={current?.id ?? null} versions={versions} lockedVersionId={script?.locked_version_id ?? null} slotMinutes={talk.slot_minutes} targetWpm={talk.target_wpm} measuredWpm={talk.measured_wpm} rubric={(current?.rubric as ScriptRubric) ?? null} rubricStale={rubricStale} deadline={script?.organizer_script_deadline ?? null} hasMemberAccess={!!access} draftsLeft={allowance ? Math.max(0, allowance.script_drafts_allowed - allowance.script_drafts_used) : null} uiMode={uiMode} passesLeft={allowance ? Math.max(0, allowance.editing_passes_allowed - allowance.editing_passes_used) : null} />;
}
