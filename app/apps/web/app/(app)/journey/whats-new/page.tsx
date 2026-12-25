import { StepFooter } from "@/components/ui/StepFooter";
import { ErrorNote } from "@/components/ui/ErrorNote";
import { MembersOnly } from "@/components/workspace/MembersOnly";
import { WhatsNewInbox } from "@/components/whats-new/WhatsNewInbox";
import { STATUS_WORDS, kindLabel } from "@/components/whats-new/kinds";
import { openWorkspaceScreen } from "@/lib/workspace/access";
import type { WhatsNewRow } from "@/lib/workspace/queries";
import { loadThemeOptions } from "@/lib/workspace/stories";

export const dynamic = "force-dynamic";
export const maxDuration = 60;

const COLUMNS = "id, talk_id, kind, body, link, happened_on, status, draft, story_id, created_at";

export default async function WhatsNewPage() {
  const { talk, sb, access, plan } = await openWorkspaceScreen("/journey/whats-new");
  // A read that failed is not an empty list: it is said, and the member's updates are not shown as gone.
  const read = await sb.from("whats_new_items").select(COLUMNS).eq("talk_id", talk.id).neq("status", "archived").order("created_at", { ascending: false }).limit(300);
  const rows = read.error ? null : ((read.data ?? []) as WhatsNewRow[]);

  if (!access) {
    return (
      <MembersOnly plan={plan} title="What's new"
        lead="A place to note what happens in your life and work, and turn the best of it into stories for your talk."
        points={["Note a win, a mention or a change when it happens", "Turn an update into a story card you can edit", "Keep your best stories in one Story Bank"]}>
        {rows && rows.length > 0 && (
          <ul className="flex flex-col gap-2">
            {rows.map((r) => (
              <li key={r.id} className="rounded-[var(--radius)] border border-[var(--border)] bg-[var(--surface)] p-3">
                <p className="t-metadata text-[var(--text-secondary)]">{STATUS_WORDS[r.status] ?? r.status} · {kindLabel(r.kind)}{r.happened_on ? ` · ${r.happened_on}` : ""}</p>
                <p className="t-body whitespace-pre-wrap [overflow-wrap:anywhere]">{r.body}</p>
              </li>
            ))}
          </ul>
        )}
      </MembersOnly>
    );
  }

  const [flag, themes] = await Promise.all([
    sb.from("feature_flags").select("enabled").eq("key", "story_extract").maybeSingle(),
    loadThemeOptions(sb, talk.id),
  ]);
  return (
    <div className="flex flex-col gap-4">
      <h1 className="t-page-title">What&apos;s new</h1>
      <p className="t-lede">Note what has happened since you last wrote. Turn the best of it into a story for your talk.</p>
      {rows === null && <ErrorNote>We could not load your updates just now. Reload the page. Anything you add is still saved.</ErrorNote>}
      <WhatsNewInbox talkId={talk.id} initial={rows ?? []} themes={themes} stories={!!flag.data?.enabled} />
      <StepFooter back={{ href: "/journey", label: "Your journey" }} next={{ href: "/write/stories", label: "Story bank" }} />
    </div>
  );
}
