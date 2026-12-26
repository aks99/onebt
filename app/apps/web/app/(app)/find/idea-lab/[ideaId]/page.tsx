import Link from "next/link";
import { notFound, redirect } from "next/navigation";
import { currentUser, supabaseServer } from "@/lib/supabase/server";
import { currentPeriodStart } from "@/lib/allowances";
import { IdeaCardDetail, type Expansion, type IdeaBuilder, type IdeaDetail } from "@/components/idea-lab/IdeaCardDetail";
import type { BuilderCardSaved } from "@/components/promise/BuilderCards";

export const dynamic = "force-dynamic";
// The server actions this page hosts call the model (up to a minute).
export const maxDuration = 60;

export default async function IdeaCardPage({ params }: { params: Promise<{ ideaId: string }> }) {
  const { ideaId } = await params;
  const user = await currentUser();
  if (!user) redirect(`/login?next=/find/idea-lab/${ideaId}`);
  const sb = await supabaseServer();
  const periodStart = currentPeriodStart();
  const [{ data: idea }, { data: expansion }, { data: allowance }] = await Promise.all([
    sb.from("ideas").select("*").eq("id", ideaId).maybeSingle(),
    sb.from("idea_expansions").select("*").eq("idea_id", ideaId).order("created_at", { ascending: false }).limit(1).maybeSingle(),
    sb.from("allowances").select("fair_use_scorecards_used").eq("user_id", user.id).eq("period_start", periodStart).maybeSingle(),
  ]);
  if (!idea) notFound();
  const { data: locked } = await sb.from("ideas").select("id").eq("talk_id", idea.talk_id).eq("status", "locked").maybeSingle();
  const canLock = !locked || locked.id === idea.id;
  const builder = await loadBuilder(sb, user.id, idea.talk_id, idea.id);
  return (
    <div className="flex flex-col gap-4">
      <Link href="/find/idea-lab" className="inline-flex min-h-11 items-center self-start t-compact text-[var(--text-secondary)] hover:text-[var(--text)]">← Idea Lab</Link>
      <IdeaCardDetail idea={idea as IdeaDetail} expansion={(expansion as Expansion) ?? null} canLock={canLock} builder={builder} scorecardsLeft={allowance ? Math.max(0, 60 - allowance.fair_use_scorecards_used) : null} />
    </div>
  );
}

// The hook builder is for a paying member with the workspace on. Any failed read of the new parts leaves it out: the
// page is then exactly as before, and an empty builder (which would overwrite the saved sentence) never shows.
async function loadBuilder(sb: Awaited<ReturnType<typeof supabaseServer>>, userId: string, talkId: string, ideaId: string): Promise<IdeaBuilder | null> {
  try {
    const { data: flag, error: flagError } = await sb.from("feature_flags").select("enabled").eq("key", "workspace_v2").maybeSingle();
    if (flagError || !flag?.enabled) return null;
    const { data: access, error: accessError } = await sb.rpc("has_member_access", { p_user: userId });
    if (accessError || !access) return null;
    const { data: row, error } = await sb.from("talk_sentences").select("parts, sentence, mode, source").eq("talk_id", talkId).eq("key", "hook").maybeSingle();
    if (error) return null;
    const hook = row ? { parts: row.parts ?? {}, sentence: row.sentence ?? "", mode: row.mode, source: row.source } as BuilderCardSaved : null;
    // "Put this back" writes to the locked idea, else the most recently updated one that is not archived.
    const { data: ideas, error: ideasError } = await sb.from("ideas").select("id, status").eq("talk_id", talkId).neq("status", "archived").order("updated_at", { ascending: false });
    const list = !ideasError && Array.isArray(ideas) ? (ideas as { id: string; status: string }[]) : [];
    const target = list.find((i) => i.status === "locked") ?? list[0];
    return { hook, versionsHere: target?.id === ideaId };
  } catch { return null; }
}
