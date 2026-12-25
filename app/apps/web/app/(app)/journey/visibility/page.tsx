import { MembersOnly } from "@/components/workspace/MembersOnly";
import { ErrorNote } from "@/components/ui/ErrorNote";
import { VisibilityReadOnly, VisibilityView } from "@/components/visibility/VisibilityView";
import { openWorkspaceScreen } from "@/lib/workspace/access";
import { readContext, readSuggestions, readVisibilityRow } from "@/lib/workspace/visibilityCheck";
import { suggestLinks, toSnapshot } from "@/lib/workspace/visibility";

export const dynamic = "force-dynamic";
// The check reads up to five pages and one talk link, each with its own 5 second budget; the node runtime is needed for
// the guarded fetch (an action file cannot export these, so the page carries them).
export const runtime = "nodejs";
export const maxDuration = 60;

export default async function VisibilityPage() {
  const { user, talk, sb, access, plan } = await openWorkspaceScreen("/journey/visibility");
  const read = await readVisibilityRow(sb, talk.id, user.id);

  if (!access) {
    // A free member sees what the feature does; a last score from an earlier membership stays readable.
    const snap = read.ok && read.row ? toSnapshot(read.row) : null;
    return (
      <MembersOnly title="Visibility Score" plan={plan}
        lead="Curators look you up before they invite you. This shows what they find, and what to fix first."
        points={["Our system reads your own website and one talk link, the pages you paste and nothing else", "You answer guided questions about what it cannot read, such as your search results and LinkedIn", "A score out of 100, four parts, and three fixes"]}>
        {snap && snap.score !== null ? <VisibilityReadOnly snapshot={snap} /> : null}
      </MembersOnly>
    );
  }

  // A read that failed is never shown as an empty form: the member would save over their own work.
  if (!read.ok) {
    return (
      <div className="flex flex-col gap-4">
        <h1 className="t-page-title">Visibility Score</h1>
        <ErrorNote>We could not load your Visibility Score just now. Nothing was changed. Reload the page to try again.</ErrorNote>
      </div>
    );
  }

  const [suggest, context] = await Promise.all([readSuggestions(sb, talk.id), readContext(sb, user.id, talk.id)]);
  return (
    <VisibilityView talkId={talk.id} snapshot={toSnapshot(read.row)} suggestions={suggestLinks(suggest.contactWebsite, suggest.packLinks)}
      hasName={context.ok ? !!context.ctx.name : true} hasIdea={context.ok ? !!context.ctx.ideaSentence : true} />
  );
}
