import { ErrorNote } from "@/components/ui/ErrorNote";
import { AvatarView } from "@/components/avatar/AvatarView";
import { MembersOnly } from "@/components/workspace/MembersOnly";
import { avatarEdited, avatarStale, parseAvatarProfile } from "@/lib/workspace/avatar";
import { openWorkspaceScreen } from "@/lib/workspace/access";

export const dynamic = "force-dynamic";
// The page hosts a server action that calls our writing service.
export const maxDuration = 60;

export default async function AvatarPage() {
  const { talk, sb, access, plan } = await openWorkspaceScreen("/find/avatar");
  if (!access) {
    // Notes they saved as a member stay readable. A failed read says so; it is not "no notes".
    const { data, error } = await sb.from("audience_avatars").select("notes").eq("talk_id", talk.id).maybeSingle();
    const notes = (data as { notes?: string } | null)?.notes ?? "";
    return (
      <MembersOnly plan={plan} title="Organizer and audience" lead="A plain picture of what curators look for and who sits in the room, written from your locked idea."
        points={["What curators look for and what makes them set an application aside", "Common myths about your topic and how your talk answers them", "Three lines to carry into your pitch"]}>
        {error ? <ErrorNote>Your saved notes could not be loaded. Reload the page to try again.</ErrorNote>
          : notes ? <div className="paper rounded-[var(--radius)] border border-[var(--border)] p-3"><p className="t-label text-[var(--text-secondary)]">Your notes</p><p className="t-editor-body whitespace-pre-wrap [overflow-wrap:anywhere]">{notes}</p></div> : null}
      </MembersOnly>
    );
  }
  const [row, idea] = await Promise.all([
    sb.from("audience_avatars").select("talk_id, profile, system_profile, notes, idea_id, idea_revision").eq("talk_id", talk.id).maybeSingle(),
    sb.from("ideas").select("id, revision").eq("talk_id", talk.id).eq("status", "locked").maybeSingle(),
  ]);
  // A failed read must not show the empty state with a paid button.
  if (row.error || idea.error) {
    return (
      <div className="flex flex-col gap-3">
        <h1 className="t-page-title">Organizer and audience</h1>
        <ErrorNote>Your organizer profile could not be loaded. Nothing was lost. Reload the page to try again.</ErrorNote>
      </div>
    );
  }
  const saved = row.data as { profile: unknown; system_profile: unknown; notes: string; idea_id: string | null; idea_revision: number | null } | null;
  const locked = idea.data as { id: string; revision: number } | null;
  return <AvatarView talkId={talk.id} profile={saved ? parseAvatarProfile(saved.profile) : null} notes={saved?.notes ?? ""} hasLockedIdea={!!locked} stale={avatarStale(saved, locked)} edited={avatarEdited(saved)} />;
}
