import { redirect } from "next/navigation";
import { readAllowanceSnapshot } from "@/lib/allowances";
import { currentUser, supabaseServer } from "@/lib/supabase/server";
import { currentTalk } from "@/lib/talks";
import { OutlineEditor, type OutlineVersionRow } from "@/components/write/OutlineEditor";
import type { OutlineDoc } from "@/lib/write/rules";

export const dynamic = "force-dynamic";
// The server actions this page hosts call the model (up to a minute).
export const maxDuration = 60;

export default async function OutlinePage({ searchParams }: { searchParams: Promise<{ v?: string }> }) {
  const user = await currentUser();
  if (!user) redirect("/login?next=/write/outline");
  const talk = await currentTalk(user.id);
  if (!talk) redirect("/onboarding");
  const sp = await searchParams;
  const sb = await supabaseServer();
  const [{ data: brief }, { data: outline }, { snap: allowance }] = await Promise.all([
    // The latest brief row. Editing a saved brief turns it back into a draft until "Save brief" is pressed again.
    sb.from("idea_briefs").select("id, is_draft, char_count").eq("talk_id", talk.id).order("version", { ascending: false }).limit(1).maybeSingle(),
    sb.from("outlines").select("id").eq("talk_id", talk.id).eq("user_id", user.id).limit(1).maybeSingle(),
    readAllowanceSnapshot(user.id), // P2-M7: this month, brought up to date; never last month's row
  ]);
  let versions: OutlineVersionRow[] = []; let current: any = null; let hasScript = false;
  if (outline) {
    const { data: vs } = await sb.from("outline_versions").select("id, version, status, source, created_at, finalized_at, doc").eq("outline_id", outline.id).order("version", { ascending: false });
    versions = (vs ?? []).map(({ doc, ...r }) => r as OutlineVersionRow);
    current = (vs ?? []).find((v) => v.id === sp.v) ?? (vs ?? []).find((v) => v.status === "final") ?? (vs ?? [])[0] ?? null;
    const { count } = await sb.from("scripts").select("id", { count: "exact", head: true }).eq("talk_id", talk.id);
    hasScript = (count ?? 0) > 0;
  }
  // The editor binds its text to versionId: showing another version starts it again from that version's saved text,
  // so what is on screen is always what Save and Finalize act on (ASTRA-7).
  return <OutlineEditor talkId={talk.id} versionId={current?.id ?? null} doc={(current?.doc as OutlineDoc) ?? null} status={current?.status ?? null} versions={versions} slotMinutes={talk.slot_minutes} wpm={talk.measured_wpm ?? talk.target_wpm ?? 150} hasBrief={!!brief && !brief.is_draft} briefUnsaved={!!brief && brief.is_draft && brief.char_count >= 500} outlinesLeft={allowance ? Math.max(0, allowance.outlines_allowed - allowance.outlines_used) : null} hasScript={hasScript} />;
}
