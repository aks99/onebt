import { redirect } from "next/navigation";
import { currentUser, supabaseServer } from "@/lib/supabase/server";
import { currentTalk } from "@/lib/talks";
import { BriefForm } from "@/components/write/BriefForm";
import { ThesisBuilderCard, type BuilderCardSaved } from "@/components/promise/BuilderCards";

export const dynamic = "force-dynamic";
// The server actions this page hosts call the model (up to a minute).
export const maxDuration = 60;

export default async function BriefPage() {
  const user = await currentUser();
  if (!user) redirect("/login?next=/write/brief");
  const talk = await currentTalk(user.id);
  if (!talk) redirect("/onboarding");
  const sb = await supabaseServer();
  const [{ data: brief }, { data: outline }] = await Promise.all([
    sb.from("idea_briefs").select("*").eq("talk_id", talk.id).order("version", { ascending: false }).limit(1).maybeSingle(),
    sb.from("outlines").select("structure_template").eq("talk_id", talk.id).limit(1).maybeSingle(),
  ]);
  const thesis = await loadThesisBuilder(sb, user.id, talk.id);
  const form = <BriefForm talkId={talk.id} briefId={brief?.id ?? null} revision={brief?.revision ?? null} initial={(brief?.answers as Record<string, string>) ?? {}} isDraft={brief?.is_draft ?? true} completeness={(brief?.completeness as any) ?? null} slotMinutes={talk.slot_minutes} targetWpm={(talk as any).target_wpm ?? 150} measuredWpm={(talk as any).measured_wpm ?? null} template={outline?.structure_template ?? "ted_four_beat"} />;
  if (!thesis) return form;
  // The form owns the page's h1. The card is folded, so the heading order a reader meets stays h1 first until they open it.
  return (
    <div className="flex flex-col gap-4">
      <details className="rounded-[var(--radius-card)] border border-[var(--border)] bg-[var(--surface)]">
        <summary className="flex min-h-11 cursor-pointer items-center px-4 t-compact">Start from one sentence: your thesis</summary>
        <div className="p-4 pt-0"><ThesisBuilderCard talkId={talk.id} saved={thesis.saved} prefill={thesis.prefill} /></div>
      </details>
      {form}
    </div>
  );
}

// The thesis builder is for a member with brand tool access (lib/workspace/access.ts) and the workspace on. A failed read of the new parts leaves it out (the page
// is then as before); an empty builder would overwrite a saved sentence. The prefill is only text to edit: nothing saves it.
async function loadThesisBuilder(sb: Awaited<ReturnType<typeof supabaseServer>>, userId: string, talkId: string): Promise<{ saved: BuilderCardSaved | null; prefill?: string } | null> {
  try {
    const { data: flag, error: flagError } = await sb.from("feature_flags").select("enabled").eq("key", "workspace_v2").maybeSingle();
    if (flagError || !flag?.enabled) return null;
    const { data: access, error: accessError } = await sb.rpc("has_paid_member_access", { p_user: userId });
    if (accessError || !access) return null;
    const { data: row, error } = await sb.from("talk_sentences").select("parts, sentence, mode, source").eq("talk_id", talkId).eq("key", "thesis").maybeSingle();
    if (error) return null;
    const parts = (row?.parts ?? {}) as Record<string, string>;
    const has = !!row && (String(row.sentence ?? "").trim() !== "" || Object.values(parts).some((p) => String(p).trim()));
    const saved = has ? ({ parts, sentence: row!.sentence ?? "", mode: row!.mode, source: row!.source } as BuilderCardSaved) : null;
    if (saved?.sentence.trim()) return { saved };
    let prefill: string | undefined;
    if (!saved) {
      const { data: locked } = await sb.from("ideas").select("id").eq("talk_id", talkId).eq("status", "locked").maybeSingle();
      if (locked) {
        const { data: exp } = await sb.from("idea_expansions").select("thesis").eq("idea_id", locked.id).order("created_at", { ascending: false }).limit(1).maybeSingle();
        if (typeof exp?.thesis === "string" && exp.thesis.trim()) prefill = exp.thesis;
      }
    }
    return { saved, prefill };
  } catch { return null; }
}
